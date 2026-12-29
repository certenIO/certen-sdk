import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { kernelEvmReaderFromRpc, kernelNext, type KernelNextParams } from '../src/index.js';
import { nextAdapterStep } from '../src/kernel/partition.js';
import { MOVING, Moving, OURS, PAIRS, RELEASE, STRANGER } from './helpers/kernel-moving.js';

/**
 * What `kernelNext` reads is known or it is not. What is not known about the account holds the change up; what is not known about the entry of a stranger is named and holds up nothing.
 */
const { A, C, A2, C2, OLD, V1 } = PAIRS;
const add = (...v: { address: string; codeHash: `0x${string}` }[]) => v.map((x) => ({ kind: 'add' as const, addr: x.address, codeHash: x.codeHash }));
let w: Moving;
beforeEach(async () => { w = await new Moving().start(); });
afterEach(() => { w.stop(); });
const next = (more: Partial<KernelNextParams> = {}) => kernelNext({ chainId: MOVING.chainId, kernel: MOVING.kernel, control: MOVING.control, evm: kernelEvmReaderFromRpc({ [MOVING.chainId]: w.url }), accumulateRpc: w.url, release: RELEASE, anchor: A2.anchor, ...more });
const UNREADABLE = 'KERNEL_ACCOUNT_UNREADABLE';
const HASH = 'ab'.repeat(32), OUR_BOOK = 'acc://harbor.acme/control-book';
const range = (records: object[], total = records.length) => ({ recordType: 'range', start: 0, total, ...(records.length ? { records } : {}) });
const said = (signature: object, more: object = {}) => ({ recordType: 'message', message: { type: 'signature', signature }, ...more });
const byKey = (page: string, more: object = {}) => ({ type: 'ed25519', publicKey: OURS.publicKey, signer: page, signerVersion: 3, ...more });
const setOf = (url: string, messages: object[], total = messages.length) => ({ recordType: 'signatureSet', account: { type: 'keyPage', url }, signatures: range(messages, total) });

