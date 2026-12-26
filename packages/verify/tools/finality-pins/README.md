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
whole run (writing nothing) if any client serves another committee, or if a period's plain Beacon API recomputation does not meet the
publication rule. `--publication-rule spec` (the tool's default) is V2_SPEC_S7 4.3(b) as written: Lighthouse and Lodestar. No free public
Sepolia Lighthouse node serves historical states (publicnode answers sync_committees for the finalized state only), so `spec` can be met
only for the newest period. `--publication-rule lodestar+one` is the OQ-VR29 default in force (Lodestar and at least one other named
implementation). `npm run pins:extend-sepolia` passes it until the owner answers OQ-VR29. Each period records in DERIVATION.json the rule it
met (`rule_4_3b_met`, `accepted_under`) and its `beacon_api_families`. `--min-clients` (default 2) is a floor on those families under either rule. It writes `finality-pins.json`, `pins-links/<period>.ssz`, `pins-links/DERIVATION.json` (every check of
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
at publicnode, the ethpandaops load balancer, Lodestar), `--publication-rule spec|lodestar+one`, `--min-clients N`, `--to-period P`, `--dry-run`, `--check`.

## Base Sepolia: a rotated dispute game

Base registers a new implementation of game type 621 with each prover release: the three program hashes stand in the code, so the code hash is another one.
Until it is pinned, no proof of level 3 for Base verifies. The outcome worker calls a person when the live contract is not pinned (`finality_not_pinned`).

```
node tools/finality-pins/extend-base-game.mjs --published <raw URL of config/sepolia/addresses.json of the rotation in base/contract-deployments> --source <its PR>
```

It adds a row only when two nodes agree, the code is that of a pinned build in every byte but the three hashes, and Base's published constructor arguments
are these. It writes `finality-pins.json`, `pins-embedded.ts`, `PINS_SHA256` and `base-games.json`. When it says `another build`, the source must be built
and read first (R11-base-030.md of the proof-v2 programme). Then sync the copies as above, and also `pkg/outcome/finality/finality-pins.json` and `pinsHash`
of certen-proofs-service; `scripts/finality-pins-sync.mjs --validator --sdk --proofs` of certen-contracts compares all four.

## Cross-checks, as recorded in `derived_by`

| entry | meaning |
|---|---|
| `lc_link:<host>` | the link file came from this endpoint (availability only: its signatures are verified) |
| `beacon_api:<implementation>@<host>[/<node>]` | the plain Beacon API recomputation (sync_committees of a state holding the committee + the validator registry of the same node, aggregate by G1 summation) agrees |
| `lc_update:<implementation>@<host>[/<node>]` | that client's own update of the period before carries the same committee |
| `bootstrap:<implementation>@<host>[/<node>]` | that client's LightClientBootstrap of a block in the period carries it as current committee |

The implementation is the body of `/eth/v1/node/version` from the node that answered. Behind a load balancer, `<node>` is that node's name
(`x-dugtrio-endpoint-name`). The version request is repeated until the same node answers, and the validator registry of a beacon_api check is
fetched from that same node. The balancer's `x-dugtrio-endpoint-version` header is never used: it is stale (review VR-F50-1). An answer whose
node cannot be reached again is recorded as `unattributed` and counts for nothing.

## Recording a young-block proof

`node tools/finality-pins/record-young-block.mjs` (after `npm run build`) records `test/fixtures/finality/eth_sepolia_f50/`: a real
eth-sepolia/finalized/v1 proof of the block a live finality update finalizes now, anchored on the newest ledger entry.
