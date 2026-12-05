// Builds the whole site into website/dist/. Usage: npm run site:build
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadEnv } from '../libs/env.js';
import { loadContent } from '../libs/content.js';
import { DIST as OUT, at } from '../libs/paths.js';
import { routes } from '../routes/pages.js';

loadEnv();

const base = (process.env.SITE_BASE || '').replace(/\/$/, '');
const siteUrl = (process.env.SITE_URL || process.env.PUBLIC_URL || '').replace(/\/$/, '');

// Content hash of the css/js files. Pages reference them as /css/site.css?v=<hash>, so the backend can cache them for a year.
const versions = {};
for (const f of ['css/site.css', 'js/site.js', 'js/theme.js']) {
  versions[`/${f}`] = createHash('sha1').update(readFileSync(at('public', f))).digest('hex').slice(0, 10);
}
const asset = (path) => `${base}${path}?v=${versions[path]}`;

const content = loadContent();
const ctx = { base, siteUrl, site: content.site, content, asset };

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// Static files first: public/ goes to the root, assets/ to /assets
if (existsSync(at('public'))) cpSync(at('public'), OUT, { recursive: true });
if (existsSync(at('assets'))) cpSync(at('assets'), join(OUT, 'assets'), { recursive: true });

const pages = routes(content);
for (const page of pages) {
  const html = page.render({ ...ctx, path: page.path });
  const target = join(OUT, page.file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, html);
}

const urls = pages.filter((p) => !p.hidden).map((p) => `${siteUrl}${base}${p.path}`);
if (siteUrl) {
  writeFileSync(
    join(OUT, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url><loc>${u}</loc></url>`)
      .join('\n')}\n</urlset>\n`,
  );
}

console.log(`Built ${pages.length} pages into website/dist/ (base "${base}")`);
