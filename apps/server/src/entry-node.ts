import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { createKedaDoApp, isInvalidApiKey } from './app.js';
import { createNodeSqliteDb } from './db/node-sqlite.js';
import { KedaDoRepository } from './db/repository.js';

/** 轻量加载根目录下 .env（无额外第三方 dotenv 依赖） */
function loadDotEnvIfPresent(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
    break;
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? '0.0.0.0';
  const apiKey = (process.env.KEDADO_API_KEY ?? '').trim();
  const dbPath = process.env.KEDADO_DB_PATH ?? './data/kedado.db';
  const defaultTzOffsetMinutes = Number(process.env.KEDADO_DEFAULT_TZ_OFFSET_MINUTES ?? 480);
  const dayRolloverHour = Number(process.env.KEDADO_DAY_ROLLOVER_HOUR ?? 0);
  const allowedOrigins = (process.env.KEDADO_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const allowInsecureKey = process.env.KEDADO_ALLOW_INSECURE_KEY === 'true';
  if (!allowInsecureKey && isInvalidApiKey(apiKey)) {
    console.error(
      '[KedaDo] Error: Refusing to start with empty or placeholder KEDADO_API_KEY. Please set a strong random secret.',
    );
    process.exit(1);
  }

  const db = await createNodeSqliteDb(dbPath);
  const repo = new KedaDoRepository(db, {
    defaultTzOffsetMinutes,
    dayRolloverHour,
  });
  const app = createKedaDoApp({ repo, apiKey, allowedOrigins, allowInsecureKey });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      console.log(
        `[KedaDo] Server listening on http://${info.address}:${info.port} (SQLite: ${dbPath})`,
      );
      console.log(`[KedaDo] MCP Endpoint: http://${info.address}:${info.port}/mcp`);
      console.log(`[KedaDo] OpenAPI Spec: http://${info.address}:${info.port}/api/v1/openapi.json`);
    },
  );

  const shutdown = () => {
    console.log('[KedaDo] Shutting down...');
    server.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[KedaDo] Fatal startup error:', err);
  process.exit(1);
});
