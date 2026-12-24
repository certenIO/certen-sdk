/** The gateway a client talks to when nothing else says. See `DEFAULT_BASE_URL` in client.ts for the precedence rules. */
export const DEFAULT_BASE_URL = 'https://gateway.kompendium.co';

/**
 * The Accumulate node that is read before a kernel tool signs, when the caller names none: Accumulate's public node of Kermit, the test network CERTEN is on.
 * It is fixed here on purpose. The gateway names a node too (`GET /v1/chains`), and what is signed next must not rest on a node of the gateway's choosing.
 */
export const DEFAULT_ACCUMULATE_RPC = 'https://kermit.accumulatenetwork.io/v3';

/** No evidence file is larger, so nothing more is read into memory for one, whoever serves it. */
export const MAX_EVIDENCE_FILE = 64 * 1024 * 1024;
