import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MOVING, Moving, PAIRS, RELEASE, ran } from '../../sdk/test/helpers/kernel-moving.js';
import { certen, envelope, newHome } from './helpers/run-cli.js';

/** `certen kernel fleet`: many accounts, the public list as it is served, and a folder that remembers. */
const { A, C, A2, C2, A9, C9 } = PAIRS;
const KERNELS = ['ab', 'ac', 'ad'].map((x) => `0x${x.repeat(20)}`);
const entry = (kernel: string, more: object = {}) => ({ chainId: MOVING.chainId, kernel, controlURL: MOVING.control, principalURL: MOVING.account, verdict: 'kernel', ...more });
let w: Moving, home: string;
const put = (name: string, what: unknown) => writeFileSync(join(home, name), JSON.stringify(what));
const report = () => JSON.parse(readFileSync(join(home, 'move', 'fleet.json'), 'utf8'));
const fleet = (...more: string[]) => certen(['kernel', 'fleet', '--kernels', 'kernels.json', '--release', 'release.json', '--dir', 'move', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--anchor', A2.anchor, ...more], { home });
beforeEach(async () => { w = await new Moving().start(); home = newHome(); put('release.json', RELEASE); put('kernels.json', { kernels: [...KERNELS.map((k) => entry(k)), entry(`0x${'ee'.repeat(20)}`, { verdict: 'not a kernel' })] }); });
afterEach(() => { w.stop(); });

describe('certen kernel fleet', () => {
  it('leads every account of the list through both changes; what it writes builds, and an old change does not stay', async () => {
    const first = await fleet('--json');
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(envelope(first).data).toMatchObject({ left: 3, changesLeft: 6, count: { sign: 3, done: 0 }, notices: [{ control: MOVING.control }] });
    for (const k of KERNELS) {
      const built = await certen(['--json', 'kernel', 'build', '--spec', `move/84532-${k}.change.json`, '--context', `move/84532-${k}.context.json`, '--rpc', `84532=${w.url}`, '--release', 'release.json'], { home });
      expect(built.code, built.stdout + built.stderr).toBe(0);
      expect(envelope(built).data!.intent.legs[0]).toMatchObject({ kernel: k, ops: [{ addr: A2.address }, { addr: C2.address }] });
    }
    ran(w, [A, C, A2, C2]);
    const second = await fleet();
    expect(second.code, second.stdout + second.stderr).toBe(0);
    expect(second.stdout).toContain('second change: remove');
    expect(second.stdout).toContain('1 entries of the list are no kernel account by its own verdict');
    expect(second.stdout).toContain('0 of 3 done, 3 left, 3 changes to go');
    expect(JSON.parse(readFileSync(join(home, 'move', `84532-${KERNELS[0]}.change.json`), 'utf8')).legs[0].ops).toEqual([{ kind: 'remove', addr: A.address }, { kind: 'remove', addr: C.address }]);
    ran(w, [A2, C2]);
    const done = await fleet('--json');
    expect(envelope(done).data).toMatchObject({ left: 0, changesLeft: 0, notices: [], files: [] });
    expect(existsSync(join(home, 'move', `84532-${KERNELS[0]}.change.json`))).toBe(false);
  }, 90_000);

  it('since when a change is due is kept in the folder', async () => {
    await fleet('--json');
    const was = report();
    put('move/fleet.json', { ...was, rows: was.rows.map((r: object) => ({ ...r, since: 1_790_000_000 })) });
    const later = await fleet();
    expect(later.stdout).toContain('due since 2026-09-21');
    expect(report().notices[0].text).toContain('asked for since 2026-09-21');
  }, 60_000);

  it('an account that CERTEN has given up is named with the reason, and is not one that is missing', async () => {
    await fleet('--json');
    put('kernels.json', { kernels: [entry(KERNELS[0]!), entry(KERNELS[1]!, { verdict: 'given-up', reason: 'its verifier\u001b[2J is gone' }), entry(KERNELS[2]!, { verdict: 'unsafe' })] });
    const r = await fleet('--json', '--gone', `84532:${KERNELS[2]}`);
    expect(r.code, r.stdout).toBe(0);
    expect(envelope(r).data).toMatchObject({ count: { sign: 1, unread: 0 }, notKernels: 1, givenUp: [{ chainId: '84532', kernel: KERNELS[1] }] });
    const text = (await fleet()).stdout;
    expect(text).toMatch(/given up 84532 .*is gone\. CERTEN serves it no more/);
    expect(text).not.toContain('\u001b');
  }, 60_000);

  it('is a failure as long as one account could not be read or is no longer on the list, and still says all the others', async () => {
    await fleet('--json');
    put('kernels.json', { kernels: [entry(KERNELS[0]!), entry(KERNELS[1]!, { chainId: 421614 })] });
    const r = await fleet('--json');
    expect(r.code).toBe(1);
    expect(envelope(r).error).toMatchObject({ code: 'KERNEL_FLEET_UNREAD', details: { count: { sign: 1, unread: 3 } } });
    expect(report().rows.map((x: { code?: string }) => x.code).sort()).toEqual(['KERNEL_FLEET_GONE', 'KERNEL_FLEET_GONE', 'KERNEL_NODE_MISSING', undefined].sort());
    // The two that are gone may be gone, and so may the entry that the second look alone saw on another chain; one entry without a control account is a line, and not the end.
    put('kernels.json', { kernels: [entry(KERNELS[0]!), entry(KERNELS[1]!, { controlURL: '' })] });
    const known = await fleet('--json', '--gone', `84532:${KERNELS[2]}`, '--gone', `84532:${KERNELS[1]}`, '--gone', `421614:${KERNELS[1]}`);
    expect(known.code, known.stdout).toBe(0);
    expect(envelope(known).data).toMatchObject({ count: { sign: 1, refused: 1, unread: 0 }, notKernels: 0 });
    expect((await fleet('--json', '--gone', 'nothing')).code).toBe(2);
  }, 60_000);

  it('--moving-to: the accounts of an identity that Accumulate will move are got ready, and without the word the change that undoes it is said with a warning', async () => {
    ran(w, [A2, C2, A9, C9]);
    const unaware = await fleet();
    expect(unaware.stdout).toMatch(/second change: remove[^\n]*\n[^\n]*If Accumulate is about to move the account to partition BVN2[^\n]*do not make this change/);
    const ready = await fleet('--moving-to', 'acc://Harbor.acme=BVN2');
    expect(ready.code, ready.stdout + ready.stderr).toBe(0);
    expect(ready.stdout).toMatch(/waiting [^\n]*after the move to BVN2: remove[^\n]*\n[^\n]*Ready for the move/);
    expect(ready.stdout).toContain('0 of 3 done, 3 left, 3 changes to go');
    expect(report()).toMatchObject({ files: [], notices: [] });
    ran(w, [A2, C2]);
    expect(envelope(await fleet('--json', '--moving-to', 'harbor.acme=BVN2')).data).toMatchObject({ count: { sign: 3 }, notices: [{ text: expect.stringMatching(/add the adapters for partition BVN2/) }] });
    expect(JSON.parse(readFileSync(join(home, 'move', `84532-${KERNELS[0]}.context.json`), 'utf8')).movingTo).toBe('BVN2');
    // The list is public: what it says of a move is not a person's word.
    put('kernels.json', { kernels: KERNELS.map((k) => entry(k, { movingTo: 'BVN2' })) });
    expect(envelope(await fleet('--json')).data).toMatchObject({ count: { done: 3 } });
    for (const bad of [['BVN2'], [''], ['harbor.acme='], ['nobody.acme=BVN2'], ['harbor.acme=BVN2', '--moving-to', 'harbor.acme=BVN3']]) expect([bad, (await fleet('--json', '--moving-to', ...bad)).code]).toEqual([bad, 2]);
  }, 90_000);

  it('leaves a folder of somebody else, and one of another choice of accounts, as it is', async () => {
    mkdirSync(join(home, 'move')); put('move/notes.txt', 'mine');
    const taken = await fleet('--json');
    expect([taken.code, envelope(taken).error!.code, existsSync(join(home, 'move', 'fleet.json'))]).toEqual([2, 'KERNEL_FLEET_FOLDER', false]);
    expect((await fleet('--json', '--dir', 'mine', '--under', 'acc://harbor.acme')).code).toBe(0);
    expect(envelope(await fleet('--json', '--dir', 'mine')).error!.code).toBe('KERNEL_FLEET_FOLDER');
    expect(envelope(await fleet('--json', '--dir', 'other', '--under', 'nobody.acme')).error!.code).toBe('KERNEL_FLEET_LIST');
  }, 60_000);
});
