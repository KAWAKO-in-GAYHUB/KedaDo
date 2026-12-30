import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import type { Hono } from 'hono';
import { createKedaDoApp, isInvalidApiKey } from './app.js';
import { createNodeSqliteDb } from './db/node-sqlite.js';
import { KedaDoRepository } from './db/repository.js';
import { IcsFeedService } from './ics/feed.js';
import { NotificationChannelService } from './push/channels.js';
import { NodeWebPushService } from './push/node-web-push.js';
import { ReminderScheduler } from './push/scheduler.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function mountWebStaticAssets(app: Hono, webDir: string): boolean {
  const resolvedRoot = path.resolve(webDir);
  const indexHtmlPath = path.join(resolvedRoot, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    return false;
  }

  const serveFile = (absPath: string, reqPath: string): Response => {
    const ext = path.extname(absPath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
    const lowerPath = reqPath.toLowerCase();
    const isNoCache =
      lowerPath === '/' ||
      lowerPath === '/index.html' ||
      lowerPath === '/sw.js' ||
      lowerPath === '/manifest.webmanifest';
    const isImmutable = lowerPath.startsWith('/assets/');
    const cacheControl = isNoCache
      ? 'no-cache'
      : isImmutable
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=3600';

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    };
    if (lowerPath === '/sw.js') {
      headers['Service-Worker-Allowed'] = '/';
    }
    const body = fs.readFileSync(absPath);
    return new Response(body, { status: 200, headers });
  };

  app.get('*', (c) => {
    const reqPath = c.req.path;
    if (
      reqPath === '/health' ||
      reqPath === '/mcp' ||
      reqPath.startsWith('/mcp/') ||
      reqPath === '/api' ||
      reqPath.startsWith('/api/')
    ) {
      return c.json({ error: 'Not found' }, 404);
    }

    let decodedPath = reqPath;
    try {
      decodedPath = decodeURIComponent(reqPath);
    } catch {
      return c.text('Bad request', 400);
    }

    const rel = decodedPath.replace(/^\/+/, '');
    const candidate = path.resolve(resolvedRoot, rel || 'index.html');
    if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
      return c.text('Forbidden', 403);
    }

    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return serveFile(candidate, reqPath);
    }

    // 明确请求静态文件（含扩展名）但不存在时返回 404，避免误返回 index.html
    if (path.extname(decodedPath)) {
      return c.text('Not found', 404);
    }

    return serveFile(indexHtmlPath, '/index.html');
  });

  return true;
}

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
  const pushService = new NodeWebPushService(db, {
    vapidPublicKey: process.env.KEDADO_VAPID_PUBLIC_KEY,
    vapidPrivateKey: process.env.KEDADO_VAPID_PRIVATE_KEY,
    vapidSubject: process.env.KEDADO_VAPID_SUBJECT,
  });
  const channelService = new NotificationChannelService(db);
  const icsService = new IcsFeedService(db, repo, defaultTzOffsetMinutes);
  const scheduler = new ReminderScheduler(db, repo, pushService, channelService);
  scheduler.start();

  const app = createKedaDoApp({
    repo,
    db,
    pushService,
    channelService,
    icsService,
    apiKey,
    allowedOrigins,
    allowInsecureKey,
  });

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultWebDir = path.resolve(currentDir, '../../web/dist');
  const webDir = (process.env.KEDADO_WEB_DIR ?? '').trim() || defaultWebDir;
  const webMounted = mountWebStaticAssets(app, webDir);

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
      if (webMounted) {
        console.log(`[KedaDo] Web / PWA mounted from ${webDir}`);
      }
      console.log(`[KedaDo] MCP Endpoint: http://${info.address}:${info.port}/mcp`);
      console.log(`[KedaDo] OpenAPI Spec: http://${info.address}:${info.port}/api/v1/openapi.json`);
    },
  );

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('[KedaDo] Shutting down...');
    server.close();
    void scheduler.stopAndWait(3000).finally(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[KedaDo] Fatal startup error:', err);
  process.exit(1);
});
