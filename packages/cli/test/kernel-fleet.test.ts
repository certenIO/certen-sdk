import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MOVING, Moving, PAIRS, RELEASE, ran } from '../../sdk/test/helpers/kernel-moving.js';
import { certen, envelope, newHome } from './helpers/run-cli.js';

/** `certen kernel fleet`: many accounts, the public list as it is served, and a folder that remembers. */
const { A, C, A2, C2, A9, C9, V1 } = PAIRS;
const KERNELS = ['ab', 'ac', 'ad'].map((x) => `0x${x.repeat(20)}`);
const entry = (kernel: string, more: object = {}) => ({ chainId: MOVING.chainId, kernel, controlURL: MOVING.control, principalURL: MOVING.account, verdict: 'kernel', ...more });
let w: Moving, home: string;
const put = (name: string, what: unknown) => writeFileSync(join(home, name), JSON.stringify(what));
const report = () => JSON.parse(readFileSync(join(home, 'move', 'fleet.json'), 'utf8'));
const fleet = (...more: string[]) => certen(['kernel', 'fleet', '--kernels', 'kernels.json', '--release', 'release.json', '--dir', 'move', '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--anchor', A2.anchor, ...more], { home });
beforeEach(async () => { w = await new Moving().start(); home = newHome(); put('release.json', RELEASE); put('kernels.json', { kernels: [...KERNELS.map((k) => entry(k)), entry(`0x${'ee'.repeat(20)}`, { verdict: 'not a kernel' })] }); });
afterEach(() => { w.stop(); });

