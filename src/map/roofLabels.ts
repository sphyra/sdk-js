import type { SphyraStyle } from "../types";

// 3D labels on the roof (API S-1.0.0-12-004). The tiles carry the roof height under each POI and house
// number; the style lifts the label by it for its 3D pitch and lists, in metadata["sphyra:roofLabels"],
// each lifted property with its base and its lift for sin(pitch) = 1. A style cannot read the camera
// pitch, so the SDK rebuilds the value when the pitch changes. Same function as the API's roofLabels.ts.

type Offset = [number, number];

export interface RoofLabelEntry {
  id: string;
  property: "icon-offset" | "text-offset";
  base: Offset;
  lift: unknown;
}

export interface RoofLabelHost {
  getLayer(id: string): unknown;
  setLayoutProperty(layerId: string, name: string, value: unknown): void;
  setPaintProperty?(layerId: string, name: string, value: unknown): void;
}

export interface OcclusionTarget {
  id: string;
  property: "icon-opacity" | "text-opacity";
}

/**
 * Occlusion (API S-1.0.0-12-004, owner round 4): roof labels carry o0…o15, the elevation angle at which
 * the neighbours rise above the label in 16 directions from north. The camera looks from bearing + 180°
 * at 90° − pitch above the horizon; where a neighbour rises higher, the label is hidden.
 */
export function occlusionValue(sectors: number, pitch: number, bearing: number): unknown {
  if (pitch < 1) return 1;
  const [k1, k2] = cameraSectors(sectors, bearing);
  // 15° for the label's own height: its text hangs below the anchor and would sit on the roof in front
  const elevation = Math.round(90 - pitch - LABEL_MARGIN_DEG);
  const angle = (k: number) => ["coalesce", ["get", `o${k}`], -1];
  return ["case", [">=", ["max", angle(k1), angle(k2)], elevation], 0, 1];
}

/** Degrees kept free above a neighbour for the label's own height. */
const LABEL_MARGIN_DEG = 15;

/** The two direction sectors around the one the camera looks from (bearing + 180°). */
export function cameraSectors(sectors: number, bearing: number): [number, number] {
  const from = (((bearing + 180) % 360) + 360) % 360;
  const k1 = Math.floor(from / (360 / sectors)) % sectors;
  return [k1, (k1 + 1) % sectors];
}

function sectorOf(sectors: number, bearing: number): number {
  return cameraSectors(sectors, bearing)[0];
}

const round = (v: number) => Math.round(v * 1000) / 1000;

function mapLiterals(value: unknown, f: (xy: Offset) => Offset): unknown {
  if (!Array.isArray(value)) return value;
  if (value[0] === "literal" && Array.isArray(value[1]) && value[1].length === 2) return ["literal", f(value[1] as Offset)];
  return value.map((child) => mapLiterals(child, f));
}

/** The base plus sin(pitch) × the lift; the plain base at pitch 0. */
export function roofLabelValue(entry: RoofLabelEntry, pitch: number): unknown {
  const s = Math.sin((pitch * Math.PI) / 180);
  if (Math.abs(s) < 1e-6) return [...entry.base];
  return mapLiterals(entry.lift, ([x, y]) => [round(entry.base[0] + s * x), round(entry.base[1] + s * y)]);
}

export function readRoofLabels(style: SphyraStyle): RoofLabelEntry[] {
  const meta = (style as { metadata?: Record<string, unknown> }).metadata;
  const table = meta?.["sphyra:roofLabels"] as { layers?: RoofLabelEntry[] } | undefined;
  return Array.isArray(table?.layers) ? table!.layers : [];
}

const applied = new WeakMap<object, { style: SphyraStyle; pitch: number; sector: number }>();

/**
 * Lift POIs and house numbers for `pitch`, and hide the ones a taller neighbour stands in front of for
 * `pitch` and `bearing`. Changing the offsets re-lays out the labels, so it runs once per whole degree of
 * pitch and per direction sector, not on every frame of a gesture.
 */
export function applyRoofLabelsToMap(map: RoofLabelHost, style: SphyraStyle, pitch: number, bearing = 0): void {
  const entries = readRoofLabels(style);
  const meta = (style as { metadata?: Record<string, unknown> }).metadata;
  const occlusion = (meta?.["sphyra:roofLabels"] as { occlusion?: { sectors?: number; layers?: OcclusionTarget[] } } | undefined)
    ?.occlusion;
  const sectors = occlusion?.sectors ?? 16;
  if (entries.length === 0 && !occlusion?.layers?.length) return;
  const rounded = Math.round(pitch);
  const sector = sectorOf(sectors, bearing);
  const last = applied.get(map);
  if (last && last.style === style && last.pitch === rounded && last.sector === sector) return;
  const pitchChanged = !last || last.style !== style || last.pitch !== rounded;
  applied.set(map, { style, pitch: rounded, sector });
  if (pitchChanged) {
    for (const entry of entries) {
      if (!map.getLayer(entry.id)) continue;
      map.setLayoutProperty(entry.id, entry.property, roofLabelValue(entry, rounded));
    }
  }
  for (const target of occlusion?.layers ?? []) {
    if (!map.getLayer(target.id) || !map.setPaintProperty) continue;
    map.setPaintProperty(target.id, target.property, occlusionValue(sectors, rounded, bearing));
  }
}
