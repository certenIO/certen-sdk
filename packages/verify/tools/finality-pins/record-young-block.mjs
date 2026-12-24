#!/usr/bin/env node
// Records test/fixtures/finality/eth_sepolia_f50/ (VR-F50): a real eth-sepolia/finalized/v1 proof, from public data only, for the Ethereum
// Sepolia execution block that a LIVE beacon finality update finalizes now. The proof is built as the validator's builder builds one: the
// anchor is the latest entry of the given pins' ledger at or below the update's signature period (kind 1: the committee body, which hashes
// to the entry's committee_root), the links are the updates from that period to the signature period, the final update is the live one,
// and the spine is the header of the finalized block itself (the leg). The header's RLP is rebuilt from eth_getBlockByHash and must hash
// to the block hash, so nothing typed or guessed enters the file. Nothing here is a key; nothing is spent.
//
//   npm run build && node tools/finality-pins/record-young-block.mjs [--pins src/proof-v2/finality/finality-pins.json] [--rpc URL] [--lc URL]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256Hex, SLOTS_PER_PERIOD } from './lib.mjs';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dist = (p) => import(pathToFileURL(join(pkg, 'dist', 'proof-v2', 'finality', p)).href);
const args = process.argv.slice(2);
const flag = (n, d) => (args.indexOf(n) < 0 ? d : args[args.indexOf(n) + 1]);
const PINS = flag('--pins', join(pkg, 'src', 'proof-v2', 'finality', 'finality-pins.json'));
const RPC = flag('--rpc', 'https://ethereum-sepolia-rpc.publicnode.com');
const LC = flag('--lc', 'https://lodestar-sepolia.chainsafe.io');
const OUT = join(pkg, 'test', 'fixtures', 'finality', 'eth_sepolia_f50');

