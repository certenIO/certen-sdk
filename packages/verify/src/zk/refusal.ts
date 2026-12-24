/** How the checks of src/zk say no. A name is one of spec/refusals.json. */
export class Refusal extends Error {
  constructor(readonly reason: string, readonly detail = '') {
    super(detail === '' ? reason : `${reason}: ${detail}`);
  }
}
/** Bytes that are not in the form they should have. The caller gives it its name. */
export class Malformed extends Error {}

/** One rule: if it does not hold, the file is refused under this name. */
export function need(ok: boolean, reason: string, detail = ''): asserts ok {
  if (!ok) throw new Refusal(reason, detail);
}
export function form(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Malformed(what);
}
