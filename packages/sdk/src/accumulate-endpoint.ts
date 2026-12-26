/**
 * The address of somebody's Accumulate node. It can hold a key in its path or its query, a user name or a password, and a message is read by others (a model, a log):
 * so no message has more of it than the host.
 */
export function accumulateEndpoint(rpc: string, bad: (message: string) => never): URL {
  let url: URL;
  try { url = new URL(rpc); } catch { return bad('the address given for the Accumulate node is not a URL'); }
  if (url.username !== '' || url.password !== '') return bad(`the address of the Accumulate endpoint ${url.host} has a user name or a password in it; give one without`);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return bad(`the Accumulate endpoint must be https (http only on localhost): ${url.host || 'no host'}`);
  return url;
}

/** What went wrong at an endpoint, with every address in it cut down to its host. */
export const withoutAddress = (e: unknown, url: URL): string => (e instanceof Error ? e.message : String(e))
  .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, url.host).split(url.pathname.length > 1 ? url.pathname : '\n').join('');
