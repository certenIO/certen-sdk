// Reads from the target chains, with two independent providers per chain, what the deployment records do not hold:
// runtime code hashes, the instructions in them that could change or replace a record (C07 1.4), the light client's first stored header and constants, the adapter's lowest height.
// usage: node snapshot.mjs <folder with testnet-*.json records> <record.json>...
// Writes code-hashes.json and checkpoints.json into that folder. Addresses come from the records only.
import fs from 'node:fs';
import path from 'node:path';
import { keccak_256 } from '@noble/hashes/sha3';

const PROVIDERS = {
  84532: ['https://base-sepolia.gateway.tenderly.co', 'https://base-sepolia-rpc.publicnode.com'],
  11155111: ['https://sepolia.gateway.tenderly.co', 'https://ethereum-sepolia-rpc.publicnode.com'],
  421614: ['https://arbitrum-sepolia.gateway.tenderly.co', 'https://arbitrum-sepolia-rpc.publicnode.com'],
  2017: ['https://node1.telcoin.network', 'https://rpc.adiri.tel'],
};
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const keccak = (b) => hex(keccak_256(b));
const selector = (s) => keccak(Buffer.from(s)).slice(0, 10);

async function rpc(url, method, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20000),
      });
      const j = await r.json();
      if (j.error) throw new Error(JSON.stringify(j.error));
      return j.result;
    } catch (e) {
      if (i === 5) throw new Error(`${url} ${method}: ${e.message}`);
      await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
    }
  }
}
async function agreed(chain, method, params) {
  const v = [];
  for (const u of PROVIDERS[chain]) v.push(JSON.stringify(await rpc(u, method, params)));
  if (new Set(v).size !== 1) throw new Error(`providers of ${chain} differ for ${method} ${JSON.stringify(params)}`);
  return JSON.parse(v[0]);
}

// The compiler's metadata can stand at the end: a CBOR map, then its length in two bytes. It is never run. Code without one is read to its end.
const OTHERS = { 0xf0: 'CREATE', 0xf2: 'CALLCODE', 0xf4: 'DELEGATECALL', 0xf5: 'CREATE2', 0xff: 'SELFDESTRUCT' };
function risky(code) {
  if (code[0] === 0xef) return ['DELEGATION']; // EIP-7702
  const map = code.length - 2 - (code.at(-2) * 256 + code.at(-1));
  const end = map > 0 && code[map] >> 4 === 0xa && code[map + 1] >> 4 === 6 ? map : code.length;
  const found = new Set();
  for (let i = 0; i < end; i += code[i] >= 0x60 && code[i] <= 0x7f ? code[i] - 0x5e : 1) if (OTHERS[code[i]]) found.add(OTHERS[code[i]]);
  return [...found].sort();
}

const [folder, ...records] = process.argv.slice(2);
const codes = { chains: {} };
const marks = { chains: {} };
for (const f of records) {
  const r = JSON.parse(fs.readFileSync(path.join(folder, f), 'utf8'));
  const a = Object.fromEntries(Object.entries(r.addresses).map(([k, v]) => [k, v.toLowerCase()]));
  for (const chain of Object.keys(r.chains)) {
    codes.chains[chain] ??= {};
    marks.chains[chain] ??= {};
    for (const address of Object.values(a)) {
      const code = await agreed(chain, 'eth_getCode', [address, 'latest']);
      if (code === '0x') throw new Error(`no code at ${address} on ${chain}`);
      const bytes = Buffer.from(code.slice(2), 'hex');
      codes.chains[chain][address] = { codeHash: keccak(bytes), risky: risky(bytes), providers: PROVIDERS[chain].map((u) => new URL(u).host) };
    }
    const call = (to, sig, arg = '') => agreed(chain, 'eth_call', [{ to, data: selector(sig) + arg }, 'latest']);
    const lc = a.AccumulateLightClient;
    const height = BigInt(await call(lc, 'CHECKPOINT_HEIGHT()'));
    const rec = await call(lc, 'acceptedRecord(uint64)', height.toString(16).padStart(64, '0'));
    const w = rec.slice(2).match(/.{64}/g);
    const program = async (n) => { const v = await call(lc, n); return BigInt(v) === 0n ? null : v; };
    marks.chains[chain][lc] = {
      aggProgramA: await program('AGG_PROGRAM_A()'),
      aggProgramB: await program('AGG_PROGRAM_B()'),
      chainIdHash: await call(lc, 'CHAIN_ID_HASH()'),
      headerHash: '0x' + w[0],
      height: height.toString(),
      nextValsHash: '0x' + w[1],
      stepProgramA: await call(lc, 'STEP_PROGRAM_A()'),
      stepProgramB: await call(lc, 'STEP_PROGRAM_B()'),
      timeNanos: BigInt('0x' + w[3]).toString(),
      timeSeconds: BigInt('0x' + w[2]).toString(),
    };
    if (r.checkpoint?.height !== undefined && BigInt(r.checkpoint.height) !== height) throw new Error('checkpoint differs from the record');
    const back = (x) => '0x' + x.slice(26);
    const an = a.CertenAnchorZK;
    const ad = a.KernelAdapter;
    for (const [got, want, what] of [
      [back(await call(an, 'LIGHT_CLIENT()')), lc, 'anchor -> light client'],
      [back(await call(ad, 'ANCHOR()')), an, 'adapter -> anchor'],
      [back(await call(lc, 'VERIFIER_A()')), a.SP1Verifier, 'light client -> SP1'],
      [back(await call(lc, 'VERIFIER_B()')), a.RiscZeroGroth16Verifier, 'light client -> RISC Zero'],
      [back(await call(an, 'VERIFIER_A()')), a.SP1Verifier, 'anchor -> SP1'],
      [back(await call(an, 'VERIFIER_B()')), a.RiscZeroGroth16Verifier, 'anchor -> RISC Zero'],
      [await call(an, 'INTENT_PROGRAM_A()'), r.programIds.intentA, 'intent program A'],
      [await call(an, 'INTENT_PROGRAM_B()'), r.programIds.intentB, 'intent program B'],
      [BigInt(await call(an, 'REQUIRED_FLAGS()')), BigInt(r.requiredFlags), 'required flags'],
      [BigInt(await call(an, 'ALLOWED_EXECUTOR_VERSIONS()')), r.allowedExecutorVersions.reduce((m, v) => m | (1n << BigInt(v)), 0n), 'executors'],
    ]) if (got !== want) throw new Error(`${what} on ${chain}: ${got}, the record says ${want}`);
    marks.chains[chain][ad] = { minHeaderHeight: BigInt(await call(ad, 'MIN_HEADER_HEIGHT()')).toString() };
    console.log(f, chain, 'checkpoint', height.toString());
  }
}
const sort = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v);
for (const [n, v] of [['code-hashes.json', codes], ['checkpoints.json', marks]])
  fs.writeFileSync(path.join(folder, n), JSON.stringify(sort(v), null, 1) + '\n');
