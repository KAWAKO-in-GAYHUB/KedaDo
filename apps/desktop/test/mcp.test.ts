import { it, expect } from "vitest";
import { clientFormat, diff } from "../src/mcp";

it("shows a masked TOML section without JSON quoting or escaped newlines", () => {
  const after =
    '[mcp_servers.kedado]\nurl = "https://example.test/mcp"\nhttp_headers = { Authorization = "Bearer YOUR_KEDADO_API_KEY" }\n';
  const preview = diff("# 原条目已隐藏", after, "Codex");
  expect(preview).toContain(
    '@@ mcp_servers.kedado @@\n- # 原条目已隐藏\n+ [mcp_servers.kedado]\n+ url = "https://example.test/mcp"',
  );
  expect(preview).toContain(
    '+ http_headers = { Authorization = "Bearer YOUR_KEDADO_API_KEY" }',
  );
  expect(clientFormat("Codex")).toContain("TOML");
});
it("labels all JSON clients and renders their selected transport", () => {
  expect(clientFormat("Claude Desktop")).toContain("stdio");
  for (const name of ["Windsurf", "Antigravity", "Cursor", "Claude Code"]) {
    expect(clientFormat(name)).toBe("JSON · Streamable HTTP");
    const key = ["Windsurf", "Antigravity"].includes(name)
      ? "serverUrl"
      : "url";
    const preview = diff(
      null,
      {
        [key]: "https://example.test/mcp",
        headers: { Authorization: "Bearer YOUR_KEDADO_API_KEY" },
      },
      name,
    );
    expect(preview).toContain("@@ mcpServers.kedado @@");
    expect(preview).toContain('+   "' + key + '":');
    expect(preview).not.toContain("- ");
  }
});
