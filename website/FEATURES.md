# Features

What this site does, and the project features it showcases (kept in step with `content/features.json`).

## Website

- Pages: home, features, downloads, tutorials (one page per guide), changelog, contribute, contact, terms, privacy, 404.
- Discord link and a feedback link that opens a prefilled GitHub issue.
- Theme: light and dark mode (follows the system until you choose), accent dropdown, saved in the browser.
- Content-driven: edit `content/*.json` and markdown, rebuild, done.
- Media: screenshots with lightbox, local video, privacy-friendly embeds.
- Sync: `npm run site:sync` pulls guides, changelogs and versions from the project repos.
- Output: plain static HTML in `website/dist/`, served by the backend at `/` when `LANDING_ENABLED=true`.
- Developer links: header and home page link to the developer portal (`/portal/`) for login and registration.
- Accessible and light: keyboard friendly, reduced-motion aware, no external fonts, scripts, or trackers.

## Project features shown on the site

| Feature | Status |
|---|---|
| Server list and join tickets | verified |
| Guest login | verified |
| itch.io login | built, not tested against real itch.io |
| Built-in WebSocket to UDP relay | built, not yet tried with a real browser and server |
| Leaderboards | verified |
| Cloud saves | verified |
| Achievements | built, not fully tested end to end |
| Blueprint nodes and premade menus | built, not yet opened in the editor |
| Works in the browser (fetch bridge) | verified |
| Self-hosted, one container | built, Docker image not yet built |
| Hosted mode and developer portal | built, API verified live, portal page not fully tested |
