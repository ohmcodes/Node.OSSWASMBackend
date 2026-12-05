// Every path the build tools use, resolved from the website folder so commands work from any cwd.
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const REPO_ROOT = resolve(SITE_ROOT, '..');
export const at = (...parts) => join(SITE_ROOT, ...parts);
export const DIST = at('dist');
