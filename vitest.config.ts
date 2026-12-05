import { defineConfig } from "vitest/config";

// Backend tests only. The website tests (website/test/*.test.js) use node:test and run via `npm run site:test`.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