describe('a signature that waits with a payment', () => {
  /** The payment with these sets of signatures: what `next` does about it. */
  const judge = async (...sets: object[]) => {
    w.waiting = [{ ...await w.payment(), signatures: range(sets) }];
    return next().then((r) => (r.ready ? 'nobody' : r.waits[0]!.why === 'payment' ? 'accepted' : r.waits[0]!.why), (e) => { if (e.code !== UNREADABLE) throw e; expect(e.message).toContain(w.waiting[0]!.hash); return 'unknown'; });
  };
  const kinds = ['legacyED25519', 'ed25519', 'rcd1', 'btc', 'btclegacy', 'eth', 'rsaSha256', 'ecdsaSha256', 'typedData'];
  it('counts for the page that gave it, of whatever kind the key is', async () => {
    for (const type of kinds) {
      const key = { type, publicKey: '04'.repeat(65) };
      expect(await judge(setOf(OURS.page, [said(byKey(OURS.page, key))])), type).toBe('accepted');
      expect(await judge(setOf(OURS.page, [said(byKey(OURS.page, { ...key, vote: 'reject' }))])), type).toBe('nobody');
      expect(await judge(setOf(STRANGER.page, [said(byKey(STRANGER.page, key))])), type).toBe('nobody');
    }
    expect(await judge(setOf(OURS.page, [said({ type: 'delegated', delegator: 'acc://stranger.acme/book/1', signature: byKey(OURS.page) })]))).toBe('accepted');
    expect(await judge(setOf(OURS.page, [said({ type: 'set', signer: OURS.page, signatures: [byKey(OURS.page, { type: 'eth' })] })]))).toBe('accepted');
    expect(await judge(setOf(MOVING.account, [said({ type: 'authority', authority: OUR_BOOK, vote: 'accept' })]))).toBe('accepted');
    expect(await judge(setOf(MOVING.account, [said({ type: 'authority', authority: 'acc://stranger.acme/book' })]))).toBe('nobody');
  });
  const odd: [string, (page: string) => object][] = [
    ['of a kind that nobody knows yet', (p) => setOf(p, [said(byKey(p, { type: 'falcon' }))])], ['without a kind', (p) => setOf(p, [said(byKey(p, { type: undefined }))])],
    ['with a vote that nobody knows yet', (p) => setOf(p, [said(byKey(p, { vote: 'maybe' }))])], ['with a vote that is a number', (p) => setOf(p, [said(byKey(p, { vote: 0 }))])],
    ['without the version of its page', (p) => setOf(p, [said(byKey(p, { signerVersion: undefined }))])], ['for a later version than the node shows', (p) => setOf(p, [said(byKey(p, { signerVersion: 4 }))])],
    ['without a key', (p) => setOf(p, [said(byKey(p, { publicKey: undefined }))])], ['without its page', (p) => setOf(p, [said(byKey(p, { signer: undefined }))])],
    ['that the node could not load', (p) => setOf(p, [{ recordType: 'message', status: 'notFound', error: { message: 'load signature' } }])], ['with an error beside it', (p) => setOf(p, [said(byKey(p, { vote: 'reject' }), { error: { message: 'x' } })])],
    ['in another kind of message', (p) => setOf(p, [{ recordType: 'message', message: { type: 'later' } }])], ['of which it is not clear whether it counts', (p) => setOf(p, [said(byKey(p), { historical: 'yes' })])],
    ['of which the list is cut', (p) => setOf(p, [said(byKey(p, { vote: 'reject' }))], 2)], ['of which none is given', (p) => setOf(p, [], 3)], ['of which the list is none', (p) => ({ ...setOf(p, []), signatures: { records: 'x' } })],
    ['of which the list is missing', (p) => ({ ...setOf(p, []), signatures: undefined })],
  ];
  it.each(odd)('%s is not known: on a page of the account it holds up, on that of a stranger it is named', async (what, make) => {
    expect(await judge(make(OURS.page))).toBe('unknown');
    expect(await judge(make(STRANGER.page))).toBe('nobody');
    // For a version that we cannot compare, there is nothing to tell of a stranger's page.
    if (!/later version/.test(what)) expect((await next()).say.join(' ')).toMatch(/not everything could be read.*It holds up nothing/);
    // A yes beside it is a yes.
    expect(await judge(make(OURS.page), setOf(OURS.page, [said(byKey(OURS.page))]))).toBe('accepted');
  });
  it('is missing with every signature there is: then nobody can say who has accepted', async () => {
    const e = await w.payment();
    for (const signatures of [undefined, null, {}, range([]), range([], 40), { ...range([setOf(STRANGER.page, [said(byKey(STRANGER.page))])]), total: undefined }, range([setOf(STRANGER.page, [said(byKey(STRANGER.page))])], 2), range([{ ...setOf(STRANGER.page, []), account: undefined }])]) {
      w.waiting = [{ ...e, signatures }];
      await expect(next(), JSON.stringify(signatures)).rejects.toMatchObject({ code: UNREADABLE });
    }
  });
  it('what is nobody\'s vote is none: a payment of credits, a request, a signature of the network', async () => {
    const notes = [{ recordType: 'message', message: { type: 'creditPayment' } }, { recordType: 'message', message: { type: 'signatureRequest' } }, said({ type: 'receipt' }), said({ type: 'partition' }), said({ type: 'internal' })];
    expect(await judge(setOf(MOVING.account, notes), setOf(OURS.page, notes))).toBe('nobody');
  });
  it('for an older version of the page is said as that, and not as nobody\'s', async () => {
    expect(await judge(setOf(OURS.page, [said(byKey(OURS.page, { signerVersion: 2 }))]))).toBe('nobody');
    expect((await next()).say.join(' ')).toMatch(/no page of the account, as it is now, has accepted it.*said yes to version 2 of that page, which is now at version 3, so that yes does not count any more/);
  });
  it('the word of a delegate counts for the page that takes it', async () => {
    const word = (more: object = {}) => said({ type: 'authority', authority: 'acc://friend.acme/their-book', delegator: [OURS.page], ...more });
    expect(await judge(setOf(OURS.page, [word()]))).toBe('nobody');
    expect((await next()).say.join(' ')).toMatch(/does not take its word any more/);
    w.delegates = ['acc://friend.acme/their-book'];
    expect(await judge(setOf(OURS.page, [word()]))).toBe('accepted');
    expect(await judge(setOf(OURS.page, [word({ vote: 'reject' })]))).toBe('nobody');
    // Before their book has said its word, one key on their page has signed: that is under way for the account too.
    const page = 'acc://friend.acme/their-book/1', one = setOf(page, [said({ type: 'delegated', delegator: OURS.page, signature: byKey(page) })]);
    expect(await judge(one)).toBe('accepted');
    expect(await judge(setOf(page, [said(byKey(page, { type: 'falcon' }))]))).toBe('unknown');
    w.delegates = [];
    expect(await judge(one)).toBe('nobody');
    w.delegates = ['acc://friend.acme/their-book'];
    expect(await judge(setOf(OURS.page, [word({ delegator: 'x' })]))).toBe('unknown');
    expect(await judge(setOf(OURS.page, [word({ delegator: undefined })]))).toBe('unknown');
  });
  it('of a book of another identity is asked for where that book is', async () => {
    w.books = ['acc://friend.acme/their-book'];
    const elsewhere = 'acc://friend.acme/their-book/1', foreign = setOf(STRANGER.page, [said(byKey(STRANGER.page))]);
    expect(await judge(foreign)).toBe('nobody');
    const at = `acc://${w.waiting[0]!.hash}@friend.acme/their-book`, e = w.waiting[0]!;
    const there = async (signatures: unknown) => { w.there = { [at]: { recordType: 'message', id: `acc://${e.hash}@harbor.acme/kernel`, signatures } }; w.waiting = [e]; return next().then((r) => r.ready, (x) => x.code); };
    expect(await there(range([setOf(elsewhere, [said(byKey(elsewhere))])]))).toBe(false);
    expect(await there(range([setOf(elsewhere, [said(byKey(elsewhere, { type: 'falcon' }))])]))).toBe(UNREADABLE);
    expect(await there(undefined)).toBe(UNREADABLE);
    expect(await there(range([setOf(elsewhere, [said(byKey(elsewhere, { vote: 'reject' }))])]))).toBe(true);
  });
});

