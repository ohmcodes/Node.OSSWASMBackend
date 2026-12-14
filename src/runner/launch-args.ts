/**
 * Extra launch parameters of a managed server, as one line of text. Lives with the runner (its image holds only this
 * folder); the backend imports it to check what developers type. They reach the program as separate arguments, never
 * through a shell.
 */

export const MAX_LAUNCH_ARGS = 1000;

/** Set by the runner itself: a server with another value could not be reached or would not belong to its room. */
const RESERVED = /^-+(port|abslog|wasmossbackendurl|wasmossgameid|wasmosspublicaddress|wasmossinvitecode|wasmossrequireticket|wasmossbuildkey|wasmossserverkey|multihome)(=|$)/i;

/** What the runner puts on every managed server's command line, for display. <...> differs per runner or per room. */
export const automaticLaunchArgs = (gameId: string): string[] => [
  "-log",
  "-unattended",
  "-port=<free game port>",
  "-multihome=<runner address>",
  "-WasmOssBackendUrl=<backend address>",
  `-WasmOssGameId=${gameId}`,
  "-WasmOssPublicAddress=<runner address>:<port>",
  "-WasmOssInviteCode=<room code>",
  "-WasmOssRequireTicket",
  "-WasmOssMaxPlayers=<if the room sets one>",
  "-ABSLOG=<room log file>",
];

/** Splits on spaces; double quotes keep spaces inside one argument and are removed. */
export function splitLaunchArgs(line: string): string[] {
  return (line.match(/(?:"[^"]*"?|[^\s"])+/g) ?? []).map((part) => part.replace(/"/g, "")).filter(Boolean);
}

/** Why this line cannot be used, or "" when it can. */
export function launchArgsProblem(line: string): string {
  if (line.length > MAX_LAUNCH_ARGS) return `Launch parameters are limited to ${MAX_LAUNCH_ARGS} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(line)) return "Launch parameters must be a single line.";
  const reserved = splitLaunchArgs(line).find((a) => RESERVED.test(a));
  return reserved ? `${reserved.split("=")[0]} is set by the server runner and cannot be changed here.` : "";
}
