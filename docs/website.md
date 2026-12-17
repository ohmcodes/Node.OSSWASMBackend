# Website (home page of the backend)

The project website (landing page, features, downloads, tutorials, changelog, contribute) lives in `website/` and is
served by the backend at `/`. It was a separate repo (`Node.OSSWasmWebsite`); see [MERGE-NOTES.md](MERGE-NOTES.md).

## What is served where

| URL | What | Controlled by |
|---|---|---|
| `/` and clean page URLs (`/features/`, `/tutorials/...`) | the website (`website/dist`) | `LANDING_ENABLED` |
| `/portal/` | developer portal (login and registration: `/portal/#/login`, `/portal/#/signup`) | always (hosted mode needed to sign up) |
| `/admin/` | operator dashboard. **Not linked from the website.** | `ADMIN_KEY` |
| `/v1/*`, `/health`, `/udp`, `/g/*` | API, health, relay | always. The site never answers these. |

`LANDING_ENABLED` defaults to `true` in hosted mode and `false` in self-host mode. When it is off, nothing of the site
is served and `/` behaves as before (404). If `website/dist` is missing (nobody ran `npm run site:build`), the backend
logs a warning and serves no site.

The header, footer and home page link **Developer login** and **Register as a developer** to the portal and say that
hosted accounts need operator approval. Those links are meant for a hosted backend. On a self-host backend with the home
page switched on, the portal page itself explains that developer accounts are not offered there.

## Serving rules (`src/routes/site.ts`)
- CSP `default-src 'self'` with no inline script or style, `nosniff`, `no-referrer`, `X-Frame-Options: DENY`.
- HTML `no-cache` with ETag; css/js referenced with `?v=<content hash>` get `public, max-age=31536000, immutable`;
  other files `max-age=3600`.
- `/features` redirects to `/features/`. Unknown paths answer `404.html` with status 404. No directory listings,
  dot-files and `..` are refused, only known file types are served. `GET`/`HEAD` only.

## Build, edit, test

| Command (backend repo root) | Purpose |
|---|---|
| `npm run site:build` | `website/content` -> `website/dist` (also part of `npm run build` and the Docker build stage) |
| `npm run site:links` | check internal links in `website/dist` (links to `/portal/` and `/admin/` are served by the backend and skipped) |
| `npm run site:test` | website tests (node:test): pages, theme controls, links, no inline script/style, no vendor traces |
| `npm test` | backend tests (vitest, includes `test/site.test.ts` for the route) and then the website tests |
| `npm run site:sync` | **dev only.** Copies guides, changelogs and versions from the project repos (`PROJECTS_ROOT` in `.env`, default: the folder above this repo). Not used in Docker. |

To look at it: `npm run site:build`, then `LANDING_ENABLED=true npm run dev` (PowerShell: `$env:LANDING_ENABLED='true'; npm run dev`) and open `http://localhost:3000/`.

Contact, terms and privacy text is in `website/content/pages/`; keep the privacy policy true when stored data changes.
Discord and feedback links are `discord` and `feedback` in `site.json`; the issue template is `.github/ISSUE_TEMPLATE/feedback.md`.

Edit text and data in `website/content/` (`site.json`, `features.json`, `downloads.json`, `media.json`, tutorials and
changelog markdown); the full editing guide is `website/docs/USER_GUIDE.md`, the design reasoning `website/docs/DEV_GUIDE.md`,
the status `website/docs/HANDOFF.md`. Feature status is `verified` only when it was run end to end, otherwise `built` or `planned`.

## Rules that stay in force
- Design: colours only through the CSS tokens at the top of `website/public/css/site.css` (dark default, light mode, 5 accents).
  No external fonts, scripts, trackers or CDNs. Check light and dark and two accents after a visual change.
- No tool or vendor names, no generated-by notes and no co-author trailers for tools in website files, docs, comments or
  commits that touch them. `website/test/no-traces.test.js` enforces it.
- The only website dependency is `marked`, a devDependency (build time only). The runtime image contains `website/dist` only.
  Ask before adding another package.

## Docker
The Dockerfile build stage copies `website/`, runs `node website/functions/build.js` and the runtime stage copies only
`website/dist`. Optional build argument `SITE_URL=https://your.domain` adds canonical links and `sitemap.xml`.
(Without it the site has no canonical links; `PUBLIC_URL` is a runtime variable and is not visible at build time.)
