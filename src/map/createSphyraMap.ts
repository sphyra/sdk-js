import maplibregl from "maplibre-gl";
import type { SphyraClient } from "../SphyraClient";
import type { StyleMode, StylePreset, SphyraStyle } from "../types";
import {
  DEFAULT_MODE,
  DEFAULT_PRESET,
  isStylePreset,
  applyModeToMap,
  applyPresetToMap,
  apply3dGroundDepth,
  pitchForMode,
} from "./presets";
import { addSphyraLogoControl } from "./sphyraLogoControl.js";
import { applyRoofLabelsToMap } from "./roofLabels.js";
import { applyLanguageToMap, languagesFromStyle, STYLE_LANGUAGE_DEFAULT } from "./language.js";

export interface CreateSphyraMapOptions {
  client: SphyraClient;
  preset?: StylePreset; // default "light"
  mode?: StyleMode; // default "3d"
  center?: [number, number]; // [lon, lat]; default the style's center or [44.5, 40.18] (Yerevan)
  zoom?: number; // default 12
  bearing?: number;
  pitch?: number; // default: pitch from the mode table
  /**
   * How far the camera may tilt. Default 85, the same as Mapbox Standard — MapLibre's own default
   * of 60 stops short of the horizon, so the themed sky never comes into view when a user drags the
   * compass up.
   */
  maxPitch?: number;
  /**
   * Rewrite request URLs before the SDK's own signing transform runs (composed, not replaced).
   * Use it to send the API's absolute signed URLs same-origin — e.g. a browser demo behind a
   * dev proxy rewrites them to `window.location.origin` so they avoid CORS. Return `undefined`
   * to leave a URL unchanged. The HMAC signs path+query, so changing only the host keeps signed
   * URLs valid.
   */
  transformRequest?: maplibregl.RequestTransformFunction;
  /** Corner logo URL; defaults to the bundled Sphyra mark when omitted. */
  logoUrl?: string;
  /** Corner logo height in px. Default 20. */
  logoSize?: number;
  onLoad?: (map: maplibregl.Map) => void;
  onError?: (err: unknown) => void;
  /** Label language. Default `"local"` (OSM `name`). Switch later with `setLanguage` — no re-fetch. */
  language?: string;
  /** Windows on 3D walls. Default true; `false` draws plain walls (weak phones). */
  facades?: boolean;
  /** Walls and a soft shadow on 2D buildings. Default true; `false` draws flat roofs with the shadow only (weak phones). */
  volume2d?: boolean;
}

export interface SphyraMapHandle {
  map: maplibregl.Map;
  setPreset(preset: StylePreset): void;
  setMode(mode: StyleMode): void;
  setLanguage(language: string): void;
  getLanguages(): string[];
  destroy(): void;
}

const YEREVAN: [number, number] = [44.5, 40.18];

function isUnknownPreset(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "INVALID_PRESET";
}

/** Mapbox Standard tilts to 85°; MapLibre stops at 60° unless told, which hides the sky. */
const MAX_PITCH = 85;

/**
 * Build a configured maplibre-gl Map over the signed Sphyra style. Fetches the style once
 * (Bearer key via client), signs unsigned API sub-requests via transformRequest, applies the
 * requested preset/mode after `load`, and exposes runtime setPreset/setMode (no re-fetch).
 */
