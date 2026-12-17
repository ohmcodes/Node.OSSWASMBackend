// Route table: output path (inside dist/) -> screen renderer.
import { home } from '../screens/home.js';
import { features } from '../screens/features.js';
import { downloads } from '../screens/downloads.js';
import { tutorialsIndex, tutorialPage } from '../screens/tutorials.js';
import { changelog } from '../screens/changelog.js';
import { contribute, notFound } from '../screens/contribute.js';
import { TEXT_PAGES, textPage } from '../screens/legal.js';

export function routes(content) {
  return [
    { path: '/', file: 'index.html', render: home },
    { path: '/features/', file: 'features/index.html', render: features },
    { path: '/downloads/', file: 'downloads/index.html', render: downloads },
    { path: '/tutorials/', file: 'tutorials/index.html', render: tutorialsIndex },
    ...content.tutorials.map((t) => ({
      path: `/tutorials/${t.slug}/`,
      file: `tutorials/${t.slug}/index.html`,
      render: (ctx) => tutorialPage(ctx, t),
    })),
    { path: '/changelog/', file: 'changelog/index.html', render: changelog },
    { path: '/contribute/', file: 'contribute/index.html', render: contribute },
    ...TEXT_PAGES.map((p) => ({ path: `/${p.id}/`, file: `${p.id}/index.html`, render: (ctx) => textPage(ctx, p) })),
    { path: '/404.html', file: '404.html', render: notFound, hidden: true },
  ];
}