describe('a list of the node', () => {
  it('that is not found, or leaves out how many there are, is not empty', async () => {
    const of = (r: any) => r.recordType === 'range';
    for (const queryType of ['pending', 'chain']) for (const account of [MOVING.control, MOVING.account]) {
      const only = (f: (r: any) => any) => (r: any, q: any) => (of(r) && q.query.queryType === queryType && q.scope === account ? f(r) : r);
      for (const f of [() => undefined, ({ total: _, ...r }: any) => r, (r: any) => ({ ...r, total: 7 }), (r: any) => ({ ...r, total: null }), (r: any) => ({ ...r, records: {} }), (r: any) => ({ ...r, recordType: 'account' })]) {
        w.alter = only(f);
        await expect(next(), `${queryType} ${account} ${f}`).rejects.toMatchObject({ code: UNREADABLE });
      }
    }
  });
  it('that names no total hides nothing behind its first page', async () => {
    const theirs = w.signed(await w.payment(), STRANGER);
    w.waiting = [...Array.from({ length: 20 }, () => theirs), w.signed(await w.payment())];
    expect((await next()).waits).toMatchObject([{ why: 'payment' }]);
    w.alter = (r, q) => { if (q.query?.queryType === 'pending') delete r.total; return r; };
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE });
  });
  it('that moves while it is read is read again, and is not known when it never rests', async () => {
    const many = await Promise.all(Array.from({ length: 45 }, (_, i) => w.payment(3000 + i))), ours = w.signed(many[20]!);
    const all = many.map((e, i) => (i === 20 ? ours : w.signed(e, STRANGER)));
    let asked = 0, often = 1;
    // After the first page one from it is gone, so that the 21st stands on the first page.
    w.alter = (r, q) => { if (q.query?.queryType === 'pending' && q.scope === MOVING.account && ++asked <= often) w.waiting = asked % 2 ? all.slice(1) : all; return r; };
    w.waiting = all;
    expect((await next()).waits).toMatchObject([{ why: 'payment', txHash: ours.hash }]);
    asked = 0; often = 1000; w.waiting = all;
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE, message: expect.stringMatching(/changed each time/) });
  });
  it('has the transaction that made the account in it, and no entry written by another one', async () => {
    w.written = [await w.payment()];
    expect((await next()).waits).toMatchObject([{ why: 'payment' }]);
    // The node says of the written entry that it is of another account.
    w.alter = (r, q) => { if (q.query?.queryType === 'chain') for (const x of r.records) { const t = x.value.message.transaction; if (t.body.type === 'writeData') t.header = { ...t.header, principal: 'acc://else.acme/kernel' }; } return r; };
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE, message: expect.stringMatching(/is of acc:\/\/else\.acme\/kernel/) });
  });
  it('from a node that stands still is not of now', async () => {
    for (const [age, fine] of [[5, true], [590, true], [620, false], [-620, false], [null, false]] as const) {
      w.age = age;
      if (fine) expect((await next()).ready).toBe(true);
      else {
        // The level is read first, and is not known either; nothing may be made of the lists.
        const r = await next().then((x) => x.ready, (e) => e.code);
        expect(r, String(age)).toBe(UNREADABLE);
      }
    }
    w.age = 5;
    w.alter = (r, q) => (q.scope.endsWith('/ledger') ? { ...r, lastBlockTime: new Date(Date.now() - 900_000).toISOString() } : r);
    expect(await next()).toMatchObject({ ready: false, waits: [{ why: 'update_unknown' }], say: expect.arrayContaining([expect.stringMatching(/more than ten minutes ago/)]) });
  });
});

