import { describe, expect, it, vi } from "vitest";
import { applyRoofLabelsToMap, roofLabelValue, type RoofLabelEntry } from "../src/map/roofLabels";
import type { SphyraStyle } from "../src/types";

// 3D labels on the roof (API S-1.0.0-12-004): the style bakes the lift for its 3D pitch; the SDK
// re-lifts POIs and house numbers when the camera pitch changes.

const lift = ["interpolate", ["exponential", 2], ["zoom"], 16, ["interpolate", ["linear"], ["get", "roof"], 0, ["literal", [0, 0]], 200, ["literal", [0, -40]]]];
const entry: RoofLabelEntry = { id: "pois", property: "text-offset", base: [0, 1.05], lift };

function styleWith(layers: RoofLabelEntry[]): SphyraStyle {
  return { version: 8, layers: [], metadata: { "sphyra:roofLabels": { pitch: 60, layers } } } as unknown as SphyraStyle;
}

function fakeMap(existing: string[]) {
  return { getLayer: vi.fn((id: string) => (existing.includes(id) ? {} : undefined)), setLayoutProperty: vi.fn() };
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
