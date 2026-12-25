import { createKedaDoApp } from './app.js';
import { D1DbAdapter, ensureSchema, type D1DatabaseLike } from './db/adapter.js';
import { KedaDoRepository } from './db/repository.js';

export interface WorkerEnv {
  DB: D1DatabaseLike;
  KEDADO_API_KEY: string;
  KEDADO_DEFAULT_TZ_OFFSET_MINUTES?: string;
  KEDADO_DAY_ROLLOVER_HOUR?: string;
  KEDADO_ALLOWED_ORIGINS?: string;
  /** 默认建议通过 `wrangler d1 migrations apply` 建表；仅在显式设为 "true" 时才在冷启动自动建表 */
  KEDADO_AUTO_MIGRATE?: string;
}

let schemaPromise: Promise<void> | null = null;

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const adapter = new D1DbAdapter(env.DB);
    if (env.KEDADO_AUTO_MIGRATE === 'true') {
      if (!schemaPromise) {
        schemaPromise = ensureSchema(adapter).catch((err) => {
          schemaPromise = null;
          throw err;
        });
      }
      await schemaPromise;
    }

    const repo = new KedaDoRepository(adapter, {
      defaultTzOffsetMinutes: Number(env.KEDADO_DEFAULT_TZ_OFFSET_MINUTES ?? 480),
      dayRolloverHour: Number(env.KEDADO_DAY_ROLLOVER_HOUR ?? 0),
    });

    const allowedOrigins = (env.KEDADO_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const app = createKedaDoApp({
      repo,
      apiKey: env.KEDADO_API_KEY,
      allowedOrigins,
    });

    return app.fetch(request);
  },
};
