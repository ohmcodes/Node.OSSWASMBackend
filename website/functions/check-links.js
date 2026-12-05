// Checks that every internal link and asset in dist/ exists. Usage: npm run links (after build)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from '../libs/env.js';
import { DIST } from '../libs/paths.js';

loadEnv();
// Pages the backend serves next to the site (developer portal, dashboard). They do not exist in dist/.
const BACKEND_PATHS = /^\/(portal|admin|health)(\/|$|#|\?)/;
const base = (process.env.SITE_BASE || '').replace(/\/$/, '');

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

export function findBrokenLinks() {
  const broken = [];
  for (const file of walk(DIST).filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(file, 'utf8');
    for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      let url = m[1];
      if (/^(https?:|mailto:|data:|#)/.test(url)) continue;
      if (BACKEND_PATHS.test(url)) continue; // served by the backend itself, not part of dist/
      url = url.split('#')[0].split('?')[0];
      if (!url) continue;
      if (base && url.startsWith(base)) url = url.slice(base.length);
      if (!url.startsWith('/')) {
        broken.push(`${file}: relative link "${m[1]}" (use absolute paths)`);
        continue;
      }
      let target = join(DIST, url);
      if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
      if (!existsSync(target)) broken.push(`${file}: ${m[1]}`);
    }
  }
  return broken;
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('check-links.js')) {
  const broken = findBrokenLinks();
  if (broken.length) {
    console.error(`${broken.length} broken link(s):\n${broken.join('\n')}`);
    process.exit(1);
  }
  console.log('All internal links OK');
}
