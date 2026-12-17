// Page shell: header (nav, mode toggle, accent dropdown), main, footer.
import { esc } from './html.js';

export const ACCENTS = [
  { id: 'cyan', label: 'Cyan' },
  { id: 'violet', label: 'Violet' },
  { id: 'green', label: 'Green' },
  { id: 'amber', label: 'Amber' },
  { id: 'rose', label: 'Rose' },
];

// Simple monochrome glyphs for the donate links (keyed by `icon` in content/site.json).
const DONATE_ICONS = {
  coffee: '<path d="M4 8h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8zM17 9h1.500a2.5 2.5 0 0 1 0 5H17M8 3v2.500M12 3v2.500M5 21h11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  paypal: '<path d="M7 21 9.5 5H15a4 4 0 0 1 0 8h-4.500M5 21l.8-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  patreon: '<circle cx="15" cy="9.5" r="5.5" fill="currentColor"/><rect x="3" y="3" width="3.5" height="18" rx="1" fill="currentColor"/>',
  heart: '<path d="M12 21s-7.5-4.6-9.6-9.200C.9 8.4 2.7 5 6 5c2 0 3.2 1 4 2.200h4C14.8 6 16 5 18 5c3.3 0 5.1 3.4 3.6 6.800C19.5 16.4 12 21 12 21z" fill="currentColor"/>',
};
const donateIcon = (name) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">${DONATE_ICONS[name] || DONATE_ICONS.heart}</svg>`;

export const NAV = [
  { id: 'features', label: 'Features', href: '/features/' },
  { id: 'downloads', label: 'Downloads', href: '/downloads/' },
  { id: 'tutorials', label: 'Tutorials', href: '/tutorials/' },
  { id: 'changelog', label: 'Changelog', href: '/changelog/' },
  { id: 'contribute', label: 'Contribute', href: '/contribute/' },
];

// Developer account links. The portal lives on the same host, at /portal/ (hash routes of its single page).
export const PORTAL = { login: '/portal/#/login', signup: '/portal/#/signup' };

export function layout({ ctx, page, title, description, body }) {
  const { base, site, siteUrl } = ctx;
  const asset = ctx.asset || ((p) => `${base}${p}`);
  const donate = site.donate || [];
  const fullTitle = page === 'home' ? `${site.name} - ${site.tagline}` : `${title} - ${site.name}`;
  const desc = description || site.description;
  const nav = NAV.map(
    (n) =>
      `<a href="${base}${n.href}"${n.id === page ? ' aria-current="page"' : ''}>${esc(n.label)}</a>`,
  ).join('');
  const accents = ACCENTS.map(
    (a) =>
      `<button type="button" class="accent-option" data-accent="${a.id}" aria-label="${a.label} accent"><span class="swatch swatch-${a.id}"></span>${a.label}</button>`,
  ).join('');

  return `<!doctype html>
<html lang="en" data-theme="auto" data-accent="cyan">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="color-scheme" content="dark light">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:type" content="website">
${siteUrl ? `<link rel="canonical" href="${esc(siteUrl + base + (ctx.path || '/'))}">` : ''}
<link rel="icon" href="${base}/favicon.svg" type="image/svg+xml">
<script src="${asset('/js/theme.js')}"></script>
<link rel="stylesheet" href="${asset('/css/site.css')}">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
  <div class="wrap bar">
    <a class="brand" href="${base}/"><span class="brand-mark" aria-hidden="true"></span>${esc(site.name)}</a>
    <nav class="nav" aria-label="Main">${nav}</nav>
    <div class="tools">
      <a class="nav-link" href="${PORTAL.login}">Developer login</a>
      <a class="btn btn-primary btn-sm" href="${PORTAL.signup}">Register as a developer</a>
      ${donate.map((d) => `<a class="icon-btn donate-btn" href="${esc(d.href)}" target="_blank" rel="noopener noreferrer" aria-label="Donate: ${esc(d.label)}" title="${esc(d.label)}">${donateIcon(d.icon)}</a>`).join('')}
      <details class="menu">
        <summary aria-label="Accent colour"><span class="swatch swatch-current"></span><span class="menu-label">Accent</span></summary>
        <div class="menu-panel">${accents}</div>
      </details>
      <button type="button" class="icon-btn" id="mode-toggle" aria-label="Toggle light and dark mode" title="Toggle light/dark">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path class="i-moon" d="M21 13.5A9 9 0 1 1 10.5 3a7 7 0 0 0 10.5 10.5z" fill="currentColor"/><g class="i-sun" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></g></svg>
      </button>
      <a class="icon-btn" href="${esc(site.discord)}" aria-label="Discord" title="Discord" target="_blank" rel="noopener noreferrer"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M4 5h16v11H10l-5 4v-4H4z"/></svg></a>
      <a class="icon-btn gh" href="${esc(site.githubOrg)}" aria-label="GitHub" rel="noopener"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.59.23 2.76.11 3.05.74.81 1.18 1.83 1.18 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z"/></svg></a>
    </div>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="site-footer">
  <div class="wrap foot">
    <div><strong>${esc(site.name)}</strong><p class="muted">${esc(site.footerNote)}</p></div>
    <div class="foot-links">
      ${NAV.map((n) => `<a href="${base}${n.href}">${esc(n.label)}</a>`).join('')}
      <a href="${PORTAL.login}">Developer login</a>
      <a href="${PORTAL.signup}">Register as a developer</a>
      <a href="${esc(site.githubOrg)}" rel="noopener">GitHub</a>
      <a href="${esc(site.discord)}" target="_blank" rel="noopener noreferrer">Discord</a>
      <a href="${esc(site.feedback)}" target="_blank" rel="noopener noreferrer">Send feedback</a>
      <a href="${base}/contact/">Contact us</a>
      <a href="${base}/terms/">Terms of service</a>
      <a href="${base}/privacy/">Privacy policy</a>
    </div>
    <div class="foot-links donate-links"><span class="muted">Support the project:</span>${donate.map((d) => `<a class="icon-btn donate-btn" href="${esc(d.href)}" target="_blank" rel="noopener noreferrer" aria-label="Donate: ${esc(d.label)}" title="${esc(d.label)}">${donateIcon(d.icon)}</a>`).join('')}</div>
  </div>
</footer>
<script src="${asset('/js/site.js')}" defer></script>
</body>
</html>
`;
}
