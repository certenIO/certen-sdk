import { describe, it, expect } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CertenClient, KERNEL_MIDNIGHT_ATTESTATION, cancelByRejectVote, checkCosigning, ed25519Signer, inspectSigningData, type ControlVoteOptions } from '../src/index.js';
import { kernelHeaderAuthoritiesProblem } from '../src/kernel/wire.js';
import { honestCosign } from './helpers/honest-gateway.js';
import { ADI, KERNEL } from './helpers/honest-kernel.js';
import { ACCOUNT, CODE, CONTROL, MIDNIGHT, PAYEE, SECOND, VERIFIER, broken, control, cosignData, midnight, now, payment, pending, toNobody, votes, type Pending } from './helpers/kernel-pending.js';

/** A payment or a control change of a kernel account that waits for a second signature: read from its own bytes, said in words, voted on. */
type Vote = keyof typeof votes;
const EVIL = `0x${'dd'.repeat(20)}`;
const vote = (tx: Pending, v: Vote, named: Pending = tx, page = SECOND.page, more: ControlVoteOptions = {}) =>
  checkCosigning(cosignData(tx, v, page), { transactionHash: named.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: page, vote: v, ...more });
const KNOWN = { acceptUnlistedVerifiers: true };
const refusal = (p: Promise<unknown>) => p.then(() => 'passes', (e) => `${e.code} ${e.message}`);
const withHeader = (tx: Pending, header: object): Pending => {
  const transaction = { ...tx.transaction, header: { ...tx.transaction.header, ...header } };
  return { transaction, txid: cosignData({ transaction }, 'approve').transaction_hash };
};

