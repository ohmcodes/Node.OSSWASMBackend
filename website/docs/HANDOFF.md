# Hand-off: OSS WASM website

Plan, context and status so a person or another assistant can continue without the original conversation.
Last updated: 2026-12-04 (merged into the backend repo).

## Purpose
Public landing page and docs hub for the OSS WASM project (self-hostable online services for UE 5.9 web games):
what it is, features with screenshots and videos, tutorials, changelog, a downloads page for the four parts
(relay/backend, plugin, sample dedicated server, sample client) and CONTRIBUTING.md. It must stay in sync with the
project whenever features or changelogs change. It also leads developers to the developer portal (`/portal/`).

## Where it lives now
Folder `website/` of the backend repo (`Node.OSSWASMBackend`). The former repo `Node.OSSWasmWebsite` is archived; this
copy is the maintained one. How to build, test, sync and what is served where: `docs/website.md` (repo root).

## Decisions made with the maintainer
- Stack: Node build script generates static HTML into `website/dist/`; the backend serves it at `/`.
- Design: futuristic, elegant, simple; light/dark mode; accent colour dropdown (cyan, violet, green, amber, rose).
- All text in `content/`; guides, changelogs and versions come from the project repos via `npm run site:sync`.
- No tool or vendor traces anywhere (enforced by `test/no-traces.test.js`).
- The maintainer does the final review and testing. No extra review passes with a stronger model unless asked.
- Commits: author `ohmcodes <ohmcodes@gmail.com>`, trailer `Co-authored-by: Mark-Oasan <markoasan@gmail.com>`.

## Status
- [x] Build pipeline, pages (home, features, downloads, tutorials x8, changelog, contribute, 404), theme system, lightbox
- [x] Developer login / register links (header, footer, home), hosted-mode note, feature card
- [x] Served by the backend with strict headers; tests in `test/site.test.ts` and `website/test/`
- [ ] Real screenshots and videos (placeholders in `content/media.json`)
- [ ] Docker image build not run on the maintainer's PC
- [ ] Download buttons link to the GitHub repos; no releases yet
- [ ] Guide images using relative paths are not copied to the site
- [ ] Final review and visual check on real devices by the maintainer

## Commands (run in the backend repo root)
`npm run site:build` · `npm run site:links` · `npm run site:test` · `npm run site:sync` · `npm test` (backend + website).

## File map
`content/` data and text · `screens/` page templates · `libs/` helpers · `functions/` build, sync, link check ·
`routes/pages.js` page list · `public/` css/js/favicon · `assets/` media · `test/` tests · `docs/` guides.

## Keeping in sync (the standing rule)
Feature or changelog change in any project repo -> `npm run site:sync` -> review diff -> update `content/features.json`,
`FEATURES.md`, media, `CHANGELOG.md` -> `npm run site:build` -> `npm test`.