describe('an entry that is written', () => {
  const plain = async (entry: object) => w.with(await w.payment(), { entry });
  it('of another form than a list of items holds nothing up: an entry for a kernel has one form', async () => {
    w.written = [await plain({ type: 'factom', accountId: 'ab'.repeat(32), data: 'cd', extIds: ['ef'] })];
    expect((await next()).ready).toBe(true);
  });
  it('with no items at all holds nothing up when its hash says so, and is not known when it does not', async () => {
    const none = w.with(await w.payment(), { data: [] });
    w.written = [none];
    expect((await next()).ready).toBe(true);
    w.written = [{ ...none, hash: 'ab'.repeat(32) }];
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE });
    // Nor when its hash cannot be compared.
    w.written = [{ ...none, transaction: { ...none.transaction, header: { ...none.transaction.header, expire: { atTime: '2027-01-01T00:00:00Z' } } } }];
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE });
    // The same with the list left out: Accumulate leaves an empty one out.
    const { data: _, ...entry } = none.transaction.body.entry;
    w.written = [{ ...none, transaction: { ...none.transaction, body: { ...none.transaction.body, entry } } }];
    expect((await next()).ready).toBe(true);
  });
  it('is taken for what its hash names, and not for what a node leaves of it', async () => {
    const e = await w.payment();
    const { data } = e.transaction.body.entry;
    w.written = [{ ...e, transaction: { ...e.transaction, body: { ...e.transaction.body, entry: { type: 'doubleHash', data: data.slice(1) } } } }];
    await expect(next()).rejects.toMatchObject({ code: UNREADABLE, message: expect.stringMatching(/is not what its hash names/) });
    // Everything in it that this library knows is part of the hash.
    for (const more of [{ body: { writeToState: true } }, { header: { memo: 'x' } }, { header: { metadata: 'ab' } }, { header: { authorities: ['acc://else.acme/book'] } }]) {
      const t = w.with(e, { ...more, data: ['aa'] });
      w.written = [t];
      expect((await next()).ready, JSON.stringify(more)).toBe(true);
      w.written = [{ ...t, hash: e.hash }];
      await expect(next(), JSON.stringify(more)).rejects.toMatchObject({ code: UNREADABLE });
    }
  });
});

describe('more entries than are looked at', () => {
  const crowd = async (account: 'control' | 'account', ours = 0) => {
    const e = w.signed(account === 'control' ? await w.change([{ kind: 'remove', addr: V1.address }]) : await w.payment(), STRANGER);
    w.waiting = Array.from({ length: 1001 + ours }, () => e);
  };
  it('hold the change up by name, on each of the two accounts, until somebody says that it may go on', async () => {
    for (const at of ['control', 'account'] as const) {
      await crowd(at);
      const r = await next();
      expect(r).toMatchObject({ ready: false, spec: null, waits: [{ why: 'unseen', account: MOVING[at] }] });
      expect(r.say[0]).toMatch(/1001 entries wait on .*only the first 1000 were looked at.*acceptUnseen/);
      const on = await next({ acceptUnseen: true });
      expect([on.ready, on.notes.filter((n) => /1001 entries wait/.test(n)).length]).toEqual([true, 1]);
    }
    // Payments that may be lost need no look.
    expect((await next({ voidPayments: true })).ready).toBe(true);
  }, 60_000);
  it('leave it unsaid that all is done', async () => {
    w.has = [A2, C2];
    await crowd('control');
    expect(await next()).toMatchObject({ state: 'done', ready: false, waits: [{ why: 'unseen' }] });
  }, 60_000);
});

