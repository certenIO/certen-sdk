# Finality pins: extending the Sepolia ledger (upkeep)

The built-in pins (`src/proof-v2/finality/finality-pins.json`, hash `PINS_SHA256` in `pins.ts`) hold the Sepolia sync-committee ledger of
V2_SPEC_S7 4.3: one entry per 27.3-hour period, starting at the root pin (period 1378, block root `0x5f71...b20d`). A proof may carry at most
`max_links` (64) light-client links from its anchor, so a ledger that ends at period P lets the verifier judge Sepolia finality, and the L1
finality under Base Sepolia and Arbitrum Sepolia, up to period P + 64; after that a proof is answered `finality_not_judged`
(`finality_pin_unknown` or `finality_evidence_too_large`). The root-only ledger ended at 2026-12-18T09:31:12Z (period 1443).

## The one command

From `packages/verify`, with network access to the free public Sepolia beacon endpoints (no key, nothing is spent):

```
npm run pins:extend-sepolia
```

It appends one entry per period from the last pinned period to the period of the current head. Each new committee is the
`next_sync_committee` of the light-client update of the period before, signed by at least 342 of the 512 members of the committee before it
(the chained form of every existing entry); nothing already in the file changes. Before writing, it runs the verifier's own `extendPins`
against the file it started from, `verifyLedger` from the root pin, and one live finality update against the new ledger, and it refuses the
whole run (writing nothing) if any client serves another committee or a period has fewer than `--min-clients` (default 2) distinct
client implementations agreeing by the plain Beacon API recomputation (the publication rule 4.3(b)). It writes `finality-pins.json`, `pins-links/<period>.ssz`, `pins-links/DERIVATION.json` (every check of
every period, with the implementation that answered it), `pins-embedded.ts`, `pins-links-embedded.ts` and `PINS_SHA256`.

Then:

```
npm run pins:check                                   # offline: every copy agrees and the ledger re-derives from the root pin
npx vitest run test/finality/ethsepolia/f50_ledger.test.ts test/finality/ethsepolia/f50_pins_tool.test.ts
```

and update the tests that name the previous hash (they say which: `git grep <old sha256>`), then sync the other copies, which are not in
this repository: certen-validator `pkg/finality/pins/finality-pins.json`, `pkg/finality/pins-links/`, `PinsSHA256` in
`pkg/finality/pins.go`; certen-contracts `evm/deployments/finality-pins.json`, `finality-pins.sha256`, `finality-pins-links/`.

Flags: `--lc URL` (link source; default Lodestar at lodestar-sepolia.chainsafe.io), `--cross URL,...` (cross-check clients; default Lighthouse
at publicnode, the ethpandaops load balancer, Lodestar), `--min-clients N`, `--to-period P`, `--dry-run`, `--check`.

## Cross-checks, as recorded in `derived_by`

| entry | meaning |
|---|---|
| `lc_link:<host>` | the link file came from this endpoint (availability only: its signatures are verified) |
| `beacon_api:<implementation>` | the plain Beacon API recomputation (sync_committees of a state holding the committee + the validator registry, aggregate by G1 summation) agrees |
| `lc_update:<implementation>@<host>` | that client's own update of the period before carries the same committee |
| `bootstrap:<implementation>@<host>` | that client's LightClientBootstrap of a block in the period carries it as current committee |

The implementation is the one that answered that request (a load balancer names its backend per response, `x-dugtrio-endpoint-version`).

## Recording a young-block proof

`node tools/finality-pins/record-young-block.mjs` (after `npm run build`) records `test/fixtures/finality/eth_sepolia_f50/`: a real
eth-sepolia/finalized/v1 proof of the block a live finality update finalizes now, anchored on the newest ledger entry.
