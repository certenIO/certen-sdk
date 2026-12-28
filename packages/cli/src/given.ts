/** The parameters that a person gave. The SDK refuses a limit (a deadline, a further approver, an idempotency key) that is there without a value: it got lost on the way. */
export function given<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}
