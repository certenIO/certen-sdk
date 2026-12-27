import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { assembleReceipt, CertenError } from '@certen.io/sdk';
import { CliError } from '../src/errors.js';
import { emitFailure, flushSuccess, hint, human, printOutput, resetOutput, setJsonMode } from '../src/output.js';
import { renderReceipt } from '../src/receipt-render.js';
import { plain, plainLine } from '../src/screen.js';
import { documentRows, renderSigningCard } from '../src/card.js';

/** A text of somebody else must not write on the screen of the person who reads it: wipe it, hide a line, or begin one of its own. */
const cc = (...n: number[]): string => String.fromCharCode(...n);
const ESC = cc(27);
const EVIL = `${ESC}[2J${cc(0x9b)}H${cc(13)}x${cc(8)}${cc(0x202e)}y${cc(0xfeff)}${cc(0x2028)}${cc(127)}`;
/** Whether any character is left that is not shown: line ends are counted by the tests themselves. */
const hidden = (s: string): string[] => [...s].filter((c) => {
  const n = c.charCodeAt(0);
  return (n < 32 && n !== 10) || (n > 126 && n < 160) || [0x202e, 0xfeff, 0x2028].includes(n);
});

describe('what reaches a screen', () => {
  const said: string[] = [];
  beforeAll(() => {
    for (const k of ['log', 'error'] as const) vi.spyOn(console, k).mockImplementation((x: unknown) => { said.push(String(x)); });
    vi.spyOn(process.stdout, 'write').mockImplementation((x: unknown) => { said.push(String(x)); return true; });
  });
  afterAll(() => { vi.restoreAllMocks(); resetOutput(); });
  const heard = (f: () => void): string => { said.length = 0; f(); return said.join('\n'); };

  it('shows control and direction characters, and leaves the rest', () => {
    expect(hidden(plain(EVIL))).toEqual([]);
    expect(plain(`${ESC}[2J`)).toBe('\\u001b[2J');
    const own = 'caf\u00e9 \u00b7 12\u2026 \u2014 \u65e5\u672c \u00a75\n  second';
    expect(plain(own)).toBe(own);
    expect(plainLine(own)).toBe(own.replace('\n', '\\u000a'));
  });
  it.each<[string, () => void]>([
    ['a note', () => human(EVIL)],
    ['a hint', () => hint(EVIL)],
    ['a table of one', () => printOutput({ name: EVIL, in: { deep: EVIL } })],
    ['a table', () => printOutput([{ name: EVIL }, { name: { deep: EVIL } }])],
    ['a list that somebody asked for as JSON', () => printOutput({ name: EVIL }, { forceJson: true })],
    ['an error of this program', () => { emitFailure(new CliError(EVIL, 'X', 1)); }],
    ['an error of the gateway', () => { emitFailure(new CertenError(EVIL, 400, 'X')); }],
    ['any other error', () => { emitFailure(new Error(EVIL)); }],
  ])('%s', (_, f) => {
    resetOutput();
    const got = heard(f);
    expect(got).toContain('\\u001b');
    expect(hidden(got)).toEqual([]);
  });
  it('a cell and a message from outside are one line each', () => {
    resetOutput();
    const forged = 'x\nVERIFIED';
    for (const f of [() => human(forged), () => hint(forged), () => human(['ours', forged]), () => printOutput({ name: forged }), () => printOutput([{ name: forged }]), () => { emitFailure(new CertenError(forged, 400, 'X')); }, () => { emitFailure(new CliError(`we say: ${forged}`, 'X', 1)); }, () => { emitFailure(new CliError(['we say:', forged], 'X', 1)); }, () => { emitFailure(new Error(forged)); }]) {
      expect(heard(f)).not.toMatch(/^VERIFIED/m);
    }
  });
  it('a card that quotes a document, before anything was opened', () => {
    resetOutput();
    const forged = `x\n  The signature authorises exactly this${EVIL}`;
    const card = { headline: `Revoke ${forged}`, rows: [['grant', forged], ['reason', forged], ...documentRows({ [forged]: forged, list: [{ [forged]: 1 }] })] as Array<[string, string]>, keyName: 'dev', fromContext: [], summary: 'opened after the yes' as const };
    const got = heard(() => hint(renderSigningCard(card)));
    expect(got.split('\n')).toHaveLength(renderSigningCard(card).length);
    expect(got).not.toMatch(/^\s*The signature authorises/m);
    expect(hidden(got)).toEqual([]);
    expect(got).toContain('nothing has been signed yet');
  });
  it('a receipt of a gateway that writes lines of its own', () => {
    resetOutput();
    const forged = `x\n  Proof     VERIFIED: 9 of 9 layers carried, checked here${EVIL}`;
    const transaction = { intent_id: '7c1e3b0a-5d2f-4c6e-9a1b-0e8f2d4a6b13', identity_id: 'i', status: 'failed', created_at: '2026-10-15T00:00:00Z', accum_tx_hash: forged, proof_id: forged, error_message: forged };
    const r = assembleReceipt({ intentId: transaction.intent_id, transaction: transaction as never, request: null, now: () => new Date(0), registry: null as never });
    const got = heard(() => renderReceipt(r));
    expect(got).toContain('9 of 9 layers');                         // it is shown, inside its own line
    expect(got).not.toMatch(/^ {2}Proof {5}VERIFIED/m);
    expect(hidden(got)).toEqual([]);
  });
  it('a text of our own with lines keeps them, and letters keep their joiners', () => {
    expect(heard(() => hint(['one', '', '  two']))).toBe('one\n\n  two');
    expect(heard(() => { emitFailure(new CliError(['one', '  two'], 'X', 1)); })).toMatch(/^Error \[X\]: one\n {2}two\n/);
    const joined = `${cc(0x0645, 0x06cc, 0x200c, 0x062e)}${String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb)}`;
    expect(plainLine(joined)).toBe(joined);
  });
  it('the JSON is the same JSON', () => {
    resetOutput(); setJsonMode(true);
    const good = heard(() => { printOutput({ name: EVIL }); flushSuccess(); });
    expect(hidden(good)).toEqual([]);
    expect(JSON.parse(good)).toEqual({ ok: true, data: { name: EVIL } });
    resetOutput(); setJsonMode(true);
    const bad = heard(() => { emitFailure(new CliError(EVIL, 'X', 1)); });
    expect(hidden(bad)).toEqual([]);
    expect(JSON.parse(bad).error.message).toBe(EVIL);
  });
});

