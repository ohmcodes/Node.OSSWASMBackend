import { esc } from '../libs/html.js';
import { layout } from '../libs/layout.js';
import { mediaFigure, mediaFor } from '../libs/media.js';

const STATUS = {
  verified: ['Verified', 'badge-ok'],
  built: ['Built, not fully tested', 'badge-warn'],
  planned: ['Planned', 'badge-soft'],
};

export function featureCard(f, ctx, { compact = false } = {}) {
  const [label, cls] = STATUS[f.status] || STATUS.planned;
  const shots = compact ? [] : mediaFor(ctx.content, f.id);
  const link = f.tutorial
    ? `<a class="more" href="${ctx.base}/tutorials/${esc(f.tutorial)}/">Learn more</a>`
    : '';
  return `<article class="card" id="${esc(f.id)}">
  <div class="card-top"><h3>${esc(f.title)}</h3><span class="badge ${cls}">${label}</span></div>
  <p>${esc(f.summary)}</p>
  ${shots.length ? `<div class="gallery">${shots.map((m) => mediaFigure(m, ctx.base)).join('')}</div>` : ''}
  ${link}
</article>`;
}

export function features(ctx) {
  const { content } = ctx;
  const body = `
<section class="page-head"><div class="wrap">
  <h1>Features</h1>
  <p class="lead">What OSS WASM does today. Status labels are honest: "Verified" means we ran it end to end.</p>
</div></section>
<section class="section"><div class="wrap">
  <div class="grid grid-2">${content.features.map((f) => featureCard(f, ctx)).join('')}</div>
</div></section>`;
  return layout({ ctx, page: 'features', title: 'Features', description: 'Server list, logins, relay, leaderboards, saves and achievements for UE web games.', body });
}