describe('who signs for the account', () => {
  it('is read whether a stranger has put something there or not, and without the books that only govern', async () => {
    const evil = w.signed(await w.payment(), STRANGER);
    w.governs = ['acc://harbor.acme/above-book']; w.absent = ['acc://harbor.acme/above-book'];
    for (const waiting of [[], [evil]]) { w.waiting = waiting; expect((await next()).ready).toBe(true); }
    expect(w.asked.filter((x) => x.includes('above-book'))).toEqual([]);
    w.absent = [`${OUR_BOOK}/1`];
    for (const waiting of [[], [evil]]) { w.waiting = waiting; await expect(next()).rejects.toMatchObject({ code: UNREADABLE }); }
  });
  it('a book that is switched off is the account\'s too', async () => {
    w.waiting = [w.signed(await w.payment())];
    w.alter = (r) => { for (const x of r.account?.authorities ?? []) x.disabled = true; return r; };
    expect(await next()).toMatchObject({ ready: false, waits: [{ why: 'payment' }] });
  });
});

describe('the level', () => {
  it('without a list is that before the first patch only when the ledger names a version that has none', async () => {
    const without = (executorVersion?: string) => { w.alter = (r, q) => { if (q.scope.endsWith('/ledger')) { delete r.account.activations; if (executorVersion) r.account.executorVersion = executorVersion; } return r; }; };
    without('v2-kourou'); w.has = [OLD];
    expect(await next()).toMatchObject({ ready: true, updateLevel: 0 });
    for (const v of [undefined, 'v3']) { without(v); expect(await next()).toMatchObject({ ready: false, updateLevel: null, waits: [{ why: 'update_unknown' }] }); }
  });

  /**
   * Each set of verifiers that a kernel of ours can have, at the levels 0, 1, 2 and 3. V: the validators sign for it; 4: version 4; a, c: the pair of version 5 that it has; A, C: the next one, for payments and for changes.
   * A: add now, R: remove now, D: done, u: wait for the update, s: only by a proof that gives no results, G: given up, F: four places and no room.
   */
  const SETS = `V:AuAA 4:AGGG V4:AuAA a:uuAA Va:AuAA 4a:AuAA V4a:FFFF c:uusA Vc:AuAA 4c:AusA V4c:FFFF ac:uuAA Vac:FFFF 4ac:FFFF V4ac:FFFF A:uuAA VA:AuAA 4A:AuAA V4A:AuAA aA:uuAA VaA:AuAA 4aA:AuAA V4aA:FFFF cA:uuAA VcA:AuAA
    4cA:AuAA V4cA:FFFF acA:uuAA VacA:FFFF 4acA:FFFF C:uusA VC:AuAA 4C:AusA V4C:AuAA aC:uuAA VaC:AuAA 4aC:AuAA V4aC:FFFF cC:uusA VcC:AuAA 4cC:AusA V4cC:FFFF acC:uuAA VacC:FFFF 4acC:FFFF AC:DDDD VAC:DDDD 4AC:uuRR V4AC:uuRR
    aAC:uuRR VaAC:uuRR 4aAC:uuRR cAC:uuRR VcAC:uuRR 4cAC:uuRR acAC:uuRR`.split(/\s+/).map((x) => x.split(':') as [string, string]);
  const by: Record<string, { address: string }> = { V: V1, 4: OLD, a: A, c: C, A: A2, C: C2 };
  it('says for every set of verifiers what can be done, and gives none up that holds an adapter of version 5', () => {
    expect(new Set(SETS.map(([x]) => x)).size).toBe(6 + 15 + 20 + 15);
    for (const [set, want] of SETS) {
      const got = [0, 1, 2, 3].map((updateLevel) => {
        try {
          const s = nextAdapterStep({ chainId: MOVING.chainId, kernel: MOVING.kernel, current: [...set].map((x) => by[x]!.address), release: RELEASE, partition: 'BVN1', anchor: A2.anchor, updateLevel });
          return s.waitsFor === 'update' ? 'u' : s.waitsFor === 'special_proof' ? 's' : { add: 'A', remove: 'R', done: 'D' }[s.state];
        } catch (e) { return ({ KERNEL_UPDATE_PASSED: 'G', KERNEL_NEXT_PAIR: 'F' } as Record<string, string>)[(e as { code: string }).code]; }
      });
      expect(`${set}:${got.join('')}`).toBe(`${set}:${want}`);
      if (/[acAC]/.test(set)) expect(want).not.toContain('G');
    }
  });
});

