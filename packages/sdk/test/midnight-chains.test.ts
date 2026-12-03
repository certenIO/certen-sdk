import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { midnightExecutionCommitment, reconstructSigning, MIDNIGHT_CONTRACT_RECIPIENT_REASON as VERIFY_REASON } from '@certen.io/proof-verify';
import {
  CHAIN_CATALOGUE, chainInfo, chainSlug, nativeSymbolFor, defaultEnabledChains, parseEnabledChains, chainAvailability,
  bech32mDecode, bech32mEncode, midnightAddressHrp, parseMidnightUnshieldedAddress, normalizeMidnightAddress, midnightUnshieldedAddress,
  recipientAddress, legsFromIntent, MIDNIGHT_CONTRACT_RECIPIENT_REASON, checkIntentSigning,
} from '../src/index.js';

/**
 * Midnight in the chain catalogue and its addresses.
 *
 * Pinned here:
 * - the four Midnight networks carry CERTEN's reserved ids (6436000 mainnet, 6436001 preview, 6436002 preprod, 6436099 local), family
 *   `midnight`, Midnight's own network ids, and NIGHT with 6 decimals; none is enabled by default;
 * - a Midnight user address is accepted as its Bech32m wallet form or as 64 hex digits and normalised to 64 lower-case hex; a wallet
 *   address of another network, a bad checksum, a payload that is not 32 bytes, mixed case and Bech32 (not Bech32m) are refused;
 * - the address vectors are real: the recipient and indexer-reported owner of the local network's end-to-end transfer
 *   (midnight logs/account-e2e-20261203-0411.json) and the wallet addresses of two public test seeds (midnight deploy/wallet-keys.test.mjs).
 */

const E2E_RECIPIENT = 'c47e6c72e7dea94a6973d6ca600978f1ea9e26553b3b161e07a851acf8e2eac1';
const E2E_OWNER = 'mn_addr_undeployed1c3lxcuh8m65556tn6m9xqztc784fufj48va3v8s84pg6e78zatqs33akud';
const SEED1 = { undeployed: 'mn_addr_undeployed1h3ssm5ru2t6eqy4g3she78zlxn96e36ms6pq996aduvmateh9p9sk96u7s', preview: 'mn_addr_preview1h3ssm5ru2t6eqy4g3she78zlxn96e36ms6pq996aduvmateh9p9svl7juu' };
const SEED2 = { undeployed: 'mn_addr_undeployed16ph6mj9qsxygcsgtx7pltn6l5d6vc8gvdgsmhxrar90fyp9xfuyscufnc4', preview: 'mn_addr_preview16ph6mj9qsxygcsgtx7pltn6l5d6vc8gvdgsmhxrar90fyp9xfuyszxda6e' };

