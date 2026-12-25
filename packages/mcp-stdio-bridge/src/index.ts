#!/usr/bin/env node
/**
 * KedaDo MCP stdio-to-HTTP Bridge
 *
 * 为仅支持本地 stdio MCP 的 AI Agent（如部分桌面端 Codex / Hermes / DeepSeek Harness 配置）
 * 提供零依赖桥接：将标准输入上的 JSON-RPC 2.0 MCP 消息转发到自托管或云端的 KedaDo /mcp 接口。
 *
 * 特性：
 * - 顺序串行处理标准输入消息，保证 initialize -> initialized -> tools/list 严格有序；
 * - 自动记录 initialize 协商结果中的 protocolVersion，在后续请求中携带 MCP-Protocol-Version 头；
 * - 兼容 MCP 2025-06-18 / 2025-11-25 传输规范：收到本地 JSON-RPC Batch 数组时自动拆分为单条 HTTP POST 转发，再合并回标准 JSON-RPC Batch 数组；
 * - 支持请求超时控制（默认 30 秒，可通过 KEDADO_MCP_TIMEOUT_MS 调整），对 HTTP 200 空响应返回标准 JSON-RPC 错误。
 */
import readline from 'node:readline';

const baseUrl = (process.env.KEDADO_SERVER_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '');
const apiKey = process.env.KEDADO_API_KEY ?? '';
const timeoutMs = Number(process.env.KEDADO_MCP_TIMEOUT_MS ?? 30_000);
const endpoint = `${baseUrl}/mcp`;

if (!apiKey) {
  process.stderr.write('[kedado-mcp] Warning: KEDADO_API_KEY is not set.\n');
}

let negotiatedProtocolVersion: string | null = null;

function writeLine(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function makeError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function recordNegotiatedVersion(respObj: unknown): void {
  if (
    respObj &&
    typeof respObj === 'object' &&
    'result' in respObj &&
    respObj.result &&
    typeof respObj.result === 'object' &&
    'protocolVersion' in respObj.result &&
    typeof (respObj.result as { protocolVersion?: unknown }).protocolVersion === 'string'
  ) {
    negotiatedProtocolVersion = (respObj.result as { protocolVersion: string }).protocolVersion;
  }
}

async function forwardSingleMessage(
  msg: Record<string, unknown>,
): Promise<unknown | null> {
  const hasId = 'id' in msg && msg.id !== undefined;
  const msgId = hasId ? ((msg.id as string | number | null) ?? null) : null;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (negotiatedProtocolVersion) {
    headers['MCP-Protocol-Version'] = negotiatedProtocolVersion;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status === 202 || res.status === 204) {
      return null;
    }

    const contentType = res.headers.get('content-type') ?? '';
    const text = await res.text();

    if (!res.ok) {
      return hasId ? makeError(msgId, -32000, `Upstream HTTP ${res.status}: ${text}`) : null;
    }

    if (contentType.includes('text/event-stream')) {
      const payloads: unknown[] = [];
      for (const chunk of text.split(/\r?\n/)) {
        if (chunk.startsWith('data:')) {
          const data = chunk.slice(5).trim();
          if (data) {
            try {
              const parsed = JSON.parse(data);
              recordNegotiatedVersion(parsed);
              payloads.push(parsed);
            } catch {
              // ignore non-json SSE lines
            }
          }
        }
      }
      if (payloads.length === 0) {
        return hasId ? makeError(msgId, -32002, 'Upstream returned empty SSE response') : null;
      }
      return payloads.length === 1 ? payloads[0] : payloads;
    }

    const trimmedBody = text.trim();
    if (!trimmedBody) {
      return hasId ? makeError(msgId, -32002, 'Upstream returned empty HTTP 200 response') : null;
    }

    try {
      const parsed = JSON.parse(trimmedBody);
      recordNegotiatedVersion(parsed);
      return parsed;
    } catch {
      return hasId
        ? makeError(msgId, -32002, 'Upstream returned malformed JSON response')
        : null;
    }
  } catch (err) {
    if (hasId) {
      const errMsg = `Bridge network error: ${err instanceof Error ? err.message : String(err)}`;
      return makeError(msgId, -32001, errMsg);
    }
    return null;
  }
}

async function handleLine(rawLine: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch {
    writeLine(makeError(null, -32700, 'Parse error: invalid JSON input'));
    return;
  }

  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      writeLine(makeError(null, -32600, 'Invalid Request: empty JSON-RPC batch'));
      return;
    }
    const responses: unknown[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        responses.push(makeError(null, -32600, 'Invalid Request'));
        continue;
      }
      const res = await forwardSingleMessage(item as Record<string, unknown>);
      if (res !== null) {
        if (Array.isArray(res)) {
          responses.push(...res);
        } else {
          responses.push(res);
        }
      }
    }
    if (responses.length > 0) {
      writeLine(responses);
    }
    return;
  }

  if (!parsed || typeof parsed !== 'object') {
    writeLine(makeError(null, -32600, 'Invalid Request'));
    return;
  }

  const res = await forwardSingleMessage(parsed as Record<string, unknown>);
  if (res !== null) {
    if (Array.isArray(res)) {
      for (const item of res) writeLine(item);
    } else {
      writeLine(res);
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

// 严格串行队列，保证协议握手与版本头顺序不乱序
let queue: Promise<void> = Promise.resolve();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue.then(() => handleLine(trimmed)).catch((err) => {
    process.stderr.write(`[kedado-mcp] Unexpected error: ${String(err)}\n`);
  });
});
