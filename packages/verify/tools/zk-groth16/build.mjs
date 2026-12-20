// Compiles src/zk and the shared cases, file by file, for the tools of this folder. The output goes below node_modules/.zk-groth16, which git ignores,
// and where an import of noble finds the same copy as the package does.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CASES = 'test/helpers/groth16-cases.ts';
export const sources = readdirSync(join(root, 'src/zk'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => 'src/zk/' + f.replaceAll('\\', '/'));
export const read = (f) => readFileSync(join(root, f), 'utf8');

/** texts: other text for some files. Returns the folder. */
export function build(name, texts = {}) {
  const out = join(root, 'node_modules', '.zk-groth16', name);
  for (const f of [...sources, CASES]) {
    const to = join(out, f.replace(/\.ts$/, '.js'));
    mkdirSync(dirname(to), { recursive: true });
    const { outputText } = ts.transpileModule(texts[f] ?? read(f), { fileName: join(root, f), compilerOptions: { target: 'ES2022', module: 'ESNext', inlineSourceMap: true, inlineSources: true } });
    writeFileSync(to, outputText);
  }
  return out;
}
export const load = (p) => JSON.parse(read(p));
export async function api(out) {
  return import(pathToFileURL(join(out, 'src/zk/groth16/index.js')).href);
}
export async function casesOf(out) {
  const { cases } = await import(pathToFileURL(join(out, CASES.replace(/\.ts$/, '.js'))).href);
  return cases(await api(out), load);
}
