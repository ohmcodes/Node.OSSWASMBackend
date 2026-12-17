All notable changes to this website. Format: newest first. The backend, plugin and sample changelogs are pulled in by `npm run site:sync`.

## Unreleased

- Contact us, Terms of service and Privacy policy pages (`content/pages/`), linked in the footer and on the portal sign-up form.
- Discord link (header and footer) and a **Send feedback** link that opens a prefilled GitHub issue.

## 0.2.0 - 2026-12-04

- The website moved into the backend repo (`website/`) and is served by the backend at `/` (`LANDING_ENABLED`). Its own server, Dockerfile, compose file and Pages workflow are gone.
- **Developer login** and **Register as a developer** links in the header, the footer and the home page (to the developer portal), with a note that accounts need operator approval. New "Hosted mode and developer portal" feature card.
- css/js links carry a content hash; npm scripts are `site:build`, `site:links`, `site:test`, `site:sync`.

## 0.1.1 - 2026-12-03

- Donate links (Buy Me a Coffee, PayPal, Patreon) as icon buttons in the header and the footer. Edit them in `content/site.json` (`donate`).

## 0.1.0 - 2026-12-03

- First version of the site: home, features, downloads, tutorials, changelog and contribute pages.
- Light and dark mode with a header toggle, plus an accent colour dropdown (cyan, violet, green, amber, rose). Choices are remembered.
- Static build (`npm run build`) into `dist/`, with an optional dependency-free server (`npm start`) and a Docker image.
- `npm run sync` copies guides, changelogs and versions from the project repos.
- CONTRIBUTING.md, developer and editing guides, hand-off notes.
- Tests for the build, internal links and content rules.
