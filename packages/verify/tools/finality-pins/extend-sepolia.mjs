#!/usr/bin/env node
// Extends the Sepolia ledger of the embedded finality pins (V2_SPEC_S7 4.3) from its last pinned period to the current one, in the chained form
// the validator's cmd/finalitypins derives: the committee of every new period q is the next_sync_committee of the LightClientUpdate attested in
// period q-1, signed by at least 342 of the 512 members of the committee of q-1, so the chain of trust starts at the same root pin (period
// 1378) and no existing entry or link changes. Unlike `finalitypins derive-sepolia` (which re-derives the whole ledger and rewrites the root
// entry's derived_by and every wsp_epochs from what the endpoints serve today) this only APPENDS, and the result is accepted by extendPins
// against the file it started from, so it is an extension in the sense of 4.3.
//
// UPKEEP (one command, run from packages/verify; free public Sepolia beacon endpoints, no key, nothing is spent):
//
//   npm run pins:extend-sepolia                      = npm run build && node tools/finality-pins/extend-sepolia.mjs
//
// flags: --lc URL (link source, default Lodestar/ChainSafe)  --cross URL,URL,... (cross-check clients)  --min-clients N (default 2)
//        --to-period P (default: the period of the head slot)  --dry-run (derive and check, write nothing)
//        --check (offline: re-verify the committed files against each other and the whole ledger from the root pin; no network)
//
// For every new period q it
//  1. takes the update attested in q-1 from the link source (availability only: every byte is verified below);
//  2. cross-checks the committee of q on every other client that can serve it, each check naming the implementation that served it
//     (/eth/v1/node/version): beacon_api = plain Beacon API recomputation (sync_committees of a state that holds it + the validator
//     registry, aggregate pubkey by G1 summation, SSZ root), lc_update = that client's own update of period q-1 carries the same
//     committee, bootstrap = that client's LightClientBootstrap of a block in period q carries it as current_sync_committee. ANY
//     disagreement refuses the whole run and writes nothing; fewer than --min-clients distinct implementations agreeing by beacon_api refuses it too
//     (finality_ledger_incomplete), listing the periods;
//  3. computes wsp_epochs from the live validator set (Gloas formula, as cmd/finalitypins computeWSP); an extension may not widen it;
//  4. builds F' = F + the new entries, and before anything is written runs the verifier's own primitives: extendPins(F, F', links) (every
//     appended entry derived from its predecessor by its link and accepted by ethl1), verifyLedger(F', links) (the whole ledger from the
//     root pin), and one LIVE finality update verified against F' as a proof built now would be.
// Then it writes finality-pins.json, pins-links/<q>.ssz, pins-embedded.ts, pins-links-embedded.ts, PINS_SHA256 in pins.ts and
// pins-links/DERIVATION.json (every check of every appended period), and prints the new sha256 and the other copies to sync.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bls12_381 } from '@noble/curves/bls12-381';
import { anchorEntry, appendAnchors, derivedByOf, family, host, linksEmbeddedTs, pinsEmbeddedTs, publicationRule, sha256Hex, withPinsSha256, SLOTS_PER_PERIOD } from './lib.mjs';

const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fin = join(pkg, 'src', 'proof-v2', 'finality');
const FILES = {
  pins: join(fin, 'finality-pins.json'),
  linksDir: join(fin, 'pins-links'),
  pinsTs: join(fin, 'pins.ts'),
  pinsEmbedded: join(fin, 'pins-embedded.ts'),
  linksEmbedded: join(fin, 'pins-links-embedded.ts'),
};
const dist = (p) => import(pathToFileURL(join(pkg, 'dist', 'proof-v2', 'finality', p)).href);

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i < 0 ? dflt : args[i + 1];
};
const LC = flag('--lc', 'https://lodestar-sepolia.chainsafe.io').replace(/\/$/, '');
const CROSS = flag('--cross', 'https://ethereum-sepolia-beacon-api.publicnode.com,https://beacon.sepolia.ethpandaops.io,https://lodestar-sepolia.chainsafe.io')
  .split(',').map((s) => s.replace(/\/$/, '')).filter(Boolean);
