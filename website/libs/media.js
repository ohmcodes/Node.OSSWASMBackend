// Renders screenshots / videos from content/media.json.
import { esc } from './html.js';

/** One <figure>. `m` = entry of media.json. Local files live in assets/ and are copied to /assets. */
export function mediaFigure(m, base) {
  const src = /^https?:\/\//.test(m.src) ? m.src : `${base}/assets/${m.src}`;
  const caption = m.caption ? `<figcaption>${esc(m.caption)}</figcaption>` : '';
  const badge = m.placeholder ? '<span class="badge badge-soft">placeholder</span>' : '';
  let inner;
  if (m.type === 'video') {
    const poster = m.poster ? ` poster="${base}/assets/${esc(m.poster)}"` : '';
    inner = `<video controls preload="none"${poster}><source src="${esc(src)}"></video>`;
  } else if (m.type === 'embed') {
    inner = `<iframe src="${esc(src)}" title="${esc(m.alt || m.caption || 'Video')}" loading="lazy" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
  } else {
    inner = `<img src="${esc(src)}" alt="${esc(m.alt || '')}" loading="lazy" data-lightbox>`;
  }
  return `<figure class="media media-${esc(m.type)}">${badge}${inner}${caption}</figure>`;
}

export function mediaFor(content, featureId) {
  return content.media.filter((m) => m.feature === featureId);
}
