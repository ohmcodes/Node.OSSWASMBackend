// Plain text pages (contact, terms, privacy) rendered from content/pages/*.md.
import { readFileSync } from 'node:fs';
import { renderMarkdown } from '../libs/html.js';
import { layout } from '../libs/layout.js';
import { at } from '../libs/paths.js';

export const TEXT_PAGES = [
  { id: 'contact', title: 'Contact us', description: 'How to reach the OSS WASM maintainers and send feedback.' },
  { id: 'terms', title: 'Terms of service', description: 'Terms for the hosted OSS WASM service.' },
  { id: 'privacy', title: 'Privacy policy', description: 'What the hosted OSS WASM service stores and why.' },
];

export function textPage(ctx, { id, title, description }) {
  // Site-absolute links get the base path so they also work on sub-path hosting.
  const html = renderMarkdown(readFileSync(at('content', 'pages', `${id}.md`), 'utf8')).replace(/href="\//g, `href="${ctx.base}/`);
  const body = `<div class="wrap narrow"><article class="prose page-prose">${html}</article></div>`;
  return layout({ ctx, page: id, title, description, body });
}