const MIN_CLIENTS = Number(flag('--min-clients', '2'));
// spec: V2_SPEC_S7 4.3(b) as written, the plain Beacon API recomputation agreed by Lighthouse AND Lodestar. lodestar+one: Lodestar and at least one
// other named implementation (OQ-VR29 default until the owner answers); each period records which rule it met.
const RULE = flag('--publication-rule', 'spec');
if (RULE !== 'spec' && RULE !== 'lodestar+one') throw new Error(`--publication-rule is spec or lodestar+one, not ${RULE}`);
const TO_PERIOD = flag('--to-period', '');
const DRY = args.includes('--dry-run');
const CHECK = args.includes('--check');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** GET with retries on 429/5xx-of-the-proxy; returns { status, body }. Response bodies are never printed beyond a short status line. */
async function get(url, accept = 'application/json', tries = 6) {
  let last = { status: 0, body: new Uint8Array() };
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept }, signal: AbortSignal.timeout(120_000) });
      const body = new Uint8Array(await r.arrayBuffer());
      // a load balancer (dugtrio, beacon.sepolia.ethpandaops.io) names the node that served THIS response (x-dugtrio-endpoint-name). Its
      // x-dugtrio-endpoint-version header is stale (review VR-F50-1: v7.3.1 in the header, v7.4.0 in the body), so the version is never taken
      // from it: it is read from /eth/v1/node/version answered by the same node (versionAt)
      last = { status: r.status, body, endpoint: r.headers.get('x-dugtrio-endpoint-name') ?? '' };
      if (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) {
        await sleep(2500 * (i + 1));
        continue;
      }
      return last;
    } catch (e) {
      last = { status: 0, body: new TextEncoder().encode(String(e?.message ?? e)) };
      await sleep(2000 * (i + 1));
    }
  }
  return last;
}
const json = (r) => JSON.parse(Buffer.from(r.body).toString('utf8'));
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const hex = (b) => Buffer.from(b).toString('hex');

function readLinks() {
  const out = new Map();
  for (const n of readdirSync(FILES.linksDir)) {
    if (!n.endsWith('.ssz')) continue;
    if (!/^[0-9]+\.ssz$/.test(n)) throw new Error(`link file ${n} is not <period>.ssz`);
    out.set(BigInt(n.slice(0, -4)), new Uint8Array(readFileSync(join(FILES.linksDir, n))));
  }
  return out;
}

/** Offline: the committed copies agree with each other and the ledger re-derives from the root pin. Exit 1 on any difference. */
async function check() {
  const { parsePinsOverride, PINS_SHA256, embeddedPinsBytes } = await dist('pins.js');
  const { verifyLedger, embeddedLedgerLinks } = await dist('ledger.js');
  const raw = readFileSync(FILES.pins);
  const links = readLinks();
  const sum = sha256Hex(raw);
  const bad = [];
  if (sum !== PINS_SHA256) bad.push(`PINS_SHA256 ${PINS_SHA256} != sha256(finality-pins.json) ${sum} (rebuild dist after an edit)`);
  if (!Buffer.from(embeddedPinsBytes()).equals(raw)) bad.push('pins-embedded.ts is not the bytes of finality-pins.json');
  const emb = embeddedLedgerLinks();
  if (emb.size !== links.size || [...links].some(([p, b]) => !emb.has(p) || !eq(emb.get(p), b))) bad.push('pins-links-embedded.ts is not the bytes of pins-links/');
  const p = parsePinsOverride(raw);
  if (p.ethSepolia.anchors.length !== links.size) bad.push(`${p.ethSepolia.anchors.length} anchors but ${links.size} link files`);
  verifyLedger(p, links);
  const a = p.ethSepolia.anchors;
  if (bad.length) {
    for (const b of bad) console.error('MISMATCH:', b);
    process.exit(1);
  }
  console.log(`ok: ledger of ${a.length} anchors (periods ${a[0].period}..${a[a.length - 1].period}) re-derived from the root pin; pins sha256 ${sum}`);
}

class Client {
  constructor(base) {
    this.base = base;
    this.host = host(base);
    this.impl = '';
  }
  async init() {
    const r = await get(`${this.base}/eth/v1/node/version`);
    if (r.status !== 200) throw new Error(`${this.host}: node version: http ${r.status}`);
    this.impl = json(r).data.version;
    if (!this.impl) throw new Error(`${this.host}: node version unreadable`);
    this.family = family(this.impl);
  }
}

