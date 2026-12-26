import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { clientFormat, diff, template, type Mode } from "./mcp";
type Client = {
  name: string;
  path: string;
  available: boolean;
  exists: boolean;
};
type Preview = { client: string; url: string; before: unknown; after: unknown };
export function McpCenter({ url }: { url: string }) {
  const [mode, choose] = useState<Mode>("http"),
    [client, select] = useState(""),
    [info, setInfo] = useState<{ clients: Client[]; bridge: string | null }>(),
    [plan, setPlan] = useState<Preview>(),
    [notice, report] = useState(""),
    [busy, setBusy] = useState(false);
  function detect() {
    return invoke<NonNullable<typeof info>>("mcp_clients").then(setInfo);
  }
  useEffect(() => {
    detect().catch((e) => report(String(e)));
  }, []);
  async function run(job: () => Promise<string>) {
    setBusy(true);
    report("");
    try {
      report(await job());
    } catch (e) {
      report(String(e));
    } finally {
      setBusy(false);
    }
  }
  const active = info?.clients.find((c) => c.name === client);
  return (
    <section className="mcp">
      <h3>AI / MCP 联动</h3>
      {!url ? (
        <small>请先保存云端同步地址与 API Key。</small>
      ) : (
        <>
          <small>已保存的服务 · {url}</small>
          <label>
            配置模板
            <select
              value={mode}
              onChange={(e) => choose(e.target.value as Mode)}
              disabled={busy}
            >
              <option value="http">Streamable HTTP</option>
              <option value="stdio">stdio Bridge</option>
              <option value="openapi">OpenAPI</option>
            </select>
          </label>
          <pre>
            {JSON.stringify(template(mode, url, info?.bridge), null, 2)}
          </pre>
          {(mode === "stdio" || client === "Claude Desktop") && (
            <small>
              stdio 使用 @kedado/mcp-stdio-bridge。
              {info?.bridge
                ? "请确保客户端能运行 Node.js。"
                : "请先安装该包，并确保客户端能找到 kedado-mcp 命令。"}
            </small>
          )}
          <button
            disabled={busy}
            className="active"
            onClick={() =>
              run(async () => {
                await invoke("mcp_copy", { mode, url });
                return "含密钥配置已复制，请注意剪贴板隐私。";
              })
            }
          >
            复制含密钥配置
          </button>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                const r = await invoke<{
                  ms: number;
                  protocol: string;
                  tools: number;
                }>("mcp_diagnose");
                return (
                  "连接正常 · " +
                  r.ms +
                  " ms · 协议 " +
                  r.protocol +
                  " · " +
                  r.tools +
                  " 个工具"
                );
              })
            }
          >
            连通性诊断
          </button>
          <hr />
          <b>写入本机客户端</b>
          <label>
            客户端（自动匹配传输方式）
            <select
              disabled={busy}
              value={client}
              onChange={(e) => {
                select(e.target.value);
                setPlan(undefined);
                report("");
              }}
            >
              <option value="">选择客户端</option>
              {info?.clients.map((c) => (
                <option key={c.name} value={c.name} disabled={!c.available}>
                  {c.name} · {clientFormat(c.name)} ·{" "}
                  {!c.available
                    ? "目录不可用"
                    : c.exists
                      ? "已检测"
                      : "可新建配置"}
                </option>
              ))}
            </select>
          </label>
          {active && <small>{active.path}</small>}
          {client === "Antigravity" && (
            <small>
              请核对客户端显示的配置路径。部分新版使用
              ~/.gemini/config/mcp_config.json，本工具仅写入上方白名单路径。
            </small>
          )}
          <button
            className="active"
            disabled={busy || !active?.available}
            onClick={() =>
              run(async () => {
                setPlan(undefined);
                setPlan(await invoke<Preview>("mcp_preview", { client }));
                return "";
              })
            }
          >
            预览变更
          </button>
          {plan && plan.client === client && plan.url === url && (
            <>
              <pre>{diff(plan.before, plan.after, plan.client)}</pre>
              <small>
                仅替换 kedado
                条目，旧值已隐藏。确认后将密钥明文写入此客户端配置，其他服务保留。原文件会备份到同目录，备份也可能包含密钥。
              </small>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    setPlan(undefined);
                    const r = await invoke<{ backup: string | null }>(
                      "mcp_write",
                      { client, url },
                    );
                    await detect();
                    return (
                      "已写入，请重启客户端。" +
                      (r.backup ? "备份文件 " + r.backup : "已新建配置。")
                    );
                  })
                }
              >
                确认写入
              </button>
            </>
          )}
        </>
      )}
      <output>{busy ? "正在处理…" : notice}</output>
    </section>
  );
}