const getBin = async (u) => {
  const r = await fetch(u, { headers: { accept: 'application/octet-stream' } });
  if (r.status !== 200) throw new Error(`${new URL(u).pathname}: http ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error || !j.result) throw new Error(`${method}: ${j.error?.message ?? 'no result'}`);
  return j.result;
}

// RLP of byte strings and lists
const cat = (...a) => Uint8Array.from(a.flatMap((x) => [...x]));
const lenBytes = (n) => {
  const out = [];
  while (n > 0) {
    out.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Uint8Array.from(out);
};
const rlpStr = (b) => (b.length === 1 && b[0] < 0x80 ? b : b.length < 56 ? cat([0x80 + b.length], b) : cat([0xb7 + lenBytes(b.length).length], lenBytes(b.length), b));
const rlpList = (items) => {
  const body = cat(...items.map(rlpStr));
  return body.length < 56 ? cat([0xc0 + body.length], body) : cat([0xf7 + lenBytes(body.length).length], lenBytes(body.length), body);
};
const data = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const qty = (h) => {
  let s = BigInt(h).toString(16);
  if (s === '0') return new Uint8Array();
  if (s.length % 2) s = `0${s}`;
  return Uint8Array.from(Buffer.from(s, 'hex'));
};

/** The header RLP from the JSON block, in the field order of the execution layer, every optional field that the block carries. */
function headerRlp(b) {
  const f = [
    data(b.parentHash), data(b.sha3Uncles), data(b.miner), data(b.stateRoot), data(b.transactionsRoot), data(b.receiptsRoot), data(b.logsBloom),
    qty(b.difficulty), qty(b.number), qty(b.gasLimit), qty(b.gasUsed), qty(b.timestamp), data(b.extraData), data(b.mixHash), data(b.nonce),
  ];
  const opt = [['baseFeePerGas', qty], ['withdrawalsRoot', data], ['blobGasUsed', qty], ['excessBlobGas', qty], ['parentBeaconBlockRoot', data], ['requestsHash', data], ['blockAccessListHash', data], ['slotNumber', qty]];
  for (const [k, enc] of opt) {
    if (b[k] === undefined || b[k] === null) break;
    f.push(enc(b[k]));
  }
  const raw = rlpList(f);
  const h = `0x${Buffer.from(keccak_256(raw)).toString('hex')}`;
  if (h !== b.hash) throw new Error(`the rebuilt header of block ${BigInt(b.number)} hashes to ${h}, not ${b.hash}`);
  return raw;
}

async function main() {
  const lcssz = await dist('ethsepolia/lcssz.js');
  const ethl1 = await dist('ethl1/index.js');
  const { parsePinsOverride, anchorFor } = await dist('pins.js');
  const { l1Layout } = await dist('ledger.js');
  const kind = await dist('ethsepolia/kind.js');
  const pins = parsePinsOverride(readFileSync(PINS));
  const e = pins.ethSepolia;

  const fu = await getBin(`${LC}/eth/v1/beacon/light_client/finality_update`);
  const l = lcssz.layoutOfFinalityUpdate(fu);
  const slots = lcssz.finalityUpdateSlots(l, fu);
  const sigPeriod = slots.signature / BigInt(SLOTS_PER_PERIOD);
  const a = anchorFor(e, sigPeriod);
  const linkOf = readFileSync(join(dirname(PINS), 'pins-links', `${a.period}.ssz`));
  const body = a.blockRoot !== '' ? lcssz.bootstrapCommittee(lcssz.layoutOfBootstrap(linkOf), linkOf) : lcssz.nextCommittee(lcssz.layoutOfUpdate(linkOf), linkOf);
  const n = Number(sigPeriod - a.period);
  const links = [];
  if (n > 0) {
    const r = lcssz.splitFramedUpdates(await getBin(`${LC}/eth/v1/beacon/light_client/updates?start_period=${a.period}&count=${n}`));
    for (const o of r.objs) links.push({ layout: l1Layout(lcssz.layoutOfUpdate(o)), ssz: Uint8Array.from(o) });
  }
  const lc = {
    profile: ethl1.ProfileLC,
    anchorKind: 1,
    anchorPeriod: a.period,
    anchorRoot: Uint8Array.from(Buffer.from(a.committeeRoot.slice(2), 'hex')),
    anchorBody: { layout: ethl1.Layout.None, ssz: Uint8Array.from(body) },
    links,
    finalUpdate: { layout: l1Layout(l), ssz: fu },
  };
  const head = ethl1.verifyFinalizedHead(ethl1.ethl1PinsFrom(e), lc);
  const execHash = `0x${Buffer.from(head.execHash).toString('hex')}`;
  const blk = await rpc('eth_getBlockByHash', [execHash, false]);
  const raw = headerRlp(blk);
  const leg = { chain: 11155111n, number: BigInt(blk.number), hash: data(blk.hash) };
  const evidence = kind.buildContainer(leg, { lc, spine: [raw] });

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'evidence.bin'), evidence);
  writeFileSync(join(OUT, 'final_update.ssz'), fu);
  const legJson = { chain: '11155111', number: String(leg.number), hash: blk.hash, header: `0x${Buffer.from(raw).toString('hex')}`, timestamp: String(BigInt(blk.timestamp)), timestamp_utc: new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString() };
  writeFileSync(join(OUT, 'leg.json'), `${JSON.stringify(legJson, null, 2)}\n`);
  const manifest = {
    set: 'eth_sepolia_f50',
    recorded_utc: new Date().toISOString(),
    recorded_by: 'tools/finality-pins/record-young-block.mjs',
    sources: { beacon: new URL(LC).host, rpc: new URL(RPC).host },
    pins_sha256: sha256Hex(readFileSync(PINS)),
    anchor_period: Number(a.period),
    links: links.length,
    final_update: { attested_slot: Number(slots.attested), finalized_slot: Number(slots.finalized), signature_slot: Number(slots.signature), signature_period: Number(sigPeriod), participants: head.participants },
    leg: { number: legJson.number, hash: blk.hash, timestamp_utc: legJson.timestamp_utc },
    files: { 'evidence.bin': sha256Hex(evidence), 'final_update.ssz': sha256Hex(fu), 'leg.json': sha256Hex(readFileSync(join(OUT, 'leg.json'))) },
  };
  writeFileSync(join(OUT, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(OUT, '.gitattributes'), '* -text\n');
  console.log(`recorded block ${legJson.number} (${legJson.timestamp_utc}) finalized by slot ${slots.finalized}, signed in period ${sigPeriod}, anchor ${a.period}, ${links.length} links, ${evidence.length} bytes`);
}

main().catch((err) => {
  console.error('REFUSED:', err?.message ?? err);
  process.exit(1);
});