async function main() {
  if (CHECK) return check();
  const lcssz = await dist('ethsepolia/lcssz.js');
  const ethl1 = await dist('ethl1/index.js');
  const { parsePinsOverride, anchorFor } = await dist('pins.js');
  const { extendPins, verifyLedger, l1Layout } = await dist('ledger.js');

  const src = new Client(LC);
  await src.init();
  const cross = [];
  for (const u of CROSS) {
    const c = new Client(u);
    try {
      await c.init();
      cross.push(c);
    } catch (e) {
      console.log(`cross-check client unavailable: ${u} (${e.message})`);
    }
  }
  console.log(`link source ${src.impl} @ ${src.host}; cross-check clients: ${cross.map((c) => `${c.impl} @ ${c.host}`).join(', ')}`);

  const baseRaw = readFileSync(FILES.pins);
  const base = parsePinsOverride(baseRaw);
  const links = readLinks();
  verifyLedger(base, links); // the base itself must re-derive before anything is appended to it
  const anchors = base.ethSepolia.anchors;
  const last = Number(anchors[anchors.length - 1].period);
  const head = BigInt(json(await get(`${LC}/eth/v1/beacon/headers/head`)).data.header.message.slot);
  const cur = TO_PERIOD ? Number(TO_PERIOD) : Number(head / BigInt(SLOTS_PER_PERIOD));
  console.log(`head slot ${head}; base ledger ends at period ${last}; appending periods ${last + 1}..${cur}`);
  if (cur <= last) {
    console.log('nothing to append');
    return;
  }

  // 1. the links: updates attested in last..cur-1, in chunks
  const ups = [];
  for (let s = last; s < cur; s += 16) {
    const n = Math.min(16, cur - s);
    const r = await get(`${LC}/eth/v1/beacon/light_client/updates?start_period=${s}&count=${n}`, 'application/octet-stream');
    if (r.status !== 200) throw new Error(`updates from ${s}: http ${r.status}`);
    const { objs } = lcssz.splitFramedUpdates(r.body);
    if (objs.length !== n) throw new Error(`asked for ${n} updates from period ${s}, got ${objs.length}`);
    for (const o of objs) ups.push(Uint8Array.from(o));
  }

  const fp = Number(BigInt(json(await get(`${LC}/eth/v1/beacon/states/finalized/finality_checkpoints`)).data.finalized.epoch) / 256n);

  // 2. derive and cross-check every new period
  const entries = [];
  const derivation = [];
  const incomplete = [];
  for (let i = 0; i < ups.length; i++) {
    const q = last + 1 + i;
    const link = ups[i];
    const ll = lcssz.layoutOfUpdate(link);
    const att = lcssz.updateSlots(ll, link).attested;
    if (Number(att / BigInt(SLOTS_PER_PERIOD)) !== q - 1) throw new Error(`period ${q}: the update of period ${q - 1} is attested at slot ${att}`);
    const body = Uint8Array.from(lcssz.nextCommittee(ll, link));
    const root = `0x${hex(ethl1.hashTreeRootSyncCommitteeChecked(body))}`;
    const checks = [];
    for (const c of cross) {
      // behind a load balancer each try may reach another implementation: up to 4 tries until one adds a family not yet agreed
      for (let t = 0; t < 4; t++) {
        const got = await crossCheck(c, q, body, lcssz, fp);
        checks.push(...got);
        const dis = got.find((x) => x.result === 'disagree');
        if (dis) throw new Error(`period ${q}: ${dis.impl} @ ${c.host} serves another committee (${dis.method}): refusing, nothing written`);
        const before = new Set(checks.slice(0, checks.length - got.length).filter((x) => x.result === 'agree').map((x) => family(x.impl)));
        const lb = got.some((x) => x.endpoint !== '');
        if (!lb || got.some((x) => x.result === 'agree' && !before.has(family(x.impl)))) break;
      }
    }
    const { derivedBy, families, apiFamilies } = derivedByOf(src.host, checks);
    const rule = publicationRule(apiFamilies);
    derivation.push({ period: q, committee_root: root, link_sha256: sha256Hex(link), link_attested_slot: Number(att), agreed_families: families, beacon_api_families: apiFamilies, rule_4_3b_met: rule.spec, accepted_under: rule.spec ? '4.3(b)' : rule.lodestarPlusOne ? 'OQ-VR29 default: Lodestar + one other named implementation' : 'none', checks });
    console.log(`period ${q}: committee root ${root} agreed: [${families.join(', ')}] (beacon_api: [${apiFamilies.join(', ')}]; 4.3(b) ${rule.spec ? 'met' : 'NOT met'})`);
    // the plain Beacon API recomputation; lc_update and bootstrap agreement is recorded beside it, never counted for the rule
    if (apiFamilies.length < MIN_CLIENTS || !(RULE === 'spec' ? rule.spec : rule.lodestarPlusOne)) {
      incomplete.push(`finality_ledger_incomplete{missing_period:${q}}: beacon_api agreed by [${apiFamilies.join(', ')}], --publication-rule ${RULE}, --min-clients ${MIN_CLIENTS}`);
    }
    entries.push({ period: q, committeeRoot: root, link, derivedBy });
  }
  if (incomplete.length) throw new Error(`${incomplete.length} of ${entries.length} periods lack the cross-check, nothing written:\n  ${incomplete.join('\n  ')}`);

  // 3. wsp from the live validator set; an extension never widens it
  const wsp = await computeWSP();
  const maxWsp = anchors.reduce((m, a) => (a.wspEpochs > m ? a.wspEpochs : m), 0n);
  if (BigInt(wsp) > maxWsp) throw new Error(`the live weak-subjectivity period ${wsp} exceeds the base ledger's ${maxWsp}: an extension may not widen it (4.3)`);
  console.log(`weak-subjectivity period ${wsp} epochs (base ledger ${maxWsp})`);

  // 4. F' and every check of the verifier before anything is written
  const more = entries.map((e) => anchorEntry({ ...e, wspEpochs: wsp }));
  const out = appendAnchors(baseRaw, more);
  const all = new Map(links);
  for (const e of entries) all.set(BigInt(e.period), e.link);
  extendPins(base, out, all);
  const cand = parsePinsOverride(out);
  verifyLedger(cand, all);
  await endToEnd(cand, all, lcssz, ethl1, anchorFor, l1Layout);
  const sum = sha256Hex(out);
  console.log(`ledger of ${cand.ethSepolia.anchors.length} anchors verified (extendPins from ${sha256Hex(baseRaw)} and verifyLedger from the root pin); new pins sha256 ${sum} (${out.length} bytes)`);
  if (DRY) return;

  mkdirSync(FILES.linksDir, { recursive: true });
  for (const e of entries) writeFileSync(join(FILES.linksDir, `${e.period}.ssz`), e.link);
  const dpath = join(FILES.linksDir, 'DERIVATION.json');
  const prior = existsSync(dpath) ? JSON.parse(readFileSync(dpath, 'utf8')) : { format: 'certen-finality-pins-derivation/1', runs: [] };
  prior.runs.push({ utc: new Date().toISOString(), head_slot: Number(head), link_source: `${src.impl}@${src.host}`, min_clients: MIN_CLIENTS, publication_rule: RULE, base_sha256: sha256Hex(baseRaw), new_sha256: sum, wsp_epochs: wsp, periods: derivation });
  writeFileSync(dpath, `${JSON.stringify(prior, null, 2)}\n`);
  writeFileSync(FILES.pins, out);
  writeFileSync(FILES.pinsEmbedded, pinsEmbeddedTs(readFileSync(FILES.pinsEmbedded, 'utf8'), out.toString('utf8')));
  writeFileSync(FILES.linksEmbedded, linksEmbeddedTs(all));
  writeFileSync(FILES.pinsTs, withPinsSha256(readFileSync(FILES.pinsTs, 'utf8'), sum));
  console.log('written: finality-pins.json, pins-links/*.ssz, pins-links/DERIVATION.json, pins-embedded.ts, pins-links-embedded.ts, PINS_SHA256 in pins.ts');
  console.log('then: npm run build && node tools/finality-pins/extend-sepolia.mjs --check; update the tests that pin the old sha256;');
  console.log('copies to sync (other repositories): certen-validator pkg/finality/pins/finality-pins.json + pkg/finality/pins-links/ + PinsSHA256 in pkg/finality/pins.go;');
  console.log('certen-contracts evm/deployments/finality-pins.json + finality-pins.sha256 + finality-pins-links/.');
}