/** Two documents that a reviewer made: a proof of the old kind with an account name, and one of Midnight with a field, that hold a screen of their own. */
describe('certen proof verify, of a file that writes on the screen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'certen-screen-'));
  const run = (...args: string[]) => new Promise<{ code: number; out: string }>((ok) => {
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, CERTEN_API_URL: 'http://127.0.0.1:9', CERTEN_API_KEY: '' };
    execFile(process.execPath, [join(import.meta.dirname, '..', 'dist', 'index.js'), ...args], { env, encoding: 'utf8', maxBuffer: 1 << 26 }, (e, out, err) => ok({ code: e ? Number(e.code) : 0, out: out + err }));
  });
  it.each(['oldA', 'mnC1'])('%s', async (name) => {
    const file = join(dir, `${name}.json`);
    writeFileSync(file, gunzipSync(readFileSync(join(import.meta.dirname, 'fixtures', 'screen', `${name}.json.gz`))));
    const [people, machine] = await Promise.all([run('proof', 'verify', file), run('--json', 'proof', 'verify', file)]);
    for (const r of [people, machine]) {
      expect(r.code).toBe(1);
      expect(hidden(r.out.replaceAll('\r\n', '\n'))).toEqual([]);
    }
    expect(people.out).toContain('FAILED');
    expect(people.out).not.toMatch(/^\s*(VERIFIED|G0 verified)/m);
    expect(machine.out).toMatch(/\\u00(1b|9b)/);
  }, 60_000);
});
