import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { buildServer } from "@/lib/mcp";

const PORTS = [process.env.PORT || "3000"];
const HOSTS = ["localhost", "127.0.0.1", "[::1]"].flatMap((h) => PORTS.map((p) => `${h}:${p}`));

// Stateless Streamable HTTP: a fresh server + transport per request. Only local hosts/origins (blocks DNS rebinding).
async function handle(req: Request) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, enableJsonResponse: true,
    enableDnsRebindingProtection: true, allowedHosts: HOSTS, allowedOrigins: HOSTS.map((h) => `http://${h}`),
  });
  await buildServer().connect(transport);
  return transport.handleRequest(req);
}

export { handle as GET, handle as POST, handle as DELETE };
