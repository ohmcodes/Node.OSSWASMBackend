import { renderMarkdown } from '../libs/html.js';
import { layout } from '../libs/layout.js';
import { readFileSync } from 'node:fs';
import { at } from '../libs/paths.js';

export function contribute(ctx) {
  // Site-absolute links ("/tutorials/...") get the base path so they also work on sub-path hosting.
  const html = renderMarkdown(readFileSync(at('CONTRIBUTING.md'), 'utf8')).replace(/href="\//g, `href="${ctx.base}/`);
  const body = `<div class="wrap narrow"><article class="prose page-prose">${html}</article></div>`;
  return layout({ ctx, page: 'contribute', title: 'Contribute', description: 'How to contribute code, docs, screenshots and videos to OSS WASM.', body });
}

export function notFound(ctx) {
  const body = `<section class="page-head"><div class="wrap center"><h1>Page not found</h1>
<p class="lead">That page does not exist (anymore).</p>
<p><a class="btn btn-primary" href="${ctx.base}/">Back to home</a></p></div></section>`;
  return layout({ ctx, page: '404', title: 'Not found', body });
}
