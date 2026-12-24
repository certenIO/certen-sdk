#!/usr/bin/env node
// Writes src/zk/release-list.ts from spec/release-list.json, which tools/zkev/gen_release.py makes from the records of the deployments. Nobody edits the .ts;
// test/zkev-door.test.ts fails if the two differ.   Usage: node tools/gen-release-embedded.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const at = (p) => new URL('../' + p, import.meta.url);
const list = JSON.parse(readFileSync(at('spec/release-list.json'), 'utf8'));
writeFileSync(at('src/zk/release-list.ts'), `/** The release list that is built into this verifier: spec/release-list.json, written here by tools/gen-release-embedded.mjs. */
export const RELEASE_LIST_TEXT = ${JSON.stringify(JSON.stringify(list))};
`);