export async function createSphyraMap(
  container: HTMLElement | string,
  options: CreateSphyraMapOptions,
): Promise<SphyraMapHandle> {
  const { client } = options;
  let preset = options.preset ?? DEFAULT_PRESET;
  const mode = options.mode ?? DEFAULT_MODE;
  let activeLanguage = options.language ?? STYLE_LANGUAGE_DEFAULT;
  const facades = options.facades ?? true;
  // Sent only to turn the walls off: they are the API's default, and older APIs ignore the parameter.
  const volume2d = options.volume2d === false ? { volume2d: false } : {};

  let style: SphyraStyle;
  try {
    style = await client.getMapStyle({ preset, mode, facades, ...volume2d });
  } catch (err) {
    if (!isUnknownPreset(err)) {
      options.onError?.(err);
      throw err;
    }
    // An API deployed before a preset existed (light/dark arrived with API S-1.0.0-12-001) answers
    // 400 INVALID_PRESET. Open the map on the server's own default rather than not at all.
    try {
      style = await client.getMapStyle({ mode, facades, ...volume2d });
    } catch (retryErr) {
      options.onError?.(retryErr);
      throw retryErr;
    }
    const served = (style as { metadata?: Record<string, unknown> }).metadata?.["sphyra:activePreset"];
    if (isStylePreset(served)) preset = served;
  }
  apply3dGroundDepth(style);

  const rtlPlugin = (style as { metadata?: Record<string, unknown> }).metadata?.["sphyra:rtlTextPlugin"];
  if (typeof rtlPlugin === "string") {
    try {
      void maplibregl.setRTLTextPlugin(rtlPlugin, true);
    } catch {
      // MapLibre throws if the plugin was already registered in this JS realm.
    }
  }

  const base = client.baseUrl;
  const authHeaders = client.authHeaders();
  const userTransform = options.transformRequest;
  const transformRequest: maplibregl.RequestTransformFunction = (url, resourceType) => {
    // Let the consumer rewrite first (e.g. a same-origin proxy rewrite), then sign.
    // maplibre-gl 5 allows an async transform; we only compose synchronous ones.
    const result = userTransform?.(url, resourceType);
    const rewritten = result instanceof Promise ? undefined : result;
    const nextUrl = rewritten?.url ?? url;
    if (nextUrl.startsWith(base) && !nextUrl.includes("sig=")) {
      return { ...rewritten, url: nextUrl, headers: { ...rewritten?.headers, ...authHeaders } };
    }
    return rewritten ?? { url };
  };

  const map = new maplibregl.Map({
    container,
    style: style as maplibregl.StyleSpecification,
    center: options.center ?? YEREVAN,
    zoom: options.zoom ?? 12,
    bearing: options.bearing ?? 0,
    pitch: options.pitch ?? pitchForMode(style, mode),
    maxPitch: options.maxPitch ?? MAX_PITCH,
    transformRequest,
    attributionControl: false,
    maplibreLogo: false,
    localIdeographFontFamily: "sans-serif",
  });

  // MapLibre leaves space around the globe transparent, so without this the page shows through.
  const spaceColor = (style as { metadata?: Record<string, unknown> }).metadata?.["sphyra:spaceColor"];
  if (typeof spaceColor === "string") map.getContainer().style.background = spaceColor;

  addSphyraLogoControl(map, {
    logoUrl: options.logoUrl,
    size: options.logoSize,
  });

  let activePreset = preset;
  let activeMode = mode;

  const applyLanguage = (): void => {
    applyLanguageToMap(
      map as unknown as Parameters<typeof applyLanguageToMap>[0],
      activeLanguage,
    );
  };

  // 3D POIs and house numbers stand on their roof for the camera's pitch (API S-1.0.0-12-004).
  // Hidden where a taller neighbour stands between them and the camera, so turns count too (moveend).
  const applyRoofLabels = (): void => applyRoofLabelsToMap(map, style, map.getPitch(), map.getBearing());
  map.on("moveend", applyRoofLabels);

  let ready = false;
  const fireReady = (): void => {
    if (ready) return;
    ready = true;
    applyPresetToMap(map as unknown as Parameters<typeof applyPresetToMap>[0], style, activePreset);
    applyModeToMap(map as unknown as Parameters<typeof applyModeToMap>[0], style, activeMode);
    applyLanguage();
    applyRoofLabels();
    options.onLoad?.(map);
  };

  // Normal path: the map finished loading.
  map.on("load", fireReady);

  // Robust fallback: a raster-dem source (terrain / hillshade) viewed above its `maxzoom` keeps
  // overzoomed DEM tiles in MapLibre's "reloading" state indefinitely, so its source cache never
  // reaches loaded() and the map `load` event never fires. Once the style spec is parsed and every
  // NON-terrain source is loaded, the map is interactive and consumers can add layers/markers —
  // fire readiness then (terrain keeps settling in the background). No-op if `load` already fired.
  const nonTerrainSourceIds = Object.entries(
    (style as { sources?: Record<string, { type?: string }> }).sources ?? {},
  )
    .filter(([, src]) => src?.type !== "raster-dem")
    .map(([id]) => id);

  if (nonTerrainSourceIds.length > 0) {
    const checkData = (): void => {
      if (ready) return;
      let allLoaded: boolean;
      try {
        allLoaded = nonTerrainSourceIds.every((id) => map.isSourceLoaded(id));
      } catch {
        return; // style spec not parsed yet → isSourceLoaded throws
      }
      if (allLoaded) fireReady();
    };
    map.on("sourcedata", checkData);
  }

  map.on("error", (e) => options.onError?.(e.error ?? e));

  return {
    map,
    setPreset(next) {
      activePreset = next;
      applyPresetToMap(map as unknown as Parameters<typeof applyPresetToMap>[0], style, next);
      // Re-apply mode so flat footprints stay hidden in 3D after paint updates.
      applyModeToMap(map as unknown as Parameters<typeof applyModeToMap>[0], style, activeMode);
      applyLanguage();
    },
    setMode(next) {
      activeMode = next;
      applyModeToMap(map as unknown as Parameters<typeof applyModeToMap>[0], style, next);
      applyLanguage();
    },
    setLanguage(next) {
      activeLanguage = next;
      applyLanguage();
    },
    getLanguages() {
      return languagesFromStyle(style);
    },
    destroy() {
      map.remove();
    },
  };
}
