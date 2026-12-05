// Keeps tool/vendor traces out of the repo: files and commit messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, SITE_ROOT } from '../libs/paths.js';
import { BLOCKED_TERMS } from '../libs/projects.js';

const SKIP = new Set(['node_modules', '.git', 'dist', 'package-lock.json']);
// The website folder plus the backend files that describe or serve it.
const EXTRA = ['docs/website.md', 'docs/MERGE-NOTES.md', 'src/routes/site.ts', 'test/site.test.ts'].map((f) => join(REPO_ROOT, f));
const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    if (SKIP.has(n)) return [];
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

test('no blocked terms in repository files', () => {
  for (const f of [...walk(SITE_ROOT), ...EXTRA.filter((f) => existsSync(f))].filter((p) => !/\.(png|jpe?g|webp|gif|mp4|webm|ico)$/i.test(p))) {
    const text = readFileSync(f, 'utf8').toLowerCase();
    for (const t of BLOCKED_TERMS) assert.ok(!text.includes(t), `${f} contains a blocked term`);
  }
});

test('no blocked terms or tool co-author trailers in commits that touch the website', () => {
  let log = '';
  try {
    log = execFileSync('git', ['-C', REPO_ROOT, 'log', '--format=%an %ae %B', '--', 'website', ...EXTRA.map((f) => f.slice(REPO_ROOT.length + 1))], { encoding: 'utf8' }).toLowerCase();
  } catch {
    return; // not a git checkout (for example inside a Docker build)
  }
  for (const t of BLOCKED_TERMS) assert.ok(!log.includes(t), 'a commit contains a blocked term');
});
