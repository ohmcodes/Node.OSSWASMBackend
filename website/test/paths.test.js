// The site is built from the repo root locally but from /app inside Docker. Every file the build reads must be
// resolved from the website folder (libs/paths.js), never from the current working directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE_ROOT } from '../libs/paths.js';

const dirs = ['screens', 'libs', 'functions', 'routes'];
const skip = new Set(['sync-from-projects.js']); // dev-only tool, takes explicit project folders

test('no build file reads a bare relative path', () => {
  const bad = [];
  for (const d of dirs) {
    for (const f of readdirSync(join(SITE_ROOT, d))) {
      if (!f.endsWith('.js') || skip.has(f)) continue;
      const text = readFileSync(join(SITE_ROOT, d, f), 'utf8');
      for (const m of text.matchAll(/(?:readFileSync|existsSync|readdirSync)\(\s*['"`]([^'"`]+)['"`]/g)) {
        bad.push(`${d}/${f}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