describe('Midnight in the catalogue', () => {
  it('holds the four networks with the reserved ids, family midnight, NIGHT at 6 decimals, all off by default', () => {
    const midnight = CHAIN_CATALOGUE.filter((c) => c.family === 'midnight').map((c) => ({
      slug: c.slug, chainId: c.chainId, networkId: c.networkId, environment: c.environment, nativeSymbol: c.nativeSymbol,
      nativeDecimals: c.nativeDecimals, support: c.support, enabledByDefault: c.enabledByDefault,
    }));
    expect(midnight).toEqual([
      { slug: 'midnight-preprod', chainId: 6436002, networkId: 'preprod', environment: 'testnet', nativeSymbol: 'NIGHT', nativeDecimals: 6, support: 'opt-in', enabledByDefault: false },
      { slug: 'midnight-preview', chainId: 6436001, networkId: 'preview', environment: 'testnet', nativeSymbol: 'NIGHT', nativeDecimals: 6, support: 'opt-in', enabledByDefault: false },
      { slug: 'midnight-mainnet', chainId: 6436000, networkId: 'mainnet', environment: 'mainnet', nativeSymbol: 'NIGHT', nativeDecimals: 6, support: 'opt-in', enabledByDefault: false },
      { slug: 'midnight-local', chainId: 6436099, networkId: 'undeployed', environment: 'local', nativeSymbol: 'NIGHT', nativeDecimals: 6, support: 'opt-in', enabledByDefault: false },
    ]);
    expect(defaultEnabledChains()).toEqual(['ethereum-sepolia', 'base-sepolia', 'arbitrum-sepolia']);
  });

  it('marks every other entry evm, and has no entry without a family', () => {
    for (const c of CHAIN_CATALOGUE) expect(['evm', 'midnight']).toContain(c.family);
    expect(CHAIN_CATALOGUE.filter((c) => c.family === 'evm').map((c) => c.slug)).toEqual([
      'ethereum-sepolia', 'base-sepolia', 'arbitrum-sepolia', 'telcoin-adiri', 'optimism-sepolia', 'polygon-amoy',
    ]);
    expect(CHAIN_CATALOGUE.filter((c) => c.family === 'evm').every((c) => c.networkId === undefined)).toBe(true);
  });

  it('resolves the numeric ids either way and names NIGHT', () => {
    expect(chainSlug('6436002')).toBe('midnight-preprod');
    expect(chainSlug(6436099)).toBe('midnight-local');
    expect(chainInfo('midnight-mainnet')!.chainId).toBe(6436000);
    expect(nativeSymbolFor(6436001)).toBe('NIGHT');
  });

  it('can be enabled by configuration, and is offered only when the gateway serves it', () => {
    expect(parseEnabledChains('midnight-preprod,6436099')).toEqual(['midnight-preprod', 'midnight-local']);
    expect(chainAvailability('midnight-preprod', ['midnight-preprod'], [{ id: 'midnight-preprod', chainId: 6436002, enabled: false }]))
      .toMatchObject({ state: 'disabled', code: 'chain_not_enabled' });
    expect(chainAvailability('midnight-preprod', ['midnight-preprod'], [{ id: 'midnight-preprod', chainId: 6436002, enabled: true }]).state)
      .toBe('enabled');
  });
});

describe('Bech32m', () => {
  it('decodes the indexer-reported owner of a real transfer to the recipient it was sent to', () => {
    expect(parseMidnightUnshieldedAddress(E2E_OWNER)).toEqual({ address: E2E_RECIPIENT, networkId: 'undeployed' });
  });

  it('reads one seed\'s address on two networks as the same 32 bytes, and re-encodes each exactly', () => {
    for (const v of [SEED1, SEED2]) {
      const a = parseMidnightUnshieldedAddress(v.undeployed);
      const b = parseMidnightUnshieldedAddress(v.preview);
      expect(a.address).toBe(b.address);
      expect(a.address).toMatch(/^[0-9a-f]{64}$/);
      expect(midnightUnshieldedAddress(a.address, 'undeployed')).toBe(v.undeployed);
      expect(midnightUnshieldedAddress(a.address, 'preview')).toBe(v.preview);
    }
  });

  it('round-trips the BIP-350 test vectors that are valid Bech32m', () => {
    for (const s of ['A1LQFN3A', 'a1lqfn3a', 'abcdef1l7aum6echk45nj3s0wdvt2fg8x9yrzpqzd3ryx', '?1v759aa']) {
      const { hrp, data } = bech32mDecode(s);
      expect(bech32mEncode(hrp, data)).toBe(s.toLowerCase());
    }
  });

  it('refuses the BIP-350 invalid vectors and plain Bech32', () => {
    for (const s of [
      '\x201xj0phk', // hrp character out of range
      'qyrz8wqd2c9m', // no separator
      '1qyrz8wqd2c9m', // empty hrp
      'y1b0jsk6g', // invalid data character
      'lt1igcx5c0', // invalid data character
      'in1muywd', // too short checksum
      'M1VUXWEZ', // invalid checksum character
      'mm1crxm3i', // invalid character
      'au1s5cgom', // invalid character
      'M1VUXWEz', // mixed case
      'a12uel5l', // valid Bech32 (BIP-173), not Bech32m
      'abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw', // valid Bech32 (BIP-173), not Bech32m
    ]) expect(() => bech32mDecode(s), s).toThrow();
  });

  it('names the Midnight prefixes', () => {
    expect(midnightAddressHrp('mainnet')).toBe('mn_addr');
    expect(midnightAddressHrp('preprod')).toBe('mn_addr_preprod');
  });
});

