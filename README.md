# CERTEN client libraries

Client libraries for the [CERTEN Gateway](https://gateway.kompendium.co/reference) — proof-gated
cross-chain execution on Accumulate.

**Documentation: <https://docs.kompendium.co>** — guides, authentication, errors, and the live API reference.

| Package | |
|---|---|
| [`@certen.io/sdk`](packages/sdk) | TypeScript client. Typed errors, automatic retries, auto-idempotency, and the proof-gated execution flow as one call. |
| [`@certen.io/cli`](packages/cli) | The `certen` command line: `certen setup`, then `certen send 0.0001 ETH --to 0x…`, then a `certen receipt` that says what is verified and what is not. Add `--json` for a machine contract. |
| [`@certen.io/mcp`](packages/mcp) | MCP server for AI agents. Read-only by default; holds no signing key. |

```bash
npm install @certen.io/sdk
```

```ts
import { CertenClient, eventTopic } from '@certen.io/sdk';

const certen = new CertenClient({ apiKey: process.env.CERTEN_API_KEY! });

// Open a proof-gated contract call, sign it, submit the signature — one call.
const { intentId } = await certen.execute.contractCall({
  execution: 'kernel',   // from the identity's kernel account, see docs/guides/kernel-intents.md
  identityId, adiUrl: 'acc://seller-bot.acme',
  chain: 'base-sepolia', chainId: 84532,
  contractCall: {
    target: escrobot, functionSignature: 'confirm(bytes32)', args: [orderId],
    expectedEvents: [{ contract: escrobot, topic0: eventTopic('Confirmed(bytes32)') }],   // at least one: how you see that it worked
  },
  publicKey,
  sign: (hashHex) => ed25519Sign(hashHex),   // YOU hold the key
});

await certen.execute.wait(intentId);                            // minutes (budget: 90 min)
const evidence = await certen.transaction.evidence(intentId);   // the files that your counterparty checks
```

**Your key never reaches this code.** You pass a `sign` function; the SDK hands it bytes and takes back a
signature. It cannot act without you. That is the supported posture for anything carrying value.

---

## Documentation

The **[live API reference](https://gateway.kompendium.co/reference)** is generated from the running
gateway and is authoritative. When a document here and the spec disagree, the spec is right.

Task-shaped guides, in the order most people need them:

| | |
|---|---|
| [Your first transaction](docs/guides/first-proof-in-three-commands.md) | `certen setup`, `certen send`, `certen receipt`: from install to a transfer you can prove, and what to do when something is in the way. |
| [Onboard an identity](docs/guides/onboard-an-identity.md) | Creating the ADI that signs and holds. Everything else needs one. |
| [Sign while holding your own key](docs/guides/external-signing.md) | The pattern almost every integration uses. |
| [Proof-gate a contract call](docs/guides/proof-gated-contract-call.md) | Arbitrary contract functions — escrow, settlement, anything past a transfer. |
| [M-of-N panels](docs/guides/multisig-panel.md) | Arbitration, dual control, break-glass. |
| [Verify a proof](docs/guides/verify-a-proof.md) | Handing evidence to someone who should not have to trust you. |
| [Receive webhooks](docs/guides/receive-webhooks.md) | Knowing an event came from CERTEN: verify the signature, handle each delivery once, rotate the secret. |

Reference: [authentication](docs/authentication.md) · [errors](docs/errors.md) ·
[idempotency](docs/idempotency.md)

## Four things to know before you build

**Identity creation is asynchronous.** `identity.create` returns a `202` and provisioning continues. Poll
until the status is terminal and check `can_sign` before relying on it.

**Send an idempotency key on every POST.** The SDK does this for you. A network error is otherwise
indistinguishable from success, and a blind retry can open a second intent or burn identity quota.

**A payment takes about half an hour for each proof, one after the other**, not seconds. Do not wrap it in a short timeout: `execute.wait()` budgets 90 minutes.

**`vote` is `approve` | `reject` | `abstain`** — a lowercase string, not a number, and not `accept`.

## Development

```bash
npm install          # workspaces: the CLI resolves @certen.io/sdk from packages/sdk
npm run build
npm test             # every package, one run — no network, no key
npm run typecheck
```

The suite today: <!-- test-counts:start -->50894 tests in 579 files (sdk 2522, cli 1767, mcp 514, verify 46091), 0 skipped<!-- test-counts:end --> (measured by `npm run test:counts`; `npm run test:counts:write` refreshes this line, and CI fails when it is stale).

### On Windows, trust the summary over npm's exit code

`npm test` here can exit 1 while printing an all-passed summary and no failures, with no error output from
npm at all. It gets worse under load — measured on npm 10.9.2 / Node 22.14:

| invocation | exit 0 | tests |
|---|:--:|---|
| `node node_modules/vitest/vitest.mjs run` | 6/6 | all passing |
| `npm test` | 1/6 | all passing |
| `npm test`, with four CPU hogs running | 0/6 | all passing |

It is a load-sensitive race in npm's script runner, not a fault in the tests or the tools: the same
npm is clean in a scratch package and in a scratch workspaces monorepo, and `--loglevel=silly` stops
it reproducing. **CI runs on `ubuntu-latest` and is unaffected.**

Where a trustworthy exit code matters locally — a hook, a script, a release step — invoke the tool
directly instead of through npm:

```bash
node node_modules/vitest/vitest.mjs run    # from the repo root
node scripts/prepublish-check.mjs          # from a package dir: build + tests, real exit code
```

`prepublishOnly` uses that script for this reason. Its previous form, `npm run build && npm test`,
blocked a good release with a 105-byte log that ended mid-build — a false negative impossible to
diagnose from the output.

The SDK's requests are validated against a snapshot of the gateway's OpenAPI spec
(`packages/sdk/test/contract.test.ts`). That guard exists because three methods once shipped in a state
where they could not work — they sent bodies the API rejects — and a mock that answers 200 to anything will
never tell you the request was wrong.

The spec is vendored at [`spec/openapi.json`](spec/README.md) and is the single source of truth for the
contract fixture *and* the agent-facing docs. Refresh it and rebuild everything derived from it:

```bash
npm run spec:refresh   # the only step that touches the network
npm run agentgen       # rebuild the fixture, llms.txt and llms-full.txt
```

`npm run agentgen:check` runs in CI and fails if any generated artifact is out of date.

### Measuring, rather than asserting

Two claims about this project were repeatedly made and never checked: that every gateway operation
worth calling is reachable from a client, and that onboarding is fast. Both are now measured.

```bash
node scripts/coverage.mjs                  # which operations no client can reach
node scripts/measure-onboarding.mjs --url https://gateway.kompendium.co --key ck_live_...
node scripts/measure-onboarding.mjs --journey published         # offline: what the documented journey costs
node scripts/e2e-onboarding.mjs --url https://staging.example   # the whole journey, from nothing
```

**The journey measurement** (`--journey guide`, `published`, `context`, `readiness`, `setup`, `setup-wait` or `send`) runs what the docs tell a new
developer to do, in order, through the real built CLI against an in-process fake gateway, in a
throwaway `HOME`. It reports the `certen` commands, the steps that are not commands (an install, a
`curl`, a faucet), the HTTP round trips that reached the fake, and the values a person has to carry from
one step to the next by hand. It needs no network, no API key and no funds, so every change to the
onboarding path can show a before and after. It refuses `--url`: a journey signs and creates
identities, which is never done against a real gateway from here. Round trips are measured; which
values are copied and which steps prompt for a passphrase are declared by the journey
(`scripts/lib/onboarding-journeys.mjs`), and the report says so.
`packages/cli/test/measure-onboarding.test.ts` pins the numbers and checks that the run goes red
(`--fault cannot-sign`) when a step does not behave as declared. `guide` and `published` are the documented
journeys as they stand; `context` is `published` written the way the CLI's context allows (the identity, chain
and abstract account come from what `init` recorded), so the difference between the two is exactly what the
context changed. These journeys were measured with the abstract accounts of before 2026-12-26, which the hosted gateway takes no more; with a kernel account `setup` also needs
two control keys, and no gas. Each later journey is the same transaction on a later CLI, so the lines below are the
before and after of one change at a time:

| Journey | `certen` commands | Not a command | Round trips | Values copied by hand |
|---|:--:|:--:|:--:|---|
| `published` (the 12-step walkthrough the plan started from) | 16 | 5 | 37 | 5 (`identity_id`, `adi_url`, `key_page_url`, `abstract_account`, `intent_id`) |
| `readiness` (`status` replaces the by-hand key-page `curl`) | 12 | 3 | 32 | 2 (`abstract_account`, `intent_id`) |
| `setup-wait` (one `setup` that waits for the gas) | 6 | 3 | 32 | 2 |
| **`send`** (`setup`, then `send`: install, fund, done) | **2** | 2 (install, fund) | 34 | **1** (`abstract_account`, for the faucet) |

Reproduce any row with `node scripts/measure-onboarding.mjs --journey <name>`. `send` replaces `tx create`, `tx status`, `proof get`, `proof verify`
(twice) and the by-hand effect check; five of its round trips go to the person's own node, the independent check. What did not improve, plainly:
the faucet still needs the address pasted (the gateway has no testnet drip), and the fake answers every wait on the first poll.

Read the round trips as a **floor to compare across changes, not a forecast of live traffic**: the fake
answers every wait on the first poll, so `init`, `call --wait` and `tx create --wait` each count one poll
where a live run polls for the 45-110 seconds provisioning and the proof cycle really take. Steps run
with `--json` so values can be carried forward; round trips and exit codes were checked equal to human
mode for every command that reaches the gateway.

**The end-to-end check** signs up with a freshly generated keypair, creates an identity, confirms the
trial credit covers new work, and, given a funded kernel account, pays from it and verifies the
proof. For the first part it holds no credential: the key is generated per run and discarded, which is the entire reason
the keypair signup path exists. Every step asserts a PROPERTY rather than an exit code, because a run
that passed on five zero exits would pass against a gateway that created an identity which cannot
sign and a proof that does not verify — the two failures the journey exists to catch.
`packages/cli/test/e2e-script.test.ts` tests the checker itself against a stub that returns
plausible-but-wrong answers, since a green end-to-end run that cannot go red is worse than none.

**To exercise the payment in CI** four repository secrets are needed. Without them the run
still passes and reports the two payment steps as *skipped*, never as passed:

| Secret | |
|---|---|
| `E2E_PROOF_IDENTITY` | The uuid of an identity with a funded kernel account on Base Sepolia |
| `E2E_PROOF_API_KEY` | An API key of its organization, which no other organization's key can stand in for |
| `E2E_SIGNING_KEY` | The key file JSON that signs its payments, never one of its control key book |
| `E2E_SIGNING_KEY_NAME` | The name to store it under |

`E2E_SIGNING_KEY` is a real private key in CI, so make it a **dedicated** one: used for nothing else,
controlling a single testnet identity whose account holds a trivial balance. It authorizes transfers
from that account and nothing more. Keep that account topped up (0.0001 ETH a week; CERTEN pays the gas), or the payment step starts failing for
lack of money rather than for a real regression. While one of the four secrets is missing, the workflow makes the payment against the
stand-in gateway of the tests instead, with the same script. The repository variable `E2E_PROOF_RPC` names another node of the chain than `sepolia.base.org`.

It runs weekly via `.github/workflows/e2e-onboarding.yml`, and on demand through
`workflow_dispatch`. **It cannot pass until the gateway is deployed** — `/v1/signup/challenge` is one
of 22 operations this build calls that production does not yet serve.

**Every number an audit quotes** comes from one command, because the last one drifted:

```bash
node scripts/audit-numbers.mjs            # operations, coverage, error codes
node scripts/audit-numbers.mjs --tests    # also runs both suites and reads their totals
```

The consolidated friction audit stated 119 operations, 1225 gateway tests and 576 client tests; the
real figures were 125, 1253 and 589. Nothing was wrong when it was written — prose cannot notice that
the code moved, and a reader cannot tell a current number from a stale one. Paste this output and
name the command beside it: a number without a command that reproduces it is a claim, not a
measurement. It also warns when the vendored spec and the gateway's own spec disagree, which means
one of them was never refreshed.

**Coverage** was measured for a long time by a tool that matched paths as substrings, so a path in
a code *comment* counted as implemented — `POST /v1/oauth/token` was reported covered while the SDK
had no OAuth surface at all. Its replacement then missed every path behind a local helper function.
Both errors ran toward good news, which is the direction a coverage number always fails in.
`packages/sdk/test/coverage.test.ts` now pins the result against an explicit list of the operations
that are unreachable **on purpose**, each with a written reason, so a newly unreachable operation
fails the build instead of going unnoticed.

**Onboarding** runs the real CLI through a counting proxy and reports round trips and wall-clock per
step.

These figures are history: they were measured before 2026-12-26, with CERTEN's validators and abstract accounts.

| Measured | Target | Result |
|---|---|---|
| Read path, 2026-08-17 | `gateway.kompendium.co` | **13 requests, 5.0s** — every step exit 0 |
| Read path + proof, 2026-08-17 | `gateway.kompendium.co` | **15 requests, 6.6s** — `--intent <id>` adds the proof read |
| Signup → signing identity, 2026-08-17 | `gateway.kompendium.co` | **46.9s**, unattended, from no credential at all |
| Proof cycle, 2026-08-17 | `gateway.kompendium.co` | **anchored**, receipt present — open, sign, submit, anchor, prove |

The read-path figure dropped from 14 requests to 13 the moment the gateway was deployed, because
`remaining_usd` now rides on the balance and the separate obligations read is gone. The previous
production run reported 14 requests / 5.5s **with two steps failing** — `GET /v1/pricing` and
`GET /v1/scopes` were not deployed. Earlier local figures (12 requests / 4.9s) were taken against a
gateway with every downstream absent and are a floor for reads, not a journey time.

The signup figure comes from `e2e-onboarding.mjs`: keypair signup, identity created and confirmed
able to sign, trial credit verified — with no human and no pre-existing credential.

**The proof cycle cannot run on the organization the script just created** (written for the format of before 2026-12-26), and that is a fact about
chains rather than a gap in the tooling: a brand-new abstract account holds no gas, so its execution
leg parks at `anchoring` forever. Somebody has to put testnet gas in the account: ETH on the three
live chains, TEL on Telcoin Adiri (a testnet, chain 2017, off by default).

So the journey splits honestly. Signup and identity creation run **from nothing** — the part that was
impossible before keypair signup. The proof cycle runs against an identity that is kept funded:

```bash
CERTEN_E2E_API_KEY=... node scripts/e2e-onboarding.mjs --url … --proof-identity <uuid> --sign-with <local-key> --proof-rpc <a node of the chain>
```

It uses a value transfer rather than a contract call: the same way (open, sign, submit, run,
prove) with no contract ABI to go stale. `certen watch` checks the evidence here, against the hash that was
signed and the node that was named; anything but `verified` fails the run.

Re-run both on each release and diff. A regression in round trips is invisible in code review and
obvious here.

## Working with AI coding agents

| | |
|---|---|
| [AGENTS.md](AGENTS.md) | Working **on** this repo: setup, build, test, layout, gotchas, and which commands need a human first. |
| [llms.txt](llms.txt) | Building **on** CERTEN: quickstart and the rules that decide whether your code works. |
| [llms-full.txt](llms-full.txt) | Building **on** CERTEN: the full API digest, generated from the spec. |
| [docs/CLI-CONTRACT.md](docs/CLI-CONTRACT.md) | The `certen --json` machine contract: envelope shape, exit codes, and the receipt `send` ends with. |

`llms.txt` and `llms-full.txt` are generated — edit the prose in
`tools/agentgen/templates/llms.head.md` and regenerate, rather than editing them directly.

## Releasing

Tag-driven, and nothing publishes until the packed tarball has been installed into a scratch project and
run. npm versions are immutable — a bad publish can only be superseded, never fixed.

**Deploy the gateway first.** The vendored spec comes from the gateway — fetched from its `/docs/json`, or, for a change that is not deployed yet, built from the gateway's own route definitions (`CERTEN_SPEC_FILE`, see `spec/README.md`) — so the
entire offline suite can pass against a document describing an API that is not deployed yet. That is
the right trade — it lets the SDK be built before the gateway ships — but it means green tests are
not evidence that anything works against production. Where a release moves paths, publishing first
ships a client that 404s on every call to the moved routes.

```bash
npm run check:gateway                      # do the deployed operations cover this build?
CERTEN_API_URL=https://staging npm run check:gateway
```

`prepublish-check.mjs` runs this and refuses to publish when the deployment is provably behind. An
unreachable gateway warns instead of blocking — "no answer" is not the same as "out of date". Set
`CERTEN_SKIP_GATEWAY_CHECK=1` to override, deliberately.

Publish the released packages (`@certen.io/sdk`, `@certen.io/cli`, `@certen.io/mcp`) **together**. They are separately versioned and mutually dependent; an
SDK calling `/v1/webhooks/*` paired with an older CLI is a combination nobody tested. `@certen.io/proof-verify` is a fourth workspace; the SDK's `./verify` entry, the CLI and the MCP server depend on it, so it is released first; `npm run check:pins` fails CI if any package's range for another stops accepting the workspace version.

```bash
cd packages/sdk && npm version minor
git tag sdk-v0.2.0 && git push --follow-tags
```

Order: `verify-v0.8.1`, then `sdk-v0.20.1`, then `cli-v0.21.2` and `mcp-v0.15.1` (the tag prefix is the package directory; the number is the `version` in its `package.json`). See
[.github/workflows/release.yml](.github/workflows/release.yml). Publishing uses npm trusted publishing (OIDC) with **staged publishing**: the owner
configures each package on npmjs.com to accept this workflow with "Allow npm publish" unchecked, the tagged run STAGES the version, and a
maintainer approves it with their own two-factor proof (npmjs.com, or `npm stage list` then `npm stage approve <stage-id>`). Approve each
version and see it in `npm view` before tagging the next. There is no `NPM_TOKEN` secret and no token fallback. Run the workflow first with
`dry_run: true` for each package. Never put a token in a local `.npmrc`.

## License

MIT