/**
 * The implementation of the node that answered r: its own /eth/v1/node/version body. Behind a balancer the request is repeated until the
 * same node (endpoint name) answers; '' when it never does (the check is then recorded as unattributed and counts for nothing).
 */
async function versionAt(c, endpoint) {
  for (let i = 0; i < (endpoint === '' ? 1 : 16); i++) {
    const r = await get(`${c.base}/eth/v1/node/version`, 'application/json', 3);
    if (r.status === 200 && r.endpoint === endpoint) return json(r).data?.version ?? '';
  }
  return '';
}

/** The validator registry (index -> pubkey) served by the same node that served the committee indices, cached per node. */
const registries = new Map();
async function registryAt(c, endpoint) {
  const key = `${c.base}|${endpoint}`;
  if (registries.has(key)) return registries.get(key);
  for (let i = 0; i < (endpoint === '' ? 1 : 16); i++) {
    const r = await get(`${c.base}/eth/v1/beacon/states/finalized/validators`, 'application/json', 3);
    if (r.status !== 200 || r.endpoint !== endpoint) continue;
    const m = new Map();
    for (const d of json(r).data) m.set(d.index, d.validator.pubkey);
    registries.set(key, m);
    return m;
  }
  return null;
}

/** A check of client c answered by response r: the implementation and node that answered it, from that node itself. */
async function answered(c, r, fields) {
  const impl = await versionAt(c, r.endpoint);
  return { ...fields, impl: impl || 'unattributed', host: c.host, endpoint: r.endpoint, result: impl ? fields.result : 'unattributed' };
}