describe('Midnight recipients', () => {
  it('normalises a wallet address or 64 hex digits (0x and either case) to 64 lower-case hex', () => {
    expect(normalizeMidnightAddress(E2E_OWNER, 'undeployed')).toEqual({ ok: true, address: E2E_RECIPIENT });
    expect(normalizeMidnightAddress(`0x${E2E_RECIPIENT.toUpperCase()}`, 'preprod')).toEqual({ ok: true, address: E2E_RECIPIENT });
    const mainnet = midnightUnshieldedAddress(E2E_RECIPIENT, 'mainnet');
    expect(mainnet.startsWith('mn_addr1')).toBe(true);
    expect(normalizeMidnightAddress(mainnet, 'mainnet')).toEqual({ ok: true, address: E2E_RECIPIENT });
  });

  it('refuses a wallet address for another network by name', () => {
    const r = normalizeMidnightAddress(SEED1.preview, 'preprod');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.problem).toMatch(/Midnight preview, not on preprod/);
    expect(normalizeMidnightAddress(midnightUnshieldedAddress(E2E_RECIPIENT, 'mainnet'), 'undeployed').ok).toBe(false);
  });

  it('refuses a bad checksum, a payload that is not 32 bytes, another prefix, and a non-string', () => {
    const flipped = E2E_OWNER.slice(0, -1) + (E2E_OWNER.endsWith('d') ? 'q' : 'd');
    expect(normalizeMidnightAddress(flipped, 'undeployed')).toMatchObject({ ok: false, problem: expect.stringMatching(/checksum/) });
    const short = bech32mEncode('mn_addr_undeployed', new Uint8Array(31).fill(7));
    expect(normalizeMidnightAddress(short, 'undeployed')).toMatchObject({ ok: false, problem: expect.stringMatching(/31 bytes/) });
    const shielded = bech32mEncode('mn_shield-addr_undeployed', new Uint8Array(32).fill(7));
    expect(normalizeMidnightAddress(shielded, 'undeployed').ok).toBe(false);
    expect(normalizeMidnightAddress(42, 'undeployed').ok).toBe(false);
    expect(normalizeMidnightAddress('0x1234', 'undeployed').ok).toBe(false);
  });

  it('takes only 64 hex digits for a contract', () => {
    expect(normalizeMidnightAddress(E2E_RECIPIENT, 'undeployed', 'contract')).toEqual({ ok: true, address: E2E_RECIPIENT });
    expect(normalizeMidnightAddress(E2E_OWNER, 'undeployed', 'contract').ok).toBe(false);
  });

  it('checks a recipient by its chain\'s family', () => {
    expect(recipientAddress('midnight-local', E2E_OWNER)).toEqual({ ok: true, address: E2E_RECIPIENT });
    expect(recipientAddress('base-sepolia', '0x52908400098527886E0F7030069857D2E4169EE7')).toEqual({ ok: true, address: '0x52908400098527886E0F7030069857D2E4169EE7' });
    expect(recipientAddress('base-sepolia', E2E_RECIPIENT).ok).toBe(false);
    expect(recipientAddress('midnight-local', '0x52908400098527886E0F7030069857D2E4169EE7').ok).toBe(false);
    expect(recipientAddress('solana-devnet', 'x').ok).toBe(false);
  });

  it('states a Midnight transfer\'s signed leg with the normalised recipient and NIGHT base units', async () => {
    const legs = await legsFromIntent({ legs: [{ chain: 'midnight-local', toAddress: E2E_OWNER, amount: '1.25' }] });
    expect(legs).toEqual([{ chainId: 6436099, target: E2E_RECIPIENT, value: '1250000', callData: '0x' }]);
    await expect(legsFromIntent({ legs: [{ chain: 'midnight-preprod', toAddress: E2E_OWNER, amount: '1' }] })).rejects.toThrow(/not on preprod/);
  });

  it('refuses a Midnight transfer to a contract before signing, with the validators reason, in both intent shapes', async () => {
    expect(MIDNIGHT_CONTRACT_RECIPIENT_REASON).toMatch(/only through its own circuit in the same transaction.*pay a user address$/);
    expect(MIDNIGHT_CONTRACT_RECIPIENT_REASON).toBe(VERIFY_REASON);
    const reason = /pays a contract: a Midnight contract receives unshielded tokens only through its own circuit/;
    await expect(legsFromIntent({ legs: [{ chain: 'midnight-local', toAddress: E2E_RECIPIENT, amount: '1', targetKind: 'contract' }] })).rejects.toThrow(reason);
    await expect(legsFromIntent({ toChain: 'midnight-preview', toAddress: E2E_RECIPIENT, amount: '1', targetKind: 'contract' })).rejects.toThrow(reason);
    // "user" is buildable, stated or not.
    expect(await legsFromIntent({ legs: [{ chain: 'midnight-local', toAddress: E2E_RECIPIENT, amount: '1', targetKind: 'user' }] }))
      .toEqual([{ chainId: 6436099, target: E2E_RECIPIENT, value: '1000000', callData: '0x' }]);
  });
});

