import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { loggerOptions } from "./logging.js";

const config = loadConfig();
const app = await buildApp(config, { logger: loggerOptions(process.env.LOG_LEVEL ?? "info") });

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: config.host, port: config.port });
app.log.info({ allowedOrigins: config.allowedOrigins, database: config.databasePath }, "OSSWASM backend ready");
