// Pulls guides, changelogs and versions from the project repos into content/.
// Usage: npm run site:sync   (dev-only; PROJECTS_ROOT in .env, defaults to the folder above this repo)
// Hand-written fields in content/*.json are never overwritten; only `version` of download items is updated.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadEnv } from '../libs/env.js';
import { PROJECTS, BLOCKED_TERMS } from '../libs/projects.js';
import { at, REPO_ROOT } from '../libs/paths.js';

loadEnv();
const root = process.env.PROJECTS_ROOT || dirname(REPO_ROOT);
if (!root || !existsSync(root)) {
  console.error('Set PROJECTS_ROOT in .env to the folder that contains the project repos.');
  process.exit(1);
}

const blocked = (text) => BLOCKED_TERMS.some((t) => text.toLowerCase().includes(t));
const git = (dir, ...args) => {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

mkdirSync(at('content/tutorials'), { recursive: true });
mkdirSync(at('content/changelog'), { recursive: true });

const report = [];
const downloads = JSON.parse(readFileSync(at('content/downloads.json'), 'utf8'));

for (const p of PROJECTS) {
  const dir = join(root, p.dir);
  if (!existsSync(dir)) {
    report.push(`skip ${p.id}: ${dir} not found`);
    continue;
  }

  // 1. Guides: docs/NN-*.md  ->  content/tutorials/NN-*.md with front matter
  const docs = join(dir, 'docs');
  if (existsSync(docs)) {
    for (const file of readdirSync(docs).filter((f) => /^\d\d-.*\.md$/.test(f))) {
      const md = readFileSync(join(docs, file), 'utf8');
      if (blocked(md)) {
        report.push(`SKIPPED ${p.id}/${file}: contains a blocked term, clean it in the source repo`);
        continue;
      }
      const title = (/^#\s+(.+)$/m.exec(md)?.[1] || file).replace(/^\d+\.?\s*/, '').trim();
      const front = `---\ntitle: ${title}\norder: ${file.slice(0, 2)}\nproject: ${p.title}\nsource: https://github.com/${p.repo}/blob/main/docs/${file}\n---\n`;
      writeFileSync(join(at('content/tutorials'), file), front + md.replace(/^#\s+.+\r?\n/, ''));
      report.push(`guide ${p.id}/${file}`);
    }
  }

  // 2. Changelog: the repo's CHANGELOG.md, else recent commit subjects
  let log;
  const changelog = join(dir, 'CHANGELOG.md');
  if (existsSync(changelog)) {
    log = readFileSync(changelog, 'utf8').replace(/^#\s+.+\r?\n/, '');
    report.push(`changelog ${p.id}: CHANGELOG.md`);
  } else {
    const lines = git(dir, 'log', '-n', '40', '--date=short', '--pretty=format:%ad|%s')
      .split('\n')
      .filter((l) => l && !blocked(l))
      .map((l) => {
        const [date, ...rest] = l.split('|');
        return `- **${date}** ${rest.join('|')}`;
      });
    log = `Recent changes (from commit history; add a CHANGELOG.md to the repo for curated notes).\n\n${lines.join('\n')}\n`;
    report.push(`changelog ${p.id}: from git log (${lines.length} commits)`);
  }
  writeFileSync(join(at('content/changelog'), `${p.id}.md`), `---\ntitle: ${p.title}\n---\n${log}`);

  // 3. Version for the download card
  let version = '';
  const pkg = join(dir, 'package.json');
  if (existsSync(pkg)) version = JSON.parse(readFileSync(pkg, 'utf8')).version || '';
  const pluginDir = join(dir, 'Plugins', 'OnlineSubsystemWASM');
  if (!version && existsSync(pluginDir)) {
    const uplugin = readdirSync(pluginDir).find((f) => f.endsWith('.uplugin'));
    if (uplugin) version = JSON.parse(readFileSync(join(pluginDir, uplugin), 'utf8')).VersionName || '';
  }
  version = git(dir, 'describe', '--tags', '--abbrev=0') || version;
  if (version) {
    for (const d of downloads) {
      if (d.id === p.downloadId || (p.id === 'sample' && d.id.startsWith('sample'))) d.version = version.replace(/^v/, '');
    }
  }
}

writeFileSync(at('content/downloads.json'), JSON.stringify(downloads, null, 2) + '\n');

// 4. Hint: new features mentioned in PROGRESS.md that the site may not list yet
const progress = join(root, 'docs', 'PROGRESS.md');
if (existsSync(progress)) {
  const features = readFileSync(at('content/features.json'), 'utf8').toLowerCase();
  const headings = [...readFileSync(progress, 'utf8').matchAll(/\*\*([A-Z]\d[^*]{0,80}?)\.?\*\*/g)].map((m) => m[1]);
  const missing = headings.filter((h) => !features.includes(h.toLowerCase().replace(/^[a-z]\d\s+/, '').split(' ')[0]));
  if (missing.length) report.push(`review for features.json / FEATURES.md: ${missing.join('; ')}`);
}

console.log(report.join('\n'));
console.log('\nNext: review `git diff`, update CHANGELOG.md and FEATURES.md, then `npm run site:build`.');
