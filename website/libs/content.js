// Loads everything from content/ so screens only deal with plain data.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { at } from './paths.js';
import { parseFrontMatter, renderMarkdown } from './html.js';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

export function loadContent(root = at('content')) {
  const site = readJson(join(root, 'site.json'));
  const features = readJson(join(root, 'features.json'));
  const downloads = readJson(join(root, 'downloads.json'));
  const media = readJson(join(root, 'media.json'));

  const tutorials = existsSync(join(root, 'tutorials'))
    ? readdirSync(join(root, 'tutorials'))
        .filter((f) => f.endsWith('.md'))
        .map((file) => {
          const { data, body } = parseFrontMatter(readFileSync(join(root, 'tutorials', file), 'utf8'));
          return {
            slug: file.replace(/\.md$/, '').replace(/^\d+-/, ''),
            order: Number(data.order ?? file.slice(0, 2)),
            title: data.title || file,
            project: data.project || '',
            source: data.source || '',
            html: renderMarkdown(body),
          };
        })
        .sort((a, b) => a.order - b.order)
    : [];

  const changelogs = existsSync(join(root, 'changelog'))
    ? readdirSync(join(root, 'changelog'))
        .filter((f) => f.endsWith('.md'))
        .map((file) => {
          const { data, body } = parseFrontMatter(readFileSync(join(root, 'changelog', file), 'utf8'));
          return { id: file.replace(/\.md$/, ''), title: data.title || file, html: renderMarkdown(body) };
        })
    : [];

  return { site, features, downloads, media, tutorials, changelogs };
}