describe('signing a Midnight intent', () => {
  // A real CERTEN intent from the Kermit testnet (proof-verify's signing vectors) with a Midnight leg as its cross-chain blob, every hash rebuilt.
  const { vectors } = JSON.parse(readFileSync(new URL('../../verify/test/fixtures/signing-vectors.json', import.meta.url), 'utf8')) as {
    vectors: { label: string; transaction: any; onChainSignature: Record<string, any> }[];
  };
  const base = vectors.find((v) => v.label === 'single-leg-native-transfer')!;
  const metadata = {
    type: 'ed25519', public_key: base.onChainSignature.publicKey, signer: base.onChainSignature.signer,
    signer_version: base.onChainSignature.signerVersion, timestamp_us: base.onChainSignature.timestamp,
  };
  const signingDataFor = (value: string) => {
    const tx = structuredClone(base.transaction);
    const data: string[] = tx.body.entry.data;
    const cross = JSON.parse(Buffer.from(data[1], 'hex').toString('utf8'));
    const c = `0x${Buffer.from(midnightExecutionCommitment(6436099, 'user', Buffer.from(E2E_RECIPIENT, 'hex'), new Uint8Array(32), BigInt(value))).toString('hex')}`;
    cross.legs = [{ legId: 'leg-1', chainId: 6436099, from: '9a'.repeat(32), deadline_timestamp: 1796290000,
      executionPayload: { target: E2E_RECIPIENT, targetKind: 'user', token: '', value, chainId: 6436099, callData: '', dataHash: '', executionCommitment: c } }];
    data[1] = Buffer.from(JSON.stringify(cross), 'utf8').toString('hex');
    const r = reconstructSigning(tx, metadata);
    return { transaction_hash: r.transactionHash, hash_to_sign: r.hashToSign, transaction: tx, signature_metadata: metadata };
  };
  const ctx = (amount: string) => ({ adiUrl: 'acc://rb7-adiri-10061842.acme', intent: { legs: [{ chain: 'midnight-local', toAddress: E2E_OWNER, amount }] } });

  it('passes the pre-sign check when the leg moves exactly what was asked, and states it', async () => {
    const s = await checkIntentSigning(signingDataFor('1250000'), ctx('1.25'));
    expect(s.legs[0]).toMatchObject({ chainId: 6436099, target: E2E_RECIPIENT, valueWei: '1250000', midnight: { targetKind: 'user', account: '9a'.repeat(32) } });
  });

  it('refuses to sign when the leg moves another amount than was asked', async () => {
    await expect(checkIntentSigning(signingDataFor('1250001'), ctx('1.25'))).rejects.toThrow(/legs\[0\]\.value/);
  });
});