/** Every way client c can state the committee of period q; stops at the first that answers (agree or disagree). */
async function crossCheck(c, q, body, lcssz, fp) {
  // beacon_api: sync_committees of a state holding the committee of q, keys from the registry of the SAME node, aggregate by G1 summation
  const inQ = [0, 32, 128, 512, 2048, 4096, 8160].map((d) => q * SLOTS_PER_PERIOD + d);
  const inPrev = [8160, 4096].map((d) => (q - 1) * SLOTS_PER_PERIOD + d);
  const states = (q === fp || q === fp + 1 ? ['finalized'] : []).concat([...inQ, ...inPrev].filter((s) => s <= fp * SLOTS_PER_PERIOD + SLOTS_PER_PERIOD).map(String));
  for (const st of states) {
    const r = await get(`${c.base}/eth/v1/beacon/states/${st}/sync_committees?epoch=${q * 256}`, 'application/json', 3);
    if (r.status !== 200) continue;
    const v = json(r).data?.validators;
    if (!Array.isArray(v) || v.length !== 512) continue;
    const reg = await registryAt(c, r.endpoint);
    if (reg === null || v.some((i) => !reg.has(i))) continue;
    const keys = v.map((i) => Buffer.from(reg.get(i).replace(/^0x/, ''), 'hex'));
    let agg = bls12_381.G1.ProjectivePoint.ZERO;
    for (const k of keys) agg = agg.add(bls12_381.G1.ProjectivePoint.fromHex(k));
    const mine = Buffer.concat([...keys, Buffer.from(agg.toRawBytes(true))]);
    return [await answered(c, r, { method: 'beacon_api', state: st, registry_endpoint: r.endpoint, result: eq(mine, body) ? 'agree' : 'disagree' })];
  }
  if (c.base === LC) return []; // the link source's own update and bootstraps are not a second statement of it (its beacon_api is)
  // lc_update: the client's own update attested in q-1
  const r = await get(`${c.base}/eth/v1/beacon/light_client/updates?start_period=${q - 1}&count=1`, 'application/octet-stream', 3);
  if (r.status === 200 && r.body.length > 12) {
    const { objs } = lcssz.splitFramedUpdates(r.body);
    if (objs.length === 1) {
      const u = objs[0];
      const l = lcssz.layoutOfUpdate(u);
      const att = lcssz.updateSlots(l, u).attested;
      if (Number(att / BigInt(SLOTS_PER_PERIOD)) === q - 1) {
        return [await answered(c, r, { method: 'lc_update', attested_slot: Number(att), result: eq(lcssz.nextCommittee(l, u), body) ? 'agree' : 'disagree' })];
      }
    }
  }
  // bootstrap: a block of period q (the first block of a few epochs), current_sync_committee
  for (const ep of [0, 1, 2, 4, 8, 16, 32, 64, 96, 128, 160, 192, 224, 255]) {
    const slot = (q * 256 + ep) * 32;
    const h = await get(`${c.base}/eth/v1/beacon/headers/${slot}`, 'application/json', 3);
    if (h.status !== 200) continue;
    const hd = json(h).data;
    if (Math.floor(Number(hd.header.message.slot) / SLOTS_PER_PERIOD) !== q) continue;
    const b = await get(`${c.base}/eth/v1/beacon/light_client/bootstrap/${hd.root}`, 'application/octet-stream', 3);
    if (b.status !== 200 || b.body.length < 24_000) continue;
    const l = lcssz.layoutOfBootstrap(b.body);
    return [await answered(c, b, { method: 'bootstrap', block_root: hd.root, slot: Number(hd.header.message.slot), result: eq(lcssz.bootstrapCommittee(l, b.body), body) ? 'agree' : 'disagree' })];
  }
  return [];
}

