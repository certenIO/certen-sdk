import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { CertenClient } from '@certen.io/sdk';
import { dispatch } from '../src/protocol.js';
import { createHandlers } from '../src/server.js';

// Made from code points, so that this file holds none of them.
const BAD = [0x1b, 0x85, 0x9b, 0x061c, 0x200b, 0x202e, 0x2066, 0x2028, 0xfeff].map((c) => String.fromCodePoint(c));
const said = `refused${BAD.join('x')} and ${String.fromCodePoint(0x5d0, 0x645, 0x200d, 0x2026)}`;

describe('what a gateway or a file says cannot steer the screen of the client', () => {
  it('escapes controls and direction marks in the text, which stays the same JSON', async () => {
    const gateway = http.createServer((_req, res) => { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: said, code: 'VALIDATION_ERROR' })); });
    await new Promise<void>((ok) => { gateway.listen(0, '127.0.0.1', ok); });
    const client = new CertenClient({ apiKey: 'k', baseUrl: `http://127.0.0.1:${(gateway.address() as { port: number }).port}`, maxRetries: 0 });
    const res = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'certen_chains_list', arguments: {} } }, createHandlers({ env: {}, client }));
    gateway.closeAllConnections(); gateway.close();
    const r = res?.result as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    for (const c of BAD) expect(r.content[0]!.text, c.codePointAt(0)!.toString(16)).not.toContain(c);
    expect(JSON.stringify(JSON.parse(r.content[0]!.text))).toContain(JSON.stringify(said).slice(1, -1));
    // Letters of other scripts, their joiner and the ellipsis stay as they are.
    expect(r.content[0]!.text).toContain(String.fromCodePoint(0x5d0, 0x645, 0x200d, 0x2026));
  });
});
