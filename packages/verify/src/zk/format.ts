/** The shapes of a core, a segment file and the additions (ZKEV1 3 and 9; spec/zkev1.schema.json). */
import { bytes, kinds, list, num, obj, either, oneOf, orNull, plain, small, yesNo, type Of } from './json.js';

const H32 = bytes(32);
const ADDRESS = bytes(20);
const HEX = bytes();
const INCLUSION = obj({ header: HEX, index: small(0, 2 ** 31), logIndex: small(0, 2 ** 31), nodes: list(HEX) });
const RECEIPT = obj({ anchor: H32, entries: list(obj({ hash: H32, right: yesNo })) });
const EPOCHS = list(obj({ blockHash: H32, blockNumber: num(64), changes: list(either({ add: ADDRESS, codeHash: H32 }, { remove: ADDRESS })), salt: H32, txHash: H32 }));
const STEP = kinds({
  direct: { from: num(64), to: num(64), programA: H32, programB: H32, proofA: orNull(HEX), proofB: orNull(HEX), publicValues: HEX },
  wrapped: { from: num(64), to: num(64), headerHash: H32, nextValidatorsHash: H32, seconds: num(64), nanos: small(0, 999_999_999) },
});
const PATH = obj({ rest: list(STEP), segments: list(H32), to: num(64) });
export const STEPS = obj({ backfills: list(PATH), updates: PATH });
export const HOP_STEPS = list(STEP);
export const SEGMENT = obj({ chainId: num(256), format: oneOf('zkev-seg/1'), lightClient: ADDRESS, steps: list(STEP) });
const AUTHORIZATION = {
  status: oneOf('proven_on_chain', 'not_proven_on_chain', 'verifier_not_in_release'),
  adapter: orNull(ADDRESS), anchor: orNull(ADDRESS), lightClient: orNull(ADDRESS), event: orNull(INCLUSION), steps: orNull(STEPS), accumulateReceipt: orNull(RECEIPT),
};
export const CORE = obj({
  format: oneOf('zkev/1'),
  release: obj({ id: plain, sha256: H32 }),
  leg: obj({ chainId: num(256), kernel: ADDRESS, kind: small(1, 2), legIndex: small(0, 15), time: num(64), txHash: H32 }),
  intent: obj({ transaction: HEX }),
  kernel: obj({ creationHash: H32, salt: H32, principalUrl: plain, controlUrl: plain, launchVerifiers: list(ADDRESS), launchCodeHashes: list(H32) }),
  /** `batch` only for a payment that was proven together with others (6.1b) */
  authorization: either(AUTHORIZATION, { ...AUTHORIZATION, batch: INCLUSION }),
  outcome: obj({
    status: oneOf('executed', 'not_executed'), reason: orNull(oneOf('epoch_moved', 'after_tx_unused', 'window_passed')),
    block: HEX, parent: orNull(HEX), event: orNull(INCLUSION), created: orNull(INCLUSION), epochs: EPOCHS, afterRun: orNull(INCLUSION),
  }),
});
const ADD = oneOf('zkev-add/1');
/** 9.6. The numbers are bound there, so a wrong one has its own name. */
const N = small(0, 2 ** 31);
const NODE = either({ hash: H32, height: N }, { data: HEX }, { body: HEX, header: HEX, signature: orNull(HEX) });
const ACCOUNT = obj({ chains: list(obj({ name: plain, nodes: list(NODE) })), e1: H32, e3: H32, path: list(obj({ hash: H32, right: yesNo })), root: N, state: HEX });
/** `control` and `hop` name no core: one file serves every core that asks for it. */
export const ADDITION = kinds({
  authority: {
    accounts: list(ACCOUNT), core: H32, format: ADD, header: obj({ appHash: H32, aunts: list(H32), height: num(64), steps: list(STEP) }),
    roots: list(obj({ account: N, chain: plain, hash: H32 })),
  },
  control: { event: INCLUSION, format: ADD },
  finality: { block: H32, core: H32, evidence: HEX, format: ADD, level: small(0, 9) },
  hop: { format: ADD, from: num(64), steps: list(STEP), to: num(64) },
  records: { block: HEX, core: H32, format: ADD, nodes: list(HEX) },
  slots: { accounts: list(obj({ address: ADDRESS, slots: list(H32) })), core: H32, format: ADD, nodes: list(HEX) },
  state: {
    block: HEX, core: H32, epochEnds: orNull(obj({ after: list(HEX), before: list(HEX) })), format: ADD, nodes: list(HEX),
    later: obj({ afterRun: orNull(INCLUSION), epochs: EPOCHS, legRun: orNull(INCLUSION), proofs: list(obj({ adapter: ADDRESS, event: INCLUSION })) }),
  },
});
export const ADDITION_KINDS = ['authority', 'control', 'finality', 'hop', 'records', 'slots', 'state'] as const;
export type Core = Of<typeof CORE>;
export type Addition = Of<typeof ADDITION>;
export type Inclusion = Of<typeof INCLUSION>;
export type Step = Of<typeof STEP>;
export type Path = Of<typeof PATH>;
export type Steps = Of<typeof STEPS>;
export type AccumulateReceipt = Of<typeof RECEIPT>;
export type AdditionOf<K extends Addition['kind']> = Extract<Addition, { kind: K }>;
export type AuthorityAccount = Of<typeof ACCOUNT>;
export type AuthorityNode = Of<typeof NODE>;
export const isHex = (v: unknown): v is string => typeof v === 'string' && /^0x(?:[0-9a-f]{2})*$/.test(v);
