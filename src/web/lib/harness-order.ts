const STORAGE_KEY = "ensemble.settings.harnessOrder.v1";
let unsavedOrder: string[] | undefined;

export function readHarnessOrder(): string[] {
  if (unsavedOrder) return [...unsavedOrder];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))];
  } catch {
    return [];
  }
}

/** Use fresh probe data for every card. Newly discovered executors follow in discovery order. */
export function orderedHarnesses<T extends { id: string }>(harnesses: readonly T[], preferred: readonly string[]): T[] {
  const remaining = new Map(harnesses.map((harness) => [harness.id, harness]));
  const ordered: T[] = [];
  for (const id of preferred) {
    const harness = remaining.get(id);
    if (harness) {
      ordered.push(harness);
      remaining.delete(id);
    }
  }
  return [...ordered, ...remaining.values()];
}

export function saveHarnessOrder(visibleIds: readonly string[], previous: readonly string[] = []): string[] {
  const visible = new Set(visibleIds);
  const moved = [...visible];
  const known = new Set([...readHarnessOrder(), ...previous]);
  let index = 0;
  // Only replace slots occupied by visible cards. A temporarily missing executor keeps its place.
  const order = Array.from(known, (id) => visible.has(id) ? moved[index++]! : id);
  order.push(...moved.slice(index));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(order));
    unsavedOrder = undefined;
  } catch {
    unsavedOrder = [...order];
  }
  return order;
}
