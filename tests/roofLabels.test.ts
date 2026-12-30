import { describe, expect, it, vi } from "vitest";
import { applyRoofLabelsToMap, occlusionValue, roofLabelValue, type RoofLabelEntry } from "../src/map/roofLabels";
import type { SphyraStyle } from "../src/types";

// 3D labels on the roof (API S-1.0.0-12-004): the style bakes the lift for its 3D pitch; the SDK
// re-lifts POIs and house numbers when the camera pitch changes.

const lift = ["interpolate", ["exponential", 2], ["zoom"], 16, ["interpolate", ["linear"], ["get", "roof"], 0, ["literal", [0, 0]], 200, ["literal", [0, -40]]]];
const entry: RoofLabelEntry = { id: "pois", property: "text-offset", base: [0, 1.05], lift };

function styleWith(layers: RoofLabelEntry[]): SphyraStyle {
  return { version: 8, layers: [], metadata: { "sphyra:roofLabels": { pitch: 60, layers } } } as unknown as SphyraStyle;
}

function fakeMap(existing: string[]) {
  return {
    getLayer: vi.fn((id: string) => (existing.includes(id) ? {} : undefined)),
    setLayoutProperty: vi.fn(),
    setPaintProperty: vi.fn(),
  };
}

describe("roofLabelValue", () => {
  it("is the plain base when the camera looks straight down", () => {
    expect(roofLabelValue(entry, 0)).toEqual([0, 1.05]);
  });

  it("adds sin(pitch) × the lift to the base in every stop", () => {
    expect(roofLabelValue(entry, 30)).toEqual([
      "interpolate", ["exponential", 2], ["zoom"], 16,
      ["interpolate", ["linear"], ["get", "roof"], 0, ["literal", [0, 1.05]], 200, ["literal", [0, -18.95]]],
    ]);
  });
});

describe("applyRoofLabelsToMap", () => {
  it("sets every listed property for the pitch, on layers the map has", () => {
    const map = fakeMap(["pois"]);
    const other: RoofLabelEntry = { ...entry, id: "housenumbers-label", base: [0, 0] };
    applyRoofLabelsToMap(map, styleWith([entry, other]), 30);
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(1);
    expect(map.setLayoutProperty).toHaveBeenCalledWith("pois", "text-offset", roofLabelValue(entry, 30));
  });

  it("does nothing for a style without the table (an older API)", () => {
    const map = fakeMap(["pois"]);
    applyRoofLabelsToMap(map, { version: 8, layers: [], metadata: {} } as unknown as SphyraStyle, 30);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
  });

  it("re-lays out labels only when the pitch moved by a degree or more", () => {
    const map = fakeMap(["pois"]);
    const style = styleWith([entry]);
    applyRoofLabelsToMap(map, style, 45);
    applyRoofLabelsToMap(map, style, 45.4);
    applyRoofLabelsToMap(map, style, 47);
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(2);
  });
});

// Owner round 4: a low building's roof label behind a tall one showed on the tall one.
describe("occlusion", () => {
  const occStyle = () =>
    ({
      version: 8,
      layers: [],
      metadata: { "sphyra:roofLabels": { pitch: 60, layers: [entry], occlusion: { sectors: 16, layers: [{ id: "pois", property: "text-opacity" }] } } },
    }) as unknown as SphyraStyle;

  it("reads the direction the camera looks from and its elevation", () => {
    expect(occlusionValue(16, 60, 0)).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o8"], -1], ["coalesce", ["get", "o9"], -1]], 15], 0, 1]);
    expect(occlusionValue(16, 45, 90)).toEqual(["case", [">=", ["max", ["coalesce", ["get", "o12"], -1], ["coalesce", ["get", "o13"], -1]], 30], 0, 1]);
    expect(occlusionValue(16, 0, 10)).toBe(1);
  });

  it("hides labels for the camera's pitch and bearing, and again when it turns to another sector", () => {
    const map = fakeMap(["pois"]);
    const style = occStyle();
    applyRoofLabelsToMap(map, style, 60, 0);
    expect(map.setPaintProperty).toHaveBeenLastCalledWith("pois", "text-opacity", occlusionValue(16, 60, 0));
    applyRoofLabelsToMap(map, style, 60, 3); // same pair of sectors: nothing to do
    expect(map.setPaintProperty).toHaveBeenCalledTimes(1);
    applyRoofLabelsToMap(map, style, 60, 90);
    expect(map.setPaintProperty).toHaveBeenLastCalledWith("pois", "text-opacity", occlusionValue(16, 60, 90));
  });
});