/** cmd/finalitypins computeWSP: the Gloas weak-subjectivity period from the active validators' effective balance. */
async function computeWSP() {
  const r = await get(`${LC}/eth/v1/beacon/states/finalized/validators?status=active_ongoing`);
  if (r.status !== 200) throw new Error(`active validators: http ${r.status}`);
  let total = 0n;
  for (const d of json(r).data) total += BigInt(d.validator.effective_balance);
  const minChurn = 128_000_000_000n;
  const maxActExit = 256_000_000_000n;
  let churn = total / 32768n;
  if (churn < minChurn) churn = minChurn;
  const actExit = churn > maxActExit ? maxActExit : churn;
  const delta = (2n * actExit) / 3n + actExit / 3n + (churn - actExit);
  return Number(256n + (10n * total) / (200n * delta));
}

/** A LIVE finality update verified against the candidate ledger as a proof built now would be (cmd/finalitypins endToEnd). */
async function endToEnd(cand, links, lcssz, ethl1, anchorFor, l1Layout) {
  const r = await get(`${LC}/eth/v1/beacon/light_client/finality_update`, 'application/octet-stream');
  if (r.status !== 200) throw new Error(`finality_update: http ${r.status}`);
  const fu = r.body;
  const l = lcssz.layoutOfFinalityUpdate(fu);
  const sig = lcssz.finalityUpdateSlots(l, fu).signature;
  const a = anchorFor(cand.ethSepolia, sig / BigInt(SLOTS_PER_PERIOD));
  const lk = links.get(a.period);
  const body = a.blockRoot !== '' ? lcssz.bootstrapCommittee(lcssz.layoutOfBootstrap(lk), lk) : lcssz.nextCommittee(lcssz.layoutOfUpdate(lk), lk);
  const lc = {
    profile: ethl1.ProfileLC,
    anchorKind: 1,
    anchorPeriod: a.period,
    anchorRoot: Uint8Array.from(Buffer.from(a.committeeRoot.slice(2), 'hex')),
    anchorBody: { layout: ethl1.Layout.None, ssz: Uint8Array.from(body) },
    links: [],
    finalUpdate: { layout: l1Layout(l), ssz: fu },
  };
  const n = Number(sig / BigInt(SLOTS_PER_PERIOD) - a.period);
  if (n > 0) {
    const u = await get(`${LC}/eth/v1/beacon/light_client/updates?start_period=${a.period}&count=${n}`, 'application/octet-stream');
    for (const o of lcssz.splitFramedUpdates(u.body).objs) lc.links.push({ layout: l1Layout(lcssz.layoutOfUpdate(o)), ssz: Uint8Array.from(o) });
  }
  const h = ethl1.verifyFinalizedHead(ethl1.ethl1PinsFrom(cand.ethSepolia), lc);
  console.log(`live finality update: slot ${h.slot}, ${h.participants} participants, ${h.periodsCrossed} periods crossed from anchor ${a.period}: ok`);
}

main().catch((e) => {
  console.error('REFUSED:', e?.message ?? e);
  process.exit(1);
});
