import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

/**
 * What a CLI that runs as a process of its own finds instead of two things of the machine or the release (`NODE_OPTIONS=--import <this file>`):
 *  - TEST_KEYRING_FILE: a JSON file in the place of the keyring of the OS (`@napi-rs/keyring`), so no test touches the credential store of whoever runs it;
 *  - TEST_RELEASE_LIST: a release list in the place of the one that @certen.io/proof-verify carries. The recorded payment of one leg names a release that
 *    is in the lists of the tests only. Every check still runs, against that list.
 * Nothing else of the built program changes.
 */
const keyring = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const file = process.env.TEST_KEYRING_FILE;
const all = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
export class AsyncEntry {
  constructor(service, account) { this.at = service + '/' + account; }
  async setPassword(value) { writeFileSync(file, JSON.stringify({ ...all(), [this.at]: value })); }
  async getPassword() { return all()[this.at]; }
  async deletePassword() { const { [this.at]: had, ...rest } = all(); writeFileSync(file, JSON.stringify(rest)); return had !== undefined; }
}`;
registerHooks({
  resolve: (specifier, context, next) => (process.env.TEST_KEYRING_FILE && specifier === '@napi-rs/keyring' ? { url: 'test:keyring', format: 'module', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => {
    if (url === 'test:keyring') return { format: 'module', source: keyring, shortCircuit: true };
    if (process.env.TEST_RELEASE_LIST && url.endsWith('/dist/zk/release-list.js')) {
      return { format: 'module', source: `export const RELEASE_LIST_TEXT = ${JSON.stringify(readFileSync(process.env.TEST_RELEASE_LIST, 'utf8'))};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
