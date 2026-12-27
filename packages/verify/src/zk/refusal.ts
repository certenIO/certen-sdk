/** How the checks of src/zk say no. A name is one of spec/refusals.json. */
export class Refusal extends Error {
  constructor(readonly reason: string, readonly detail = '') {
    super(detail === '' ? reason : `${reason}: ${detail}`);
  }
}
/** Bytes that are not in the form they should have. The caller gives it its name. */
export class Malformed extends Error {}

/** One rule: if it does not hold, the file is refused under this name. */
/** Text that may come from a file, for a line that a person reads: one line, printable ASCII, so that it can neither move the cursor nor begin a line of its own. */
export const oneLine = (s: string): string => s.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** The same in quotes, cut: for a word that the file chose freely. */
export const quoted = (s: string, most = 80): string => oneLine(JSON.stringify(s.length > most ? `${s.slice(0, most)}...` : s));

export function need(ok: boolean, reason: string, detail = ''): asserts ok {
  if (!ok) throw new Refusal(reason, detail);
}
export function form(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Malformed(what);
}
