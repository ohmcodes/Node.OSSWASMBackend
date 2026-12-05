# Merge notes: website into the backend repo (2026-12-04)

Decision: one repo. `Node.OSSWasmWebsite` was merged into this repo as `website/` and is served by the backend at `/`.

## Copied into `website/`
`content/`, `assets/`, `public/`, `screens/`, `libs/`, `functions/`, `routes/`, `test/`, `docs/` (HANDOFF, DEV_GUIDE,
USER_GUIDE, updated), `CONTRIBUTING.md`, `FEATURES.md`, `CHANGELOG.md` (updated). The old `AGENTS.md` rules and
`README.md` are folded into `docs/website.md`.

## Changed while copying
- Paths resolve from the website folder (`libs/paths.js`); the build writes `website/dist`; `.env` is the backend's.
- Header, footer and home page: **Developer login** / **Register as a developer** links to `/portal/#/login` and `/portal/#/signup`, a hosted-accounts band, a "Hosted mode and developer portal" feature card (`built`).
- css/js links carry a content hash. The link checker skips `/portal/` and `/admin/` (served by the backend).
- Tests: the trace test scans `website/` plus the new backend docs/route, and checks only commits that touch those paths.
- npm scripts renamed `site:build`, `site:links`, `site:test`, `site:sync`; `marked` added as a devDependency.

## Left behind in the old repo (not carried over)
`Dockerfile`, `docker-compose.yaml`, `.dockerignore`, `src/server.js` (static server), `deploy/` (GitHub Pages workflow and
hosting notes), `package.json` / lock, `LICENSE` (same MIT as this repo), `.gitignore`, `.env.example` (`SITE_BASE` /
`SITE_URL` still work for the build; `PROJECTS_ROOT` is read from the backend `.env`), `README.md`, `AGENTS.md`, `dist/`, `node_modules/`.
Nothing in the old folder was modified or deleted.

## What the owner should do
1. Review and commit in this repo (`website/`, `src/routes/site.ts`, `test/site.test.ts`, docs, `package*.json`, Dockerfile).
2. Archive `ohmcodes/Node.OSSWasmWebsite` on GitHub with a README pointer to this repo. Its content is maintained here from now on.
3. Redeploy the backend image. Hosted mode shows the site at `https://ossb.ohmcodes.com/` automatically; set `LANDING_ENABLED=false` to hide it.
   Optionally add build arg `SITE_URL=https://ossb.ohmcodes.com` for canonical links and the sitemap.
4. Rebuild is needed on every content change (the site is built into the image).

## Checked before deleting the old repo (2026-12-04)
- The merge is a **copy**, not a link: no submodule, nothing references `Node.OSSWasmWebsite` any more.
- The copy includes the old repo's last commit (`35edfdf`, donate icon links; the donate lines in `libs/layout.js` are identical).
- Files that differ from the old repo are the intended edits listed above (paths, landing links, hashed assets, tests, docs).
- Only the old repo's **git history** (commits) is not carried over. GitHub Pages was not live (`ohmcodes.github.io/Node.OSSWasmWebsite` returned 404).
- Archiving keeps that history; deleting is safe for the content.