describe('certen kernel fleet', () => {
  it('tells who has the new pair apart from who is done, on the screen and in the file, before and after the update', async () => {
    w.has = [PAIRS.OLD]; w.level = 0;
    expect((await fleet()).stdout).toContain('New pair: 0 of 3 accounts have it, 3 not yet.');
    w.has = [PAIRS.OLD, A2, C2];
    const seated = await fleet();
    expect(seated.stdout).toContain('New pair: 3 of 3 accounts have it (3 of them still have older adapters to remove), 0 not yet.');
    expect(seated.stdout).toMatch(/It has the new pair\. The change that is left removes A4 \(0xd4/);
    expect(report()).toMatchObject({ left: 3, toRemove: 3, short: 0, pairs: { seated: 3, coming: 0, contested: 0, missing: 0, lost: 0, unknown: 0, none: 0 }, rows: KERNELS.map(() => ({ pair: 'seated', state: 'waiting' })) });
    w.has = [PAIRS.OLD]; w.level = 2;
    const e = await w.change([A2, C2].map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash })), 100 * 3600);
    w.written = [e]; w.blocks[e.hash] = w.turned - 2;
    expect(envelope(await fleet('--json')).error).toMatchObject({ code: 'KERNEL_FLEET_REFUSED', details: { toRemove: 0, pairs: { coming: 1, lost: 2 } } });
    const after = report();
    expect(after.rows.find((r: { kernel: string }) => r.kernel === MOVING.kernel)).toMatchObject({ state: 'running', pair: 'coming' });
    expect(after.pairs).toMatchObject({ coming: 1, lost: 2 });
  }, 90_000);
  it('says when another change can run first, and when little time is left', async () => {
    w.has = [PAIRS.OLD]; w.level = 0;
    const add = (...v: { address: string; codeHash: string }[]) => v.map((x) => ({ kind: 'add', addr: x.address, codeHash: x.codeHash }));
    const e = await w.change(add(A2, C2), 50 * 3600), other = await w.change(add(A, C), 100 * 3600);
    w.written = [e];
    const short = await fleet();
    expect(short.stdout).toContain('New pair: 0 of 3 accounts have it, 1 have it on the way (written in time on Accumulate, not run yet; 1 of them with less than 72 hours left), 2 not yet.');
    expect(short.stdout).toMatch(/Less than 72 hours are left of the window of its change: have it proven and run first\./);
    expect(report()).toMatchObject({ short: 1 });
    expect((await fleet('--short', '24h')).stdout).toContain('1 have it on the way (written in time on Accumulate, not run yet), 2 not yet.');
    w.written = [e, other];
    const two = await fleet();
    expect(two.stdout).toContain('New pair: 0 of 3 accounts have it, 1 not sure: another change can run first, 2 not yet.');
    expect(two.stdout).toContain(`Another change of this account can still run, so do not count on the new pair: ${other.hash} (signed).`);
    expect(report()).toMatchObject({ short: 0, pairs: { coming: 0, contested: 1, missing: 2 } });
    const n = envelope(await certen(['--json', 'kernel', 'next', MOVING.kernel, '--control', MOVING.control, '--chain-id', '84532', '--rpc', w.url, '--release', 'release.json', '--accumulate-rpc', w.url, '--anchor', A2.anchor], { home })).error!;
    expect(n).toMatchObject({ code: 'KERNEL_NEXT_NOT_YET', message: expect.stringMatching(/another change of this account can run first/), details: { newPair: 'contested', rivals: [{ txHash: other.hash, leaves: 'other' }] } });
  }, 90_000);
  it('leads every account of the list through both changes; what it writes builds, and an old change does not stay', async () => {
    const first = await fleet('--json');
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(envelope(first).data).toMatchObject({ left: 3, changesLeft: 6, count: { sign: 3, done: 0 }, notices: [{ control: MOVING.control }] });
    for (const k of KERNELS) {
      const built = await certen(['--json', 'kernel', 'build', '--spec', `move/84532-${k}.change.json`, '--context', `move/84532-${k}.context.json`, '--rpc', `84532=${w.url}`, '--accumulate-rpc', w.url, '--release', 'release.json'], { home });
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
    // Nothing is unread any more; one that cannot be moved as it is ends in a failure of its own name.
    expect(known.code, known.stdout).toBe(1);
    expect(envelope(known).error).toMatchObject({ code: 'KERNEL_FLEET_REFUSED', details: { count: { sign: 1, refused: 1, unread: 0 }, refused: [{ kernel: KERNELS[1], code: 'KERNEL_FLEET_LIST' }] } });
    expect(report()).toMatchObject({ count: { sign: 1, refused: 1, unread: 0 }, notLookedAt: [] });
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
    // And the word of the look before is not forgotten: without it nobody is asked for anything, until somebody says that no move is coming.
    const forgot = await fleet();
    expect(forgot.stdout).toMatch(/waiting [^\n]*\n[^\n]*An earlier look was told that Accumulate will move this account to partition BVN2, and this one was not[^\n]*--not-moving/);
    expect(report()).toMatchObject({ count: { done: 0, waiting: 3 }, files: [], notices: [], rows: [{ moveUnsaid: 'BVN2' }, { moveUnsaid: 'BVN2' }, { moveUnsaid: 'BVN2' }] });
    expect(envelope(await fleet('--json', '--not-moving', 'harbor.acme')).data).toMatchObject({ count: { done: 3 } });
    for (const bad of [['nobody.acme'], ['harbor.acme', '--moving-to', 'harbor.acme=BVN2']]) expect([bad, (await fleet('--json', '--not-moving', ...bad)).code]).toEqual([bad, 2]);
    expect(envelope(await fleet('--json')).data).toMatchObject({ count: { done: 3 } });
    for (const bad of [['BVN2'], [''], ['harbor.acme='], ['nobody.acme=BVN2'], ['harbor.acme=BVN2', '--moving-to', 'harbor.acme=BVN3']]) expect([bad, (await fleet('--json', '--moving-to', ...bad)).code]).toEqual([bad, 2]);
  }, 150_000);

  it('leaves a folder of somebody else, and one of another choice of accounts, as it is', async () => {
    mkdirSync(join(home, 'move')); put('move/notes.txt', 'mine');
    const taken = await fleet('--json');
    expect([taken.code, envelope(taken).error!.code, existsSync(join(home, 'move', 'fleet.json'))]).toEqual([2, 'KERNEL_FLEET_FOLDER', false]);
    expect((await fleet('--json', '--dir', 'mine', '--under', 'acc://harbor.acme')).code).toBe(0);
    expect(envelope(await fleet('--json', '--dir', 'mine')).error!.code).toBe('KERNEL_FLEET_FOLDER');
    expect(envelope(await fleet('--json', '--dir', 'other', '--under', 'nobody.acme')).error!.code).toBe('KERNEL_FLEET_LIST');
  }, 60_000);
  it('when all accounts of an owner are given up, says so and why, and leaves no old change file', async () => {
    put('kernels.json', { kernels: [entry(KERNELS[0]!), entry(KERNELS[1]!, { controlURL: 'acc://other.acme/control' })] });
    expect((await fleet('--json', '--under', 'harbor.acme')).code).toBe(0);
    expect(existsSync(join(home, 'move', `84532-${KERNELS[0]}.change.json`))).toBe(true);
    put('kernels.json', { kernels: [entry(KERNELS[0]!, { verdict: 'given-up', reason: 'its verifiers are gone' }), entry(KERNELS[1]!, { verdict: 'given-up', reason: 'of somebody else', controlURL: 'acc://other.acme/control' })] });
    const r = await fleet('--under', 'harbor.acme');
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/given up 84532 +0x(ab)+: its verifiers are gone\. CERTEN serves it no more\. Send no money to it\. At the last look that saw it, it was in the middle: first change: add \(sign\)/);
    expect(r.stdout).toContain('There is nothing to move: the one account under harbor.acme is given up.');
    expect(r.stdout).toContain('0 of 0 done, 0 left, 0 changes to go, 1 given up and not counted.');
    expect(r.stdout).not.toContain('of somebody else');
    expect(existsSync(join(home, 'move', `84532-${KERNELS[0]}.change.json`))).toBe(false);
    // What it was in the middle of is still known at the look after that one.
    expect(envelope(await fleet('--json', '--under', 'harbor.acme')).data).toMatchObject({ rows: [], left: 0, givenUp: [{ kernel: KERNELS[0], reason: 'its verifiers are gone', was: { state: 'sign', change: 'add' } }] });
  }, 90_000);

  it('a list that contradicts itself is a line, with nothing to sign, and ends in a failure; other verdicts are named', async () => {
    put('kernels.json', { kernels: [entry(KERNELS[0]!), entry(KERNELS[0]!, { verdict: 'given-up', reason: 'x' }), entry(KERNELS[1]!, { verdict: 'given-up', reason: 'y', chainId: '0x14a34' }), entry(KERNELS[2]!, { verdict: 'no-code' })] });
    const r = await fleet('--json');
    expect([r.code, envelope(r).error!.code]).toEqual([1, 'KERNEL_FLEET_REFUSED']);
    expect(envelope(r).error!.details.refused).toEqual([expect.objectContaining({ kernel: KERNELS[1], code: 'KERNEL_FLEET_LIST', why: expect.stringMatching(/given up \(y\).*0x14a34/) }), expect.objectContaining({ kernel: KERNELS[0], code: 'KERNEL_FLEET_LIST', why: expect.stringMatching(/twice.*given up \(x\)/) })]);
    expect(report()).toMatchObject({ files: [], givenUp: [], notLookedAt: [{ chainId: '84532', kernel: KERNELS[2], verdict: 'no-code' }] });
    // What the list says is another's: it does not steer the terminal.
    const esc = String.fromCharCode(27);
    put('kernels.json', { kernels: [entry(`${esc}[2Jkernel`, { verdict: 'given-up', reason: `${esc}[2Jreason` })] });
    const shown = await fleet();
    expect(shown.stdout).toContain('is given up (');
    expect(shown.stdout + shown.stderr).not.toContain(esc);
  }, 60_000);

  it('a look that ends in an error leaves no change file of the look before, and does not forget since when', async () => {
    await fleet('--json');
    const was = report();
    put('move/fleet.json', { ...was, rows: was.rows.map((r: object) => ({ ...r, since: 1_790_000_000 })) });
    expect((await fleet('--json', '--anchor', `0x${'77'.repeat(20)}`)).code).toBe(1);
    expect(readdirSync(join(home, 'move'))).toEqual(['fleet.json']);
    expect(report()).toMatchObject({ files: [], rows: [{ since: 1_790_000_000 }, { since: 1_790_000_000 }, { since: 1_790_000_000 }] });
  }, 60_000);

  it('the text says who else can move an account, and when the second node was silent, also when all is done', async () => {
    const X = { address: `0x${'5e'.repeat(20)}` };
    put('kernels.json', { kernels: [entry(KERNELS[0]!)] });
    ran(w, [A2, C2, V1, X]);
    const r = await fleet('--second-accumulate-rpc', 'http://localhost:1');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/^ *done /m);
    expect(r.stdout).toContain(`It has ${X.address} too, which the release list does not name`);
    expect(r.stdout).toMatch(/It trusts V1 \(0x(b1)+\) too, for which the validators sign: whoever has their keys can move what the account holds/);
    expect(r.stdout).toMatch(/The second Accumulate node did not say which partition/);
    expect(r.stdout).toContain('1 of 1 done, 0 left, 0 changes to go; 1 rests on the word of one Accumulate node alone.');
    expect((await fleet()).stdout).not.toContain('the word of one');
    // One whose next change is not known is counted beside the changes that are.
    w.level = null;
    expect((await fleet()).stdout).toContain('0 changes to go, and 1 accounts whose next change is not known');
  }, 60_000);
});
