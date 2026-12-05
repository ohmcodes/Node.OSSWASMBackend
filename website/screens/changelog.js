import { esc, renderMarkdown } from '../libs/html.js';
import { layout } from '../libs/layout.js';
import { readFileSync } from 'node:fs';
import { at } from '../libs/paths.js';

export function changelog(ctx) {
  const { changelogs } = ctx.content;
  const site = readFileSync(at('CHANGELOG.md'), 'utf8');
  const sections = [
    `<section class="cl" id="website"><h2>Website</h2><div class="prose">${renderMarkdown(site)}</div></section>`,
    ...changelogs.map(
      (c) => `<section class="cl" id="${esc(c.id)}"><h2>${esc(c.title)}</h2><div class="prose">${c.html}</div></section>`,
    ),
  ];
  const tabs = [
    '<a href="#website">Website</a>',
    ...changelogs.map((c) => `<a href="#${esc(c.id)}">${esc(c.title)}</a>`),
  ].join('');
  const body = `
<section class="page-head"><div class="wrap"><h1>Changelog</h1>
<p class="lead">What changed in each part of the project. Updated with every release.</p>
<div class="chips">${tabs}</div></div></section>
<section class="section"><div class="wrap">${sections.join('')}</div></section>`;
  return layout({ ctx, page: 'changelog', title: 'Changelog', description: 'Release notes for the backend, the plugin, the samples and this website.', body });
}
