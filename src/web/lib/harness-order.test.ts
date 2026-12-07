import { afterEach, expect, it, vi } from "vitest";
import { orderedHarnesses, readHarnessOrder, saveHarnessOrder } from "./harness-order";

const key = "ensemble.settings.harnessOrder.v1";
const cards = (...ids: string[]) => ids.map((id) => ({ id }));
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
});

it("keeps refreshed card data and appends new executors to the saved order", () => {
  saveHarnessOrder(["pi", "agy", "cursor"]);
  const list = [{ id: "cursor", ready: true }, { id: "codex", ready: false }, { id: "pi", ready: false }];
  const result = orderedHarnesses(list, readHarnessOrder());
  expect(result).toEqual([list[2], list[0], list[1]]);
  expect(result[0]).toBe(list[2]);
  const next = saveHarnessOrder(["codex", "cursor", "pi"]);
  expect(next).toEqual(["codex", "agy", "cursor", "pi"]);
  expect(orderedHarnesses(cards("pi", "agy", "cursor", "codex"), readHarnessOrder())).toEqual(cards(...next));
});

it("handles corrupt or duplicate stored IDs without losing or duplicating cards", () => {
  localStorage.setItem(key, "{");
  expect(readHarnessOrder()).toEqual([]);
  localStorage.setItem(key, JSON.stringify(["agy", null, "gone", "agy", 3]));
  expect(orderedHarnesses(cards("pi", "agy", "cursor"), readHarnessOrder())).toEqual(cards("agy", "pi", "cursor"));
});

it("remembers a move across panel remounts when browser storage is unavailable", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem() { throw new Error("storage unavailable"); },
  });
  saveHarnessOrder(["agy", "pi"]);
  expect(readHarnessOrder()).toEqual(["agy", "pi"]);
  vi.unstubAllGlobals();
  saveHarnessOrder(["pi", "agy"]);
  expect(readHarnessOrder()).toEqual(["pi", "agy"]);
});
