export type Mode = "http" | "stdio" | "openapi";
export function template(mode: Mode, url: string, script?: string | null) {
  const key = "YOUR_KEDADO_API_KEY";
  const headers = { Authorization: "Bearer " + key };
  if (mode === "openapi") return { url: url + "/api/v1/openapi.json", headers };
  const kedado =
    mode === "http"
      ? { url: url + "/mcp", headers }
      : {
          command: script ? "node" : "kedado-mcp",
          args: script ? [script] : [],
          env: { KEDADO_SERVER_URL: url, KEDADO_API_KEY: key },
        };
  return { mcpServers: { kedado } };
}
export function clientFormat(client: string) {
  return client === "Codex"
    ? "TOML · Streamable HTTP"
    : client === "Claude Desktop"
      ? "JSON · stdio"
      : "JSON · Streamable HTTP";
}
export function diff(before: unknown, after: unknown, client = "") {
  const toml = client === "Codex";
  const lines = (v: unknown, sign: string) =>
    (toml && typeof v === "string" ? v.trimEnd() : JSON.stringify(v, null, 2))
      .split("\n")
      .map((x) => sign + " " + x);
  return [
    toml ? "@@ mcp_servers.kedado @@" : "@@ mcpServers.kedado @@",
    ...(before === null ? [] : lines(before, "-")),
    ...lines(after, "+"),
  ].join("\n");
}
