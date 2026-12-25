import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BatchStatementResult, DbAdapter, SqlParam, SqlStatement } from './adapter.js';
import { ensureSchema } from './adapter.js';

/**
 * Node.js 24 原生内置 SQLite 适配器（零 C++ 编译依赖，开启 WAL 模式），
 * 用于 Docker 自托管及本地开发/测试。
 */
export class NodeSqliteAdapter implements DbAdapter {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      const dir = path.dirname(dbPath);
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params) as T[];
  }

  async get<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T | null> {
    const stmt = this.db.prepare(sql);
    const row = stmt.get(...params) as T | undefined;
    return row ?? null;
  }

  async run(sql: string, params: SqlParam[] = []): Promise<void> {
    const stmt = this.db.prepare(sql);
    stmt.run(...params);
  }

  async batch(statements: SqlStatement[]): Promise<BatchStatementResult[]> {
    if (statements.length === 0) return [];
    const results: BatchStatementResult[] = [];
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const s of statements) {
        const stmt = this.db.prepare(s.sql);
        const res = stmt.run(...(s.params ?? []));
        results.push({ changes: Number(res.changes ?? 0) });
      }
      this.db.exec('COMMIT;');
      return results;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  close(): void {
    this.db.close();
  }
}

export async function createNodeSqliteDb(dbPath: string): Promise<NodeSqliteAdapter> {
  const adapter = new NodeSqliteAdapter(dbPath);
  await ensureSchema(adapter);
  return adapter;
}
