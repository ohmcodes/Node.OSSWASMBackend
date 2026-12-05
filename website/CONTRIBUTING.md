# Contributing to OSS WASM

Thank you for helping! This page teaches you how the project fits together and how to send a good change, even if this
is your first open source contribution. Questions are welcome: open an issue and ask.

## 1. What is OSS WASM?

OSS WASM is a self-hostable online service for Unreal Engine 5.9 games packaged for the web. It has four parts, each in
its own repository:

| Part | Repo | What it is |
|---|---|---|
| Relay and Backend | [Node.OSSWASMBackend](https://github.com/ohmcodes/Node.OSSWASMBackend) | Node.js and TypeScript. Server list, logins, tickets, leaderboards, saves, achievements, the WebSocket to UDP relay, the developer portal, and this website (folder `website/`, served at the home page). |
| Plugin | [UE59.Plugin.OSS.WASM](https://github.com/ohmcodes/UE59.Plugin.OSS.WASM) | Unreal C++ plugin with Blueprint nodes, widgets and the browser fetch bridge. |
| Samples | [UE59.OSSWASM_SampleBuildClientServer](https://github.com/ohmcodes/UE59.OSSWASM_SampleBuildClientServer) | Third Person sample: Wasm client and Windows dedicated server. |

Read [the architecture tutorial](/tutorials/architecture-and-crossplay/) first. It explains why browsers talk to a relay
and how PC and web players end up on the same server.

## 2. Ways to help

- **Report a bug** with the steps to reproduce, your engine version, platform (Win64, Wasm) and the log lines.
- **Improve a guide**: fix a wrong step, add a screenshot, clarify a sentence. Guides live in the plugin and backend
  repos under `docs/` and are copied to this site automatically.
- **Add screenshots or videos** for a feature (see section 6).
- **Fix an issue or add a feature**. Open an issue first for anything big so we can agree on the design.

## 3. Set up what you need

You only need to set up the part you change.

**Backend** (Node.js 22.13 or newer):

```powershell
git clone https://github.com/ohmcodes/Node.OSSWASMBackend.git
cd Node.OSSWASMBackend
npm install
npm run dev        # http://localhost:3000
npm test           # backend tests and website tests
```

**Plugin and samples**: you need Unreal Engine 5.9 and a C++ toolchain. Follow guides 02 to 04. Use the backend on
`http://localhost:3000` for local testing before anything online.

**This website** (it lives in the backend repo, folder `website/`):

```powershell
# in the backend clone, after npm install
npm run site:build                  # writes website/dist/
$env:LANDING_ENABLED='true'; npm run dev   # http://localhost:3000
npm run site:test
```

## 4. How the website is organised

All text lives in `content/`. You rarely need to touch code.

| You want to... | Edit |
|---|---|
| Change the tagline, hero text, stats | `content/site.json` |
| Add or edit a feature card | `content/features.json` (and `FEATURES.md`) |
| Change a download card or link | `content/downloads.json` |
| Add a screenshot or video | `content/media.json` and a file in `assets/` |
| Add or edit a tutorial | write it in the plugin or backend repo `docs/NN-name.md`, then run `npm run site:sync` |
| Record a change | `CHANGELOG.md` |
| Change colours or layout | `public/css/site.css` (tokens at the top) |

Code is split into small folders: `screens/` (page templates), `libs/` (helpers), `functions/` (build and sync),
`routes/` (page list), `src/` (the optional server), `test/`.

## 5. Keep the site in sync (important)

Whenever a feature, update or changelog entry is added to any of the projects:

1. Update that project's own docs and `CHANGELOG.md`.
2. In the backend repo run `npm run site:sync` (pulls guides, changelogs and versions).
3. Review `git diff`. Add or adjust the feature card in `content/features.json` and a line in `FEATURES.md`.
4. Add screenshots or video if the feature has a visible part.
5. Add an entry to `CHANGELOG.md`.
6. Run `npm run site:build` and `npm test`, then open the site and look at it.

Be honest in the **status** field of a feature card: `verified` only when it was run end to end, `built` when the code is
written but not fully tested, `planned` for ideas.

## 6. Screenshots and videos

- Screenshots: PNG or WebP, 1600 px wide at most, under 500 KB. Name them `feature-id-short-description.png` and put
  them in `assets/img/`.
- Videos: MP4 (H.264), 1080p at most, under 15 MB, or a YouTube link (use the `embed` type with a
  `youtube-nocookie.com` address). Put local files in `assets/video/`.
- Always write useful `alt` text and a one-line `caption` in `content/media.json`.
- Do not show private data, keys, tokens, real player names or real server addresses.

## 7. Making a change

1. Fork the repo and create a branch: `git switch -c fix-server-list-typo`.
2. Keep each change small and focused.
3. Commit messages: a short summary line in the imperative, for example `Fix relay limit text in guide 01`.
4. Open a pull request that says what changed and why, and how you tested it. Link the issue if there is one.
5. A maintainer reviews it. Please be patient and kind; we will be too.

## 8. Quality checklist

- `npm test` passes (backend tests, website build, links, content checks).
- Light and dark mode both look right, and so do at least two accent colours.
- The page works on a phone width and with keyboard only.
- No secrets, keys or private URLs in the change.
- Docs updated: README, CHANGELOG and FEATURES where relevant.

## 9. Code style

Plain modern JavaScript (ES modules), two spaces, single quotes, no build tools beyond Node. Prefer a few small
functions over clever code, and write a comment when the reason is not obvious. Keep dependencies to a minimum; ask
before adding one.

## 10. Licence

By contributing you agree that your work is released under the [MIT licence](https://opensource.org/license/mit) used by
the project.
