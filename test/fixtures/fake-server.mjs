// Stands in for a packaged dedicated server in the runner test: registers like the plugin does, then heartbeats.
const arg = (name) => process.argv.find((a) => a.startsWith(`-${name}=`))?.slice(name.length + 2) ?? "";

import { appendFileSync } from "node:fs";

appendFileSync(arg("ABSLOG"), `args ${process.argv.slice(2).join(" | ")}\nfake server up\nLogin request: ?Name=x?WasmOssTicket=secret.ticket.value\n`);
const base = arg("WasmOssBackendUrl");
const headers = { "content-type": "application/json", "x-game-id": arg("WasmOssGameId") };
const response = await fetch(`${base}/v1/servers/register`, {
  method: "POST",
  headers: { ...headers, "x-server-key": process.env.OSSWASM_SERVER_KEY },
  body: JSON.stringify({ name: arg("WasmOssServerName"), version: "1.0", connectUrl: arg("WasmOssPublicAddress"), maxPlayers: 4 }),
});
if (!response.ok) process.exit(1);
const { serverId, serverToken } = await response.json();
setInterval(() => {
  void fetch(`${base}/v1/servers/${serverId}/heartbeat`, { method: "POST", headers: { ...headers, "x-server-token": serverToken }, body: "{}" });
}, 200);
