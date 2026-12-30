import { describe, expect, it, vi } from "vitest";
import { applyLanguageToMap } from "../src/map/language";

const symbol = (id: string, textField: unknown) => ({ id, type: "symbol", layout: { "text-field": textField } });
const houseNumber = [
  "case",
  ["has", "addr:unit"],
  ["concat", ["get", "addr:housenumber"], "/", ["get", "addr:unit"]],
  ["get", "addr:housenumber"],
];
const russian = ["coalesce", ["get", "name:ru"], ["get", "name"]];

function apply(textField: unknown) {
  const setLayoutProperty = vi.fn();
  applyLanguageToMap({ getStyle: () => ({ layers: [symbol("layer", textField)] }), setLayoutProperty }, "ru");
  return setLayoutProperty;
}

describe("applyLanguageToMap", () => {
  it.each([
    ["house numbers", houseNumber],
    ["entrance numbers", ["concat", "→ ", ["coalesce", ["get", "ref"], ["get", "apartments"]]]],
    ["a plain property", ["get", "ref"]],
  ])("leaves %s alone", (_, textField) => {
    expect(apply(textField)).not.toHaveBeenCalled();
  });

  it("rewrites a name label, also one already in another language", () => {
    for (const field of [["get", "name"], ["coalesce", ["get", "name:hy"], ["get", "name"]]]) {
      expect(apply(field)).toHaveBeenCalledWith("layer", "text-field", russian);
    }
  });

  it("rewrites the names inside a case and keeps its conditions", () => {
    const field = ["case", ["has", "name"], ["coalesce", ["get", "name:hy"], ["get", "name"]], ""];
    expect(apply(field)).toHaveBeenCalledWith("layer", "text-field", ["case", ["has", "name"], russian, ""]);
  });
});