describe('a second signature on a kernel payment', () => {
  it('says the account, the chain, the kernel, the payee, the value and the end of the window, and passes', async () => {
    const tx = await payment();
    const s = await vote(tx, 'approve');
    const text = s.text.join('\n');
    expect(s).toMatchObject({ kind: 'kernel payment', principal: ACCOUNT, legs: [{ from: KERNEL, target: PAYEE, valueWei: '1000', chainId: 84532 }], hashes: { transaction: tx.txid } });
    expect(text).toMatch(/^You are about to sign: a kernel payment\n/);
    expect(text).toContain(`written to        ${ACCOUNT}`);
    expect(text).toContain(`on base-sepolia (chain 84532), all together or not at all, from kernel account ${KERNEL}, not after ${s.expiresAt}`);
    expect(text).toContain(`plain transfer to ${PAYEE}, value 1000 wei`);
    expect(text).not.toContain('  note ');
  });

  it('a no and an abstention pass too, and the text says which it is', async () => {
    const tx = await payment();
    expect((await vote(tx, 'reject')).text[0]).toBe('You are about to sign: a no to a kernel payment');
    expect((await vote(tx, 'abstain')).text[0]).toBe('You are about to sign: an abstention on a kernel payment');
    expect((await vote(tx, 'reject')).text.join('\n')).toContain(`plain transfer to ${PAYEE}, value 1000 wei`);
  });

  it('is read the same for a page of another key book', async () => {
    const page = 'acc://auditor.acme/people/3';
    expect(await vote(await payment(), 'approve', undefined, page)).toMatchObject({ kind: 'kernel payment', signer: { keyPage: page } });
  });

  it('every changed field is refused, whatever the gateway makes of the hashes, and whatever it says beside the transaction', async () => {
    const at = now();
    const base = { now: at, notBefore: at - 60, notAfter: at + 7200 };
    const tx = await payment(base);
    const changed: Record<string, Pending> = {
      payee: await payment({ ...base, to: EVIL }), amount: await payment({ ...base, value: 1001n }), chain: await payment({ ...base, chainId: 421614 }),
      window: await payment({ ...base, notAfter: at + 7201 }), operation: await payment({ ...base, data: '0xdeadbeef' }), account: await payment({ ...base, principalOrControlUrl: `${ADI}/other` }),
      'control change': await control(),
    };
    for (const [what, other] of Object.entries(changed)) {
      expect(other.txid, what).not.toBe(tx.txid);
      for (const v of ['approve', 'reject'] as const) expect(await refusal(vote(other, v, tx)), `${what} ${v}`).toMatch(/^SIGNING_DATA_MISMATCH .*transaction_hash/);
      // The hashes of the payment asked for over another transaction.
      const lie = { ...cosignData(tx, 'approve'), transaction: other.transaction };
      expect(await refusal(checkCosigning(lie, { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve' })), what).toMatch(/^SIGNING_DATA_MISMATCH /);
    }
    const told = { ...cosignData(changed.payee!, 'approve'), kernel: { account: ACCOUNT, items: tx.transaction.body.entry.data } };
    expect((await inspectSigningData(told, { existing: true })).text.join('\n')).toContain(EVIL);
    for (const wrong of [{ vote: 'reject' as const }, { signerPublicKey: '13'.repeat(32) }, { signerKeyPage: 'acc://bank.acme/book/2' }]) {
      expect(await refusal(checkCosigning(cosignData(tx, 'approve'), { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve', ...wrong }))).toMatch(/^SIGNING_DATA_MISMATCH /);
    }
  });

  it('an entry that cannot be read whole gets no yes; a no and an abstention pass and say why it could not be read', async () => {
    for (const tx of [broken(await payment()), broken(await control()), pending(ACCOUNT, (await payment()).transaction.body.entry.data.slice(0, 1))]) {
      expect(await refusal(vote(tx, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH certen: refusing to sign: this writes a kernel entry that cannot be read whole: .*Nothing was signed/);
      expect(await refusal(inspectSigningData(cosignData(tx, 'approve'), { existing: true }))).toMatch(/cannot be read whole/);
      for (const v of ['reject', 'abstain'] as const) expect((await vote(tx, v)).text.join('\n')).toMatch(/to a kernel entry|on a kernel entry/);
      expect((await vote(tx, 'reject')).text.join('\n')).toMatch(/cannot be read whole\n[^]*  could not be read .*(payloadHash|items)/);
    }
  });

  it('under a header of 64 bytes it gets no yes, since no light client can prove it; with the memo it does', async () => {
    const tx = await payment({ principalOrControlUrl: `${ADI}/kernels` });
    expect(await refusal(vote(tx, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH certen: refusing to sign: the header of the transaction has exactly 64 bytes, and no light client can prove.*Nothing was signed/);
    for (const v of ['reject', 'abstain'] as const) expect((await vote(tx, v)).text.join('\n')).toMatch(/plain transfer to [^]*  note .*exactly 64 bytes/);
    expect(await vote(withHeader(tx, { memo: 'CERTEN_KERNEL_V1' }), 'approve')).toMatchObject({ kind: 'kernel payment' });
  });

  it('after its window it gets no yes; in its last hour the text says so', async () => {
    const at = now();
    const over = await payment({ now: at - 9000, notBefore: at - 9000, notAfter: at - 10 });
    expect(await refusal(vote(over, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH certen: refusing to sign: leg 0's window ended .*Nothing was signed/);
    for (const v of ['reject', 'abstain'] as const) expect((await vote(over, v)).text.join('\n')).toMatch(/  note .*window ended/);
    expect((await vote(await payment({ notAfter: at + 1200 }), 'approve')).text.join('\n')).toMatch(/  note .*less than 1 h/);
  });

  it('with anything in the header that a kernel intent does not have it gets no yes, and can still be turned down', async () => {
    for (const [authorities, why] of [[Array.from({ length: 17 }, (_, i) => `acc://b${i}.acme/book`), '1 to 16 further authorities'], [[`acc://evil.acme/${'b'.repeat(1010)}`], 'no acc:// URL']] as const) {
      const tx = withHeader(await payment(), { authorities });
      expect(await refusal(vote(tx, 'approve'))).toMatch(new RegExp(`^SIGNING_DATA_MISMATCH .*${why}`));
      expect((await vote(tx, 'reject')).text.join('\n')).toMatch(new RegExp(`  note .*${why}`));
    }
    const order = withHeader(await payment(), { metadata: Buffer.from('certen-order: sideways').toString('hex') });
    expect(await refusal(vote(order, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH .*no relayer runs it/);
    expect((await vote(order, 'abstain')).text.join('\n')).toMatch(/  note .*no relayer runs it/);
  });
  it('a further approver whose name no signer writes as it stands: no yes, by name, and it can still be turned down', async () => {
    for (const name of [
      'ACC://bank.acme/book', 'acc://Bank.acme/book', 'acc://bank.acme/Book', 'acc://', 'acc:///book', 'acc://bank.acme', 'acc://bank.acme/', 'acc://bank.acme/book/', 'acc://bank.acme//book',
      'acc://user@bank.acme/book', 'acc://bank.acme:80/book', 'acc://bank.acme/bo ok', ' acc://bank.acme/book', 'acc://bank.acme/book\n', 'acc://bank.acme/book?x=1', 'acc://bank.acme/book#1', 'acc://bank.acme/b%6fok',
      `acc://b${String.fromCodePoint(0xe4)}nk.acme/book`, `acc://bank.acme/boo${String.fromCodePoint(0x212a)}`, 'acc://bank.acme/../book', 'acc://bank.acme/./book', 'acc://1.2/book', 'acc://a.0x7f/book', 'bank.acme/book',
    ]) {
      expect(kernelHeaderAuthoritiesProblem([name]), JSON.stringify(name)).toContain(JSON.stringify(name));
      expect(kernelHeaderAuthoritiesProblem(['acc://bank.acme/book', name]), JSON.stringify(name)).not.toBeNull();
    }
    for (const name of ['acc://bank.acme/book', 'acc://sub-1.bank.acme/keys/book_2', 'acc://bank.acme/b..k', `acc://bank.acme/${'b'.repeat(1008)}`]) expect(kernelHeaderAuthoritiesProblem([name]), name).toBeNull();
    const tx = withHeader(await payment(), { authorities: ['acc://user@bank.acme/book'] });
    expect(await refusal(vote(tx, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH .*"acc:\/\/user@bank\.acme\/book" as a further authority/);
    expect((await vote(tx, 'reject')).kind).toBe('kernel payment');
  });
  it('further approvers of this one payment are said by name, and a yes passes (T-332)', async () => {
    const books = ['acc://bank.acme/book', 'acc://auditor.acme/book'];
    const plain = await payment();
    const tx = withHeader(plain, { authorities: books });
    expect(tx.txid).not.toBe(plain.txid);
    for (const v of ['approve', 'reject'] as const) {
      const s = await vote(tx, v);
      expect([s.additionalAuthorities, s.text.filter((l) => /also requires/.test(l))]).toEqual([books, ['  also requires     acc://bank.acme/book, acc://auditor.acme/book']]);
      expect(s.text.join('\n')).not.toMatch(/  note /);
    }
  });
  it('an end that is no date keeps nobody from voting, and a window that has not begun is said', async () => {
    const at = now();
    for (const end of ['9400000000000', '18446744073709551615']) {
      const tx = await payment({ notBefore: BigInt(end) - 60n, notAfter: BigInt(end), now: Number(BigInt(end) - 4096n) } as never);
      for (const v of ['approve', 'reject', 'abstain'] as const) {
        const s = await vote(tx, v);
        expect(s.expiresAt).toBeUndefined();
        expect(s.text.join('\n')).toContain(`not after second ${end} since 1970, which is no date`);
      }
    }
    const later = await payment({ now: at + 432_000, notBefore: at + 432_000, notAfter: at + 440_000 });
    expect((await vote(later, 'approve')).text.join('\n')).toContain(`and not before ${new Date((at + 432_000) * 1000).toISOString()}`);
    expect((await vote(await payment(), 'approve')).text.join('\n')).not.toContain('not before');
  });

  it('a token payment is said in words, and a call that is not known with all of its bytes', async () => {
    const w = (x: string | bigint) => (typeof x === 'bigint' ? x.toString(16) : x.slice(2)).padStart(64, '0');
    const said = async (data: string, to = EVIL, more = {}) => (await vote(await payment({ to, value: 0n, data, ...more }), 'approve')).text.join('\n');
    expect(await said(`0xa9059cbb${w(PAYEE)}${w(1_000_000_000_000n)}`)).toContain(`transfers 1000000000000 base units of token ${EVIL} to ${PAYEE}`);
    expect(await said(`0x23b872dd${w(KERNEL)}${w(PAYEE)}${w(7n)}`)).toContain(`transfers 7 base units (or, of an NFT, number 7) of token ${EVIL} from ${KERNEL} to ${PAYEE}`);
    expect(await said(`0x095ea7b3${w(PAYEE)}${w((1n << 256n) - 1n)}`)).toContain(`lets ${PAYEE} spend any amount of token ${EVIL}`);
    // Not the call it looks like: a dirty address word, a byte too many, another function.
    for (const odd of [`0xa9059cbb${'01'.padEnd(24, '0')}${PAYEE.slice(2)}${w(5n)}`, `0xa9059cbb${w(PAYEE)}${w(5n)}00`, `0xdeadbeef${w(PAYEE)}`]) {
      expect(await said(odd)).toContain(`what this call does is not known here; all of its bytes: ${odd}`);
    }
  });

  it('a payment to the zero address gets no yes; it is still said in words, and can be turned down', async () => {
    const tx = pending(ACCOUNT, toNobody((await payment()).transaction.body.entry.data));
    expect(await refusal(vote(tx, 'approve'))).toMatch(/^SIGNING_DATA_MISMATCH certen: refusing to sign: .*zero address.*Nothing was signed/);
    for (const v of ['reject', 'abstain'] as const) expect((await vote(tx, v)).text.join('\n')).toMatch(/plain transfer to 0x0{40}, value 1000 wei[^]*  note .*zero address/);
  });

  it('what the first signer would not have asked for is said', async () => {
    const tx = await payment({ legs: [{ chainId: 84532, kernel: KERNEL, calls: [{ target: PAYEE, value: 5n, data: '0x', minGas: 0n, checkReturn: false }] }] } as never);
    expect((await vote(tx, 'approve')).text.join('\n')).toMatch(/  note .*minGas 0 and checkReturn false/);
  });
});

describe('a second signature on other entries of a kernel account', () => {
  it('a control change names every change in words', async () => {
    const s = await vote(await control(), 'approve', undefined, undefined, KNOWN);
    expect(s).toMatchObject({ kind: 'kernel control change', principal: CONTROL, legs: [], operations: [{ type: 'kernelControl', chainId: 84532, kernel: KERNEL }] });
    expect(s.text[0]).toBe('You are about to sign: a change of who controls a kernel account');
    const text = s.text.join('\n');
    expect(text).toContain(`on base-sepolia (chain 84532), who can move what kernel account ${KERNEL} holds is changed, not after ${s.expiresAt}`);
    expect(text).toContain(`    add verifier ${VERIFIER} (code ${CODE})\n    remove verifier ${PAYEE}\n`);
    expect(s.text[1]).toBe(`  WARNING: ${VERIFIER} will be able to move everything this account holds, and was NOT checked against a published list. If you do not know it, vote no.`);
    expect((await vote(await control(), 'reject')).text.join('\n')).toContain(`add verifier ${VERIFIER}`);
  });

  it('a control change says what it voids: the payments as the gateway lists them, and never an empty list for one that it could not read', async () => {
    const tx = await control(), open = '0a'.repeat(32);
    const said = async (control_voids: unknown, v: Vote = 'approve', of: Pending = tx) => (await checkCosigning({ ...cosignData(of, v, SECOND.page), ...(control_voids ? { control_voids } : {}) },
      { transactionHash: of.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: v, ...KNOWN })).text.join('\n');
    const voids = { as_of: 'x', chain_id: 84532, kernel: KERNEL, payments: [{ tx_hash: open }], message: 'm' };
    for (const v of ['approve', 'reject'] as const) expect(await said(voids, v)).toContain(`CERTEN knows of 1 that has not run, and there can be more:\n    ${open}\n`);
    expect(await said({ ...voids, payments: [] })).toContain('CERTEN knows of no payment of this account');
    for (const none of [undefined, { listed: false, message: 'm' }]) {
      expect(await said(none)).toMatch(/every payment of 0x[0-9a-f]{40} that was signed before and has not run is void, and so is every digest[^]*did not say which payments/i);
    }
    expect(await said(voids, 'approve', await payment())).not.toMatch(/void|knows of/);
  });

  it('a yes to a control change needs the published list or the word of the signer; a no needs neither', async () => {
    const tx = await control(), listed = (address: string, codeHash = CODE) => ({ release: { kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address, codeHash, name: 'V1' }], somebodySigns: [address] } } } });
    const yes = (more?: ControlVoteOptions) => vote(tx, 'approve', undefined, undefined, more);
    expect(await refusal(yes())).toMatch(/^SIGNING_DATA_MISMATCH .*no release list supplied.*Nothing was signed/);
    expect(await refusal(inspectSigningData(cosignData(tx, 'approve'), { existing: true }))).toMatch(/no release list supplied/);
    for (const wrong of [listed(PAYEE), listed(VERIFIER, `0x${'00'.repeat(32)}`)]) expect(await refusal(yes(wrong))).toMatch(/is not on the release list for chain 84532/);
    expect((await yes(listed(VERIFIER))).text.join('\n')).not.toContain('WARNING');
    expect((await yes({ ...listed(PAYEE), ...KNOWN })).text[1]).toMatch(/^  WARNING: 0x5a/);
    expect((await yes(KNOWN)).text[1]).toMatch(/^  WARNING: 0x5a/);
    for (const v of ['reject', 'abstain'] as const) expect((await vote(tx, v)).text[1]).toMatch(/^  WARNING: 0x5a/);
    expect((await vote(await control([]), 'approve', undefined, undefined, KNOWN)).text[1]).toMatch(/^  WARNING: this changes who controls the account/);
  });

  it('an unknown helper is treated as an unknown verifier, and a list nobody can read keeps nobody from a no', async () => {
    const HELPER = `0x${'ee'.repeat(20)}`, tx = await control([{ kind: 'set_helper', addr: HELPER, codeHash: CODE }]);
    const list = (helpers?: object[]) => ({ release: { kernelCreationHash: CODE, chains: { 84532: { verifiers: [{ address: HELPER, codeHash: CODE, name: 'V1' }], somebodySigns: [HELPER], ...(helpers ? { helpers } : {}) } } } }) as ControlVoteOptions;
    expect(await refusal(vote(tx, 'approve', undefined, undefined, list()))).toMatch(/^SIGNING_DATA_MISMATCH .*helper 0xeeee.* is not on the release list/);
    expect((await vote(tx, 'approve', undefined, undefined, { ...list(), ...KNOWN })).text[1]).toMatch(/^  WARNING: 0xeeee/);
    expect((await vote(tx, 'approve', undefined, undefined, list([{ address: HELPER, codeHash: CODE, name: 'H1' }]))).text.join('\n')).not.toContain('WARNING');
    expect(await vote(await control([{ kind: 'set_helper', addr: `0x${'00'.repeat(20)}` }]), 'approve', undefined, undefined, list())).toMatchObject({ kind: 'kernel control change' });
    const odd = { release: { chains: { 84532: { verifiers: 7 } } } } as never;
    expect(await refusal(vote(tx, 'approve', undefined, undefined, odd))).toMatch(/^SIGNING_DATA_MISMATCH .*Nothing was signed/);
    expect((await vote(await control(), 'reject', undefined, undefined, odd)).text[0]).toMatch(/a no to/);
  });

  it('payments and a change of attestors on Midnight are read too', async () => {
    for (const kind of ['unshielded', 'shielded'] as const) {
      const { tx, given } = midnight(kind);
      const s = await vote(tx, 'approve');
      const to = kind === 'shielded' ? given.payment.coinKey : given.payment.recipient;
      expect(s).toMatchObject({ kind: 'kernel payment', legs: [{ from: MIDNIGHT, target: to.slice(2), valueWei: String(given.payment.amount) }] });
      const text = s.text.join('\n');
      expect(text).toContain(`${kind} payment of ${given.payment.amount} base units`);
      expect(text).toContain(` to ${to}`);
      expect(text).toContain(KERNEL_MIDNIGHT_ATTESTATION);
    }
    const { tx, given } = midnight('control');
    expect(await refusal(vote(tx, 'approve'))).toMatch(/no release list supplied/);
    const s = await vote(tx, 'approve', undefined, undefined, KNOWN);
    expect(s.text[1]).toContain(`  WARNING: ${given.control.ops.filter((o: any) => o.op === 1).map((o: any) => o.id).join(' and ')} will be able`);
    expect(s.kind).toBe('kernel control change');
    expect(s.text.join('\n')).toContain(`who can move what kernel account ${MIDNIGHT} holds is changed`);
    for (const o of given.control.ops) expect(s.text.join('\n')).toContain(`${o.op === 1 ? 'add' : 'remove'} attestor record ${o.id}`);
    expect(await refusal(vote(broken(tx), 'approve'))).toMatch(/cannot be read whole/);
    expect((await vote(broken(tx), 'reject')).text[0]).toBe('You are about to sign: a no to a kernel entry that cannot be read whole');
  });

  it('the first entry that the set-up writes is named', async () => {
    const first = pending(ACCOUNT, [Buffer.from('CERTEN kernel account warm-up').toString('hex')]);
    expect((await vote(first, 'approve')).text.join('\n')).toMatch(/the first entry of a kernel account[^]*pays nothing and changes nothing/);
  });

  it('any other entry keeps the rules of an intent', async () => {
    for (const v of ['approve', 'reject'] as const) expect(await refusal(vote(pending(ACCOUNT, ['ab'.repeat(20)]), v))).toMatch(/^SIGNING_DATA_MISMATCH .*transaction\.header\.memo/);
  });
});

describe('the ways to vote', () => {
  async function gateway(tx: Pending, publicKey: string) {
    const signed: string[] = [];
    const server = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      const b = JSON.parse(raw);
      if (req.url!.endsWith('/signature')) signed.push(b.signature);
      const out = req.url === '/v1/sign' ? honestCosign(tx, { publicKey, signer: SECOND.page, vote: votes[b.vote as Vote] }) : { status: 200, body: { status: 'submitted' } };
      res.writeHead(out.status, { 'content-type': 'application/json' }).end(JSON.stringify(out.body));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { signed, client: new CertenClient({ apiKey: 'ck_live_test', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, maxRetries: 0 }), close: () => server.close() };
  }

  it('two different hashes under the two names of one value are never signed', async () => {
    const tx = await payment(), other = await control();
    const lie = { ...cosignData(tx, 'approve'), hash_to_sign: cosignData(tx, 'approve').data_for_signature, data_for_signature: cosignData(other, 'approve').data_for_signature };
    expect(lie.hash_to_sign).toMatch(/^[0-9a-f]{64}$/);
    expect(await refusal(checkCosigning(lie, { transactionHash: tx.txid, signerPublicKey: SECOND.publicKey, signerKeyPage: SECOND.page, vote: 'approve' }))).toMatch(/^SIGNING_DATA_MISMATCH .*data_for_signature/);
    expect(await vote(tx, 'approve')).toMatchObject({ hashes: { toSign: lie.hash_to_sign } });
  });

  it('execute.cosign signs a yes and a no, and nothing for another payment', async () => {
    const tx = await payment();
    const g = await gateway(tx, SECOND.publicKey);
    try {
      const P = { accumTxHash: tx.txid, identity: 'acc://bank.acme', signerUrl: SECOND.page, publicKey: SECOND.publicKey, sign: (h: string) => `sig:${h}` };
      const read: string[] = [];
      for (const v of ['approve', 'reject'] as const) await g.client.execute.cosign({ ...P, vote: v, beforeSign: (s) => { read.push(s.text[0]!); } });
      expect(read).toEqual(['You are about to sign: a kernel payment', 'You are about to sign: a no to a kernel payment']);
      expect(g.signed).toHaveLength(2);
      expect(await refusal(g.client.execute.cosign({ ...P, accumTxHash: (await payment({ to: EVIL })).txid }))).toMatch(/^SIGNING_DATA_MISMATCH/);
      expect(g.signed).toHaveLength(2);
    } finally { g.close(); }
  });

  it('cancelByRejectVote turns a payment down, and one that nobody can read', async () => {
    const signer = ed25519Signer('07'.repeat(32));
    for (const tx of [await payment(), broken(await payment())]) {
      const g = await gateway(tx, signer.publicKey);
      try {
        const r = await cancelByRejectVote(g.client, { identity: 'acc://bank.acme', subject: ADI, txHash: tx.txid, signerUrl: SECOND.page, signer, seat: 'seat:officer', reason: 'not a payment we know' });
        expect(r).toMatchObject({ vote: 'reject', status: 'submitted' });
        expect(g.signed).toHaveLength(1);
      } finally { g.close(); }
    }
  });
});
