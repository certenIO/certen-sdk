/** A named refusal of the Midnight module; any other error is named "internal" (attest.NameOf). */
export class MnRefusal extends Error {
  constructor(readonly refusalName: string, readonly detail = '') {
    super(detail === '' ? refusalName : `${refusalName}: ${detail}`);
  }
}

/** What a proof checker answers when it refuses: a name when it gives one, and whether its two checkers disagreed. */
export interface CheckerError {
  readonly message: string;
  readonly refusalName?: string;
  readonly isCheckerDisagreement?: boolean;
}

export const refuse = (name: string, detail = ''): never => {
  throw new MnRefusal(name, detail);
};

export function nameOf(e: unknown): string {
  if (e instanceof MnRefusal) return e.refusalName;
  const n = (e as { refusalName?: unknown } | null)?.refusalName;
  return typeof n === 'string' ? n : 'internal';
}

export const messageOf = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'object' && e && 'message' in e ? String((e as { message: unknown }).message) : String(e));
