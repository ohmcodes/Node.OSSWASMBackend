/**
 * Logger settings. Credentials never reach the log: headers that carry them are redacted, and request lines are
 * logged without the query string (an OAuth code or any key put in a URL by mistake stays out of the log).
 */
export const REDACTED_HEADERS = [
  "authorization",
  "cookie",
  "x-server-key",
  "x-server-token",
  "x-dev-key",
  "x-install-secret",
  "x-admin-key",
];

export function loggerOptions(level: string) {
  return {
    level,
    redact: {
      paths: REDACTED_HEADERS.flatMap((h) => [`req.headers["${h}"]`, `headers["${h}"]`]),
      censor: "[redacted]",
    },
    serializers: {
      req(request: { method?: string; url?: string; hostname?: string; ip?: string; socket?: { remoteAddress?: string } }) {
        return {
          method: request.method,
          url: (request.url ?? "").split("?")[0],
          hostname: request.hostname,
          remoteAddress: request.ip ?? request.socket?.remoteAddress,
        };
      },
    },
  };
}
