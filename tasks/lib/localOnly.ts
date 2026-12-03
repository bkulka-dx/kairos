// Same-machine guard for routes that handle secrets (DX tokens, private calendar URLs).
// Checks Host and Origin so other hosts on the network and DNS-rebinding pages are refused.
const PORT = process.env.PORT || "3000";
const HOSTS = ["localhost", "127.0.0.1", "[::1]"].map((h) => `${h}:${PORT}`);

export function isLocal(req: Request) {
  const host = req.headers.get("host") ?? "", origin = req.headers.get("origin");
  return HOSTS.includes(host) && (!origin || HOSTS.some((h) => origin === `http://${h}`));
}

export const localOnly = (what: string) => Response.json({ error: `${what} endpoints are only available from this machine (http://localhost).` }, { status: 403 });
