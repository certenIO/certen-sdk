import Ajv2020 from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { GENERATED_OUTPUT_SCHEMAS } from '../src/output-schemas.generated.js';

/** Review M3-1 N-2: the gateway's answer about a Midnight kernel account must pass the tools' own output schemas, also when a member is added later. */
const A = `0x${'a1'.repeat(32)}`;
const midnight = {
  chain: 'midnight-preview', chain_id: 6436001, state: 'deployed', account: 'acc://x.acme/kernel', control: 'acc://x.acme/control', address: A, tx_hash: 'de'.repeat(32),
  attested_by: '3 of CERTEN\'s 4 Midnight attestors, one operator',
  deposit: { network: 'preview', address: A, circuit: 'deposit', shielded_circuit: 'depositShielded', how: 'CERTEN does not deposit for you.' },
};
const ordered = { chain: 'midnight-preview', chain_id: 6436001, state: 'ordered', account: 'acc://x.acme/kernel', control: 'acc://x.acme/control', attested_by: midnight.attested_by };

describe('kernels in certen_identity_get and certen_identity_update', () => {
  for (const tool of ['certen_identity_get', 'certen_identity_update']) {
    it(`${tool}: a Midnight account, ordered or deployed, and a member added later`, () => {
      const item = ((GENERATED_OUTPUT_SCHEMAS[tool] as any).properties.kernels.items);
      expect(item.properties).toHaveProperty('attested_by');
      expect(item.properties).toHaveProperty('deposit');
      const ok = new Ajv2020({ strict: false }).compile(item);
      for (const k of [midnight, ordered, { ...midnight, later: 1 }, { ...midnight, deposit: { ...midnight.deposit, later: 1 } }]) expect(ok(k), JSON.stringify(ok.errors)).toBe(true);
    });
  }
});