describe('any answer of the node that is changed in one place', () => {
  type Change = { at: string; path: (string | number)[]; to: string; make: (r: any) => any };
  const key = (q: any): string => `${q.scope} ${q.query ? `${q.query.queryType} ${q.query.range?.start ?? 'end'}` : ''}`;
  /** Every change of one place in this answer. */
  const changesOf = (at: string, answer: any): Change[] => {
    const out: Change[] = [{ at, path: [], to: 'not found', make: () => undefined }, { at, path: [], to: 'nothing', make: () => ({}) }];
    const walk = (v: any, path: (string | number)[]): void => {
      const put = (to: string, f: (parent: any, k: string | number) => void): void => { out.push({ at, path, to, make: (r) => { const all = structuredClone(r); let p = all; for (const k of path.slice(0, -1)) p = p[k]; f(p, path.at(-1)!); return all; } }); };
      if (path.length) {
        put('missing', (p, k) => { if (Array.isArray(p)) p.splice(Number(k), 1); else delete p[k]; });
        for (const x of [null, 'x', -1, {}, []]) if (JSON.stringify(x) !== JSON.stringify(v)) put(JSON.stringify(x), (p, k) => { p[k] = x; });
        if (path.at(-1) === 'total') put('longer', (p, k) => { p[k] += 1; });
        if (path.at(-1) === 'type') put('a kind that nobody knows yet', (p, k) => { p[k] = 'later'; });
      }
      if (v !== null && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], [...path, Array.isArray(v) ? Number(k) : k]);
    };
    walk(answer, []);
    return out;
  };
  /** Runs `next` once for each change of each answer, and gives those after which it was ready. */
  const readyAfter = async (keep: (c: Change) => boolean = () => true): Promise<{ ready: string[]; tried: number }> => {
    const answers = new Map<string, any>();
    w.alter = (r, q) => { answers.set(key(q), structuredClone(r)); return r; };
    await next().catch(() => {});
    w.alter = undefined;
    const all = [...answers].flatMap(([at, r]) => changesOf(at, r)).filter((c) => keep(c)), ready: string[] = [];
    for (let i = 0; i < all.length; i += 16) {
      await Promise.all(all.slice(i, i + 16).map(async (c) => {
        const fetched: typeof fetch = async (url, init) => {
          const res = await fetch(url, init), q = JSON.parse(String(init?.body)).params, body = await res.json() as any;
          if (body.result && q?.scope && key(q) === c.at) { const r = c.make(body.result); return new Response(JSON.stringify(r === undefined ? { error: { code: -33404, message: 'not found' } } : { result: r })); }
          return new Response(JSON.stringify(body));
        };
        // Whatever it answers, it is an answer of this library and no fault in it.
        const ok = await next({ fetch: fetched }).then((r) => { expect(r.ready).toBe(r.spec !== null); return r.ready; }, (e) => { if (!/^KERNEL_/.test(String(e.code))) throw new Error(`${c.at} ${c.path.join('.')} ${c.to}: ${e}`); return false; });
        if (ok) ready.push(`${c.at} ${c.path.join('.')} = ${c.to}`);
      }));
    }
    return { ready, tried: all.length };
  };
  it('never hides a payment that waits and that the account has accepted', async () => {
    w.waiting = [w.signed(await w.payment())];
    const { ready, tried } = await readyAfter();
    expect(tried).toBeGreaterThan(500);
    expect(ready).toEqual([]);
  }, 180_000);
  it('never hides a payment that is written', async () => {
    w.written = [await w.payment()];
    expect((await readyAfter((c) => c.at.includes('chain'))).ready).toEqual([]);
  }, 180_000);
  it('never makes a level that is not known a level at which something can be done', async () => {
    // Only the list that is left out as a whole, or an update without a patch number, are answers that Accumulate gives too.
    w.has = [V1, OLD]; w.level = 1;
    const { ready } = await readyAfter((c) => c.at.includes('/ledger') && !(c.path.at(-1) === 'kourouPatch' && c.to === 'missing') && !(c.path.length === 3 && c.to === 'missing') && !(c.path.at(-1) === 'activations' && c.to === '[]'));
    expect(ready).toEqual([]);
  }, 180_000);
  it('with the entry of a stranger: nothing in what they wrote or signed holds the change up', async () => {
    w.waiting = [w.signed(await w.payment(), STRANGER)];
    // All that is the stranger's own: the whole transaction, and what their page has signed. What is left is the list itself, the hash, and whose the signatures are.
    const theirs = (c: Change): boolean => { const p = c.path.join('.'); return c.at.includes('pending 0') && (/^records\.0\.message(\.|$)/.test(p) || /^records\.0\.signatures\.records\.0\.signatures/.test(p)); };
    const { ready, tried } = await readyAfter(theirs);
    expect(tried).toBeGreaterThan(80);
    expect(ready).toHaveLength(tried);
  }, 180_000);
});
