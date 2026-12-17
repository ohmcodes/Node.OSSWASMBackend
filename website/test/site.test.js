// Builds the site once, then checks pages, theme controls, links and trace rules on the output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrokenLinks } from '../functions/check-links.js';
import { BLOCKED_TERMS } from '../libs/projects.js';
import { DIST } from '../libs/paths.js';

execFileSync(process.execPath, [fileURLToPath(new URL('../functions/build.js', import.meta.url))], { stdio: 'pipe' });

const read = (f) => readFileSync(join(DIST, f), 'utf8');

test('all main pages are built', () => {
  for (const f of ['index.html', 'features/index.html', 'downloads/index.html', 'tutorials/index.html', 'changelog/index.html', 'contribute/index.html', 'contact/index.html', 'terms/index.html', 'privacy/index.html', '404.html', 'css/site.css', 'js/site.js', 'js/theme.js']) {
    assert.ok(existsSync(join(DIST, f)), `${f} missing`);
  }
});

test('theme controls: mode toggle and five accents', () => {
  const html = read('index.html');
  assert.match(html, /id="mode-toggle"/);
  for (const a of ['cyan', 'violet', 'green', 'amber', 'rose']) {
    assert.match(html, new RegExp(`data-accent="${a}"`), `accent ${a}`);
    assert.match(read('css/site.css'), new RegExp(`\\[data-accent="${a}"\\]`));
  }
  assert.match(read('css/site.css'), /\[data-theme="light"\]/);
});

test('downloads page lists the four parts', () => {
  const html = read('downloads/index.html');
  for (const id of ['backend', 'plugin', 'sample-server', 'sample-client']) assert.match(html, new RegExp(`id="${id}"`));
});

test('contribute page renders CONTRIBUTING.md', () => {
  assert.match(read('contribute/index.html'), /Contributing to OSS WASM/);
});

test('no broken internal links', () => {
  assert.deepEqual(findBrokenLinks(), []);
});

test('built pages contain no blocked terms', () => {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  for (const f of walk(DIST).filter((p) => /\.(html|xml|txt|css|js|json|svg)$/.test(p))) {
    const text = readFileSync(f, 'utf8').toLowerCase();
    for (const t of BLOCKED_TERMS) assert.ok(!text.includes(t), `${f} contains a blocked term`);
  }
});

test('developer login and registration links point at the portal', () => {
  for (const page of ['index.html', 'features/index.html', '404.html']) {
    const html = read(page);
    assert.match(html, /href="\/portal\/#\/login"[^>]*>Developer login</, `${page} login link`);
    assert.match(html, /href="\/portal\/#\/signup"[^>]*>Register as a developer</, `${page} register link`);
  }
  assert.ok(!/href="[^"]*\/admin\/?/.test(read('index.html')), 'no public link to the admin dashboard');
});

test('home page says hosted accounts need operator approval', () => {
  assert.match(read('index.html'), /need operator approval/);
});

test('css and js are referenced with a content hash and no inline scripts or styles', () => {
  const html = read('index.html');
  assert.match(html, /\/css\/site\.css\?v=[0-9a-f]{10}"/);
  assert.match(html, /\/js\/site\.js\?v=[0-9a-f]{10}"/);
  assert.ok(!/<script(?![^>]*src=)[^>]*>/.test(html), 'inline script');
  assert.ok(!/<style[\s>]/.test(html) && !/\sstyle="/.test(html), 'inline style');
});

test('no external fonts, scripts or CDNs in built pages', () => {
  for (const f of ['index.html', 'features/index.html', 'css/site.css']) {
    const text = read(f);
    assert.ok(!/<script[^>]+src="https?:/.test(text), `${f} loads an external script`);
    assert.ok(!/fonts\.googleapis|cdn\.|unpkg|jsdelivr/.test(text), `${f} uses a CDN or web font`);
  }
});

test('footer links contact, terms, privacy, Discord and feedback', () => {
  const html = read('index.html');
  for (const href of ['/contact/', '/terms/', '/privacy/', 'https://discord.gg/EPaVUcANm2']) assert.ok(html.includes(`href="${href}"`), href);
  assert.match(html, /href="https:\/\/github\.com\/ohmcodes\/Node\.OSSWASMBackend\/issues\/new\?template=feedback\.md"/);
  assert.ok(existsSync(join(DIST, '..', '..', '.github', 'ISSUE_TEMPLATE', 'feedback.md')), 'issue template');
});
