import { esc } from '../libs/html.js';
import { layout } from '../libs/layout.js';

function downloadCard(d, base) {
  const released = d.released
    ? '<span class="badge badge-ok">Released</span>'
    : '<span class="badge badge-warn">Source only for now</span>';
  const actions = d.links
    .map(
      (l, i) =>
        `<a class="btn${i === 0 ? ' btn-primary' : ''}" href="${esc(l.href.startsWith('/') ? base + l.href : l.href)}" rel="noopener">${esc(l.label)}</a>`,
    )
    .join('');
  const cmd = d.quickStart
    ? `<pre class="code"><code>${esc(d.quickStart.join('\n'))}</code></pre>`
    : '';
  const req = d.requirements?.length
    ? `<ul class="plain">${d.requirements.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
    : '';
  return `<article class="card dl" id="${esc(d.id)}">
  <div class="card-top"><h3>${esc(d.name)}</h3>${released}</div>
  <p class="meta">Version <strong>${esc(d.version)}</strong> &middot; ${esc(d.platform)}</p>
  <p>${esc(d.summary)}</p>
  ${req}
  ${cmd}
  <div class="actions">${actions}</div>
</article>`;
}

export function downloads(ctx) {
  const body = `
<section class="page-head"><div class="wrap">
  <h1>Downloads</h1>
  <p class="lead">Everything is MIT licensed. Start with the backend, then add the plugin to your Unreal project.</p>
</div></section>
<section class="section"><div class="wrap">
  <div class="grid grid-2">${ctx.content.downloads.map((d) => downloadCard(d, ctx.base)).join('')}</div>
  <p class="muted">Not sure where to start? Follow <a href="${ctx.base}/tutorials/">the tutorials</a> in order: deploy the backend, activate the plugin, package a server, package the web client.</p>
</div></section>`;
  return layout({ ctx, page: 'downloads', title: 'Downloads', description: 'Download the relay backend, the OSS WASM plugin, the sample dedicated server and the sample web client.', body });
}
