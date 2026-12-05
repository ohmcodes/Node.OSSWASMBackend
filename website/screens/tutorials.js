import { esc } from '../libs/html.js';
import { layout } from '../libs/layout.js';

/** Point links like `03-package-dedicated-server.md` at the matching tutorial page. */
function fixLinks(html, tutorials, base, source) {
  const toTutorials = html.replace(/href="(?!https?:)[^"#]*?(?:\d\d-)([a-z0-9-]+)\.md(#[^"]*)?"/g, (whole, slug, hash) =>
    tutorials.some((t) => t.slug === slug) ? `href="${base}/tutorials/${slug}/${hash || ''}"` : whole,
  );
  if (!source) return toTutorials;
  // Any other relative link points at a file in the source repo: send it to GitHub.
  return toTutorials.replace(/href="(?!https?:|mailto:|#|\/)([^"]+)"/g, (whole, rel) => {
    try {
      return `href="${new URL(rel, source).href}"`;
    } catch {
      return whole;
    }
  });
}

function sidebar(ctx, activeSlug) {
  return `<nav class="side" aria-label="Tutorials"><ol>${ctx.content.tutorials
    .map(
      (t) =>
        `<li><a href="${ctx.base}/tutorials/${esc(t.slug)}/"${t.slug === activeSlug ? ' aria-current="page"' : ''}>${esc(t.title)}</a></li>`,
    )
    .join('')}</ol></nav>`;
}

export function tutorialsIndex(ctx) {
  const items = ctx.content.tutorials
    .map(
      (t, i) =>
        `<a class="card card-link" href="${ctx.base}/tutorials/${esc(t.slug)}/"><span class="num">${String(i + 1).padStart(2, '0')}</span><h3>${esc(t.title)}</h3><span class="muted">${esc(t.project)}</span></a>`,
    )
    .join('');
  const body = `
<section class="page-head"><div class="wrap"><h1>Tutorials</h1>
<p class="lead">Step by step, from deploying the backend to shipping a web build with cross-play.</p></div></section>
<section class="section"><div class="wrap"><div class="grid grid-2">${items || '<p>No tutorials yet. Run <code>npm run sync</code>.</p>'}</div></div></section>`;
  return layout({ ctx, page: 'tutorials', title: 'Tutorials', description: 'Guides for deploying the backend, using the plugin, packaging servers and web clients.', body });
}

export function tutorialPage(ctx, tutorial) {
  const list = ctx.content.tutorials;
  const i = list.indexOf(tutorial);
  const prev = list[i - 1];
  const next = list[i + 1];
  const source = tutorial.source
    ? `<p class="muted small">Source: <a href="${esc(tutorial.source)}" rel="noopener">${esc(tutorial.project || 'repository')}</a></p>`
    : '';
  const body = `
<div class="wrap doc-layout">
  ${sidebar(ctx, tutorial.slug)}
  <article class="doc prose">
    ${fixLinks(tutorial.html, list, ctx.base, tutorial.source)}
    ${source}
    <div class="pager">
      ${prev ? `<a href="${ctx.base}/tutorials/${esc(prev.slug)}/">&larr; ${esc(prev.title)}</a>` : '<span></span>'}
      ${next ? `<a href="${ctx.base}/tutorials/${esc(next.slug)}/">${esc(next.title)} &rarr;</a>` : '<span></span>'}
    </div>
  </article>
</div>`;
  return layout({ ctx, page: 'tutorials', title: tutorial.title, body });
}
