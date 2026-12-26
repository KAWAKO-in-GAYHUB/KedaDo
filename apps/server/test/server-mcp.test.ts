import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKedaDoApp, PLACEHOLDER_API_KEY } from '../src/app.js';
import { ensureSchema, type DbAdapter, type SqlParam, type SqlStatement } from '../src/db/adapter.js';
import { createNodeSqliteDb, NodeSqliteAdapter } from '../src/db/node-sqlite.js';
import { KedaDoRepository } from '../src/db/repository.js';
import workerEntry from '../src/entry-worker.js';

const API_KEY = 'test-secret-key-strong';

describe('KedaDo Server REST API, Sync, Security & MCP Protocol E2E', () => {
  let db: NodeSqliteAdapter;
  let repo: KedaDoRepository;
  let app: ReturnType<typeof createKedaDoApp>;

  beforeEach(async () => {
    db = await createNodeSqliteDb(':memory:');
    repo = new KedaDoRepository(db, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    app = createKedaDoApp({ repo, apiKey: API_KEY });
  });

  afterEach(() => {
    db.close();
  });

  const authHeaders = {
    Authorization: `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  };

  it('enforces Bearer auth, rejects untrusted MCP Origin, validates inputs, and serves OpenAPI 3.1', async () => {
    const health = await app.request('/health');
    expect(health.status).toBe(200);

    const unauthorized = await app.request('/api/v1/todos');
    expect(unauthorized.status).toBe(401);

    const mcpUnauthorized = await app.request('/mcp', { method: 'POST', body: '{}' });
    expect(mcpUnauthorized.status).toBe(401);

    // 拒绝不可信跨站 Origin（防 DNS Rebinding）
    const mcpEvilOrigin = await app.request('/mcp', {
      method: 'POST',
      headers: {
        ...authHeaders,
        Origin: 'https://evil.example',
        Accept: 'application/json, text/event-stream',
      },
      body: '{}',
    });
    expect(mcpEvilOrigin.status).toBe(403);

    // GET /mcp 必须返回 405
    const mcpGet = await app.request('/mcp', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        Accept: 'text/event-stream',
      },
    });
    expect(mcpGet.status).toBe(405);
    expect(mcpGet.headers.get('Allow')).toContain('POST');

    // 非法日期与畸形 JSON 返回 400 而非 500
    const badDate = await app.request('/api/v1/daily-tasks', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ title: 'bad', dueDate: '2026-02-30' }),
    });
    expect(badDate.status).toBe(400);

    const malformedJson = await app.request('/api/v1/todos', {
      method: 'POST',
      headers: authHeaders,
      body: '{invalid-json',
    });
    expect(malformedJson.status).toBe(400);

    const badHorizon = await app.request('/api/v1/reminders/upcoming?horizonDays=abc', {
      headers: authHeaders,
    });
    expect(badHorizon.status).toBe(400);

    // OpenAPI 3.1 完整包含路径参数与日志接口
    const openapiRes = await app.request('/api/v1/openapi.json');
    expect(openapiRes.status).toBe(200);
    const spec = (await openapiRes.json()) as {
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };
    expect(spec.paths['/api/v1/daily-tasks/{id}/logs']).toBeDefined();
    expect(spec.components.schemas.CreateTodoRequest).toBeDefined();
  });

  it('handles full MCP Streamable HTTP lifecycle (initialize, tools/list, tools/call)', async () => {
    const mcpHeaders = {
      ...authHeaders,
      Accept: 'application/json, text/event-stream',
    };

    const initRes = await app.request('/mcp', {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest-agent', version: '1.0.0' },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe('kedado-mcp');

    const createDailyRes = await app.request('/mcp', {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'create_daily_task',
          arguments: {
            title: '晚间复盘',
            dueDate: '2026-12-22',
            reminderTime: '22:00',
            reminders: [{ triggerType: 'before_minutes', offsetValue: 10 }],
          },
        },
      }),
    });
    const createdDaily = JSON.parse(
      ((await createDailyRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { id: string };

    const completeRes = await app.request('/mcp', {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'complete_daily_task',
          arguments: { id: createdDaily.id, today: '2026-12-23' },
        },
      }),
    });
    const completed = JSON.parse(
      ((await completeRes.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0].text,
    ) as { wasOverdue: boolean; refreshedToToday: boolean; task: { state: string } };
    expect(completed.wasOverdue).toBe(true);
    expect(completed.refreshedToToday).toBe(true);
    expect(completed.task.state).toBe('due_today');
  });

  it('guarantees monotonic cursor (no same-ms loss), atomic LWW (newer wins), tombstone precedence, and low D1 query count', async () => {
    // 1. 同毫秒连续写入不漏拉（固定 Date.now）
    const origNow = Date.now;
    Date.now = () => 10_000;
    try {
      const s0 = await repo.sync({
        since: 0,
        changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
      });
      const created = await repo.createTodo({ id: 'todo-same-ms', title: '同毫秒任务' });
      const s1 = await repo.sync({
        since: s0.cursor,
        changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
      });
      expect(s1.changes.todos.map((t) => t.id)).toContain(created.id);
      expect(s1.cursor).toBeGreaterThan(s0.cursor);

      // 2. 旧编辑(12000)先上传，较新离线编辑(17000)后上传 -> 较新编辑胜出（不篡改 updated_at）
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [],
          todos: [{ ...created, title: '旧编辑', updatedAt: 12_000 }],
          specialDays: [],
        },
      });
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [],
          todos: [{ ...created, title: '较新离线编辑', updatedAt: 17_000 }],
          specialDays: [],
        },
      });
      expect((await repo.getTodo(created.id))?.title).toBe('较新离线编辑');

      // 3. 并发上传 25000 和 24000 -> 25000 原子胜出
      await Promise.all([
        repo.sync({
          since: 0,
          changes: {
            dailyTasks: [],
            dailyTaskLogs: [],
            todos: [{ ...created, title: '并发新值', updatedAt: 25_000 }],
            specialDays: [],
          },
        }),
        repo.sync({
          since: 0,
          changes: {
            dailyTasks: [],
            dailyTaskLogs: [],
            todos: [{ ...created, title: '并发旧值', updatedAt: 24_000 }],
            specialDays: [],
          },
        }),
      ]);
      expect((await repo.getTodo(created.id))?.title).toBe('并发新值');

      // 4. 删除后同时间戳旧数据再次上传 -> 墓碑胜出，绝不复活
      await repo.deleteTodo(created.id);
      const deletedRow = await db.get<{ updated_at: number }>(
        `SELECT updated_at FROM todos WHERE id = ?`,
        [created.id],
      );
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [],
          todos: [{ ...created, title: '试图复活', updatedAt: deletedRow!.updated_at, deletedAt: null }],
          specialDays: [],
        },
      });
      expect(await repo.getTodo(created.id)).toBeNull();
    } finally {
      Date.now = origNow;
    }

    // 5. 验证批量上传 24 条记录时总 DB 调用次数远低于 Cloudflare D1 50 次上限
    let callCount = 0;
    const countedDb: DbAdapter = {
      all: <T>(sql: string, params?: SqlParam[]) => {
        callCount++;
        return db.all<T>(sql, params);
      },
      get: <T>(sql: string, params?: SqlParam[]) => {
        callCount++;
        return db.get<T>(sql, params);
      },
      run: (sql: string, params?: SqlParam[]) => {
        callCount++;
        return db.run(sql, params);
      },
      batch: (stmts: SqlStatement[]) => {
        callCount++;
        return db.batch(stmts);
      },
      exec: (sql: string) => {
        callCount++;
        return db.exec(sql);
      },
    };
    const countedRepo = new KedaDoRepository(countedDb, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    await countedRepo.sync({
      since: 0,
      changes: {
        dailyTasks: [],
        dailyTaskLogs: [],
        specialDays: [],
        todos: Array.from({ length: 24 }, (_, i) => ({
          id: `batch-todo-${i}`,
          title: `批量任务 ${i}`,
          notes: '',
          dueDate: '2026-12-25',
          dueTime: null,
          isAllDay: true,
          status: 'pending' as const,
          completedAt: null,
          priority: 'none' as const,
          tags: [],
          reminders: [],
          showOnWidget: true,
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
        })),
      },
    });
    // 1(batch: inc+24) + 1(currentSeq) + 4(pull) = 6 次，远低于 D1 50 次限额！
    expect(callCount).toBeLessThanOrEqual(10);
  });

  it('guarantees atomic chunked cursor (no hole on 81-row concurrent sync), authoritative echo on rejected push, atomic REST PATCH, split-state guard, migration replay & strict validation', async () => {
    const makeTodo = (id: string, ts = 100) => ({
      id,
      title: id,
      notes: '',
      dueDate: null,
      dueTime: null,
      isAllDay: true,
      status: 'pending' as const,
      completedAt: null,
      priority: 'none' as const,
      tags: [],
      reminders: [],
      showOnWidget: true,
      createdAt: 1,
      updatedAt: ts,
      deletedAt: null,
    });

    // 1. 81 条分片写入 + 并发读取，绝无游标空洞漏拉
    const [_, firstRead] = await Promise.all([
      repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [],
          specialDays: [],
          todos: Array.from({ length: 81 }, (_, i) => makeTodo(`chunk-${i}`, 100)),
        },
      }),
      repo.sync({
        since: 0,
        changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
      }),
    ]);
    const secondRead = await repo.sync({
      since: firstRead.cursor,
      changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
    });
    const totalSeen = new Set([
      ...firstRead.changes.todos.map((t) => t.id),
      ...secondRead.changes.todos.map((t) => t.id),
    ]);
    expect(totalSeen.size).toBe(81);

    // 2. 被服务端 LWW 拒绝的旧推送必须回显服务端权威版本
    const seeded = await repo.sync({
      since: 0,
      changes: { dailyTasks: [], dailyTaskLogs: [], specialDays: [], todos: [makeTodo('auth-1', 10_000)] },
    });
    const rejected = await repo.sync({
      since: seeded.cursor,
      changes: {
        dailyTasks: [],
        dailyTaskLogs: [],
        specialDays: [],
        todos: [{ ...makeTodo('auth-1', 9_000), title: 'stale-client' }],
      },
    });
    expect(rejected.changes.todos.find((t) => t.id === 'auth-1')?.updatedAt).toBe(10_000);
    expect(rejected.changes.todos.find((t) => t.id === 'auth-1')?.title).toBe('auth-1');

    // 3. REST 并发 PATCH 不同字段互相保留，不丢更新
    await repo.createTodo({ id: 'patch-1', title: 'old', notes: 'oldnote' });
    await Promise.all([
      repo.updateTodo('patch-1', { title: 'new-title' }),
      repo.updateTodo('patch-1', { notes: 'new-notes' }),
    ]);
    const patched = await repo.getTodo('patch-1');
    expect(patched?.title).toBe('new-title');
    expect(patched?.notes).toBe('new-notes');

    // 4. 每日任务与打卡日志同步冲突防分裂（旧任务被拒时不接受旧完成日志）
    const dtBase = {
      id: 'split-d1',
      title: '防分裂',
      notes: '',
      dueDate: '2026-12-23',
      reminderTime: null,
      reminders: [],
      isArchived: false,
      sortOrder: 0,
      createdAt: 1,
      updatedAt: 150,
      deletedAt: null,
    };
    const s1 = await repo.sync({
      since: 0,
      changes: { dailyTasks: [dtBase], dailyTaskLogs: [], todos: [], specialDays: [] },
    });
    await repo.sync({
      since: s1.cursor,
      changes: {
        dailyTasks: [{ ...dtBase, dueDate: '2026-12-24', updatedAt: 120 }],
        dailyTaskLogs: [
          {
            id: 'legacy-uuid',
            taskId: 'split-d1',
            targetDate: '2026-12-23',
            completedAt: 120,
            createdAt: 120,
            updatedAt: 120,
            deletedAt: null,
          },
        ],
        todos: [],
        specialDays: [],
      },
    });
    expect((await repo.listDailyTaskLogs('split-d1')).length).toBe(0);

    // 5. 阻止跨天撤销昨天正常完成的每日任务
    const origNow = Date.now;
    try {
      Date.now = () => Date.parse('2026-12-24T08:00:00Z');
      await repo.createDailyTask({ id: 'undo-guard', title: '昨日完成', dueDate: '2026-12-24' });
      await repo.completeDailyTask('undo-guard', '2026-12-24');
      Date.now = () => Date.parse('2026-12-25T08:00:00Z');
      await expect(repo.uncompleteDailyTask('undo-guard', '2026-12-25')).rejects.toThrow();
    } finally {
      Date.now = origNow;
    }

    // 6. 正式 0001_init.sql + 0002_sync_seq.sql 增量迁移在旧库上顺序执行成功且统一日志 ID
    const migDb = new NodeSqliteAdapter(':memory:');
    try {
      const migDir = path.resolve(process.cwd(), 'apps/server/migrations');
      await migDb.exec(fs.readFileSync(path.join(migDir, '0001_init.sql'), 'utf8'));
      await migDb.run(
        `INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at) VALUES ('uuid-legacy', 't1', '2026-12-21', 1, 1, 1)`,
      );
      await migDb.exec(fs.readFileSync(path.join(migDir, '0002_sync_seq.sql'), 'utf8'));
      const upgradedLog = await migDb.get<{ id: string; sync_seq: number }>(
        `SELECT id, sync_seq FROM daily_task_logs`,
      );
      expect(upgradedLog?.id).toBe('t1:2026-12-21');
      expect(upgradedLog?.sync_seq).toBeGreaterThanOrEqual(1);
    } finally {
      migDb.close();
    }

    // 7. Workers 拒绝占位 API Key、非法枚举查询返回 400、OpenAPI 无 GenericObject
    const workerRes = await workerEntry.fetch(
      new Request('https://local.invalid/mcp', {
        headers: { Authorization: `Bearer ${PLACEHOLDER_API_KEY}` },
      }),
      {
        KEDADO_API_KEY: PLACEHOLDER_API_KEY,
        DB: {
          prepare() {
            throw new Error('unexpected ddl');
          },
          batch() {
            throw new Error('unexpected batch');
          },
          exec() {
            throw new Error('unexpected exec');
          },
        },
      },
    );
    expect(workerRes.status).toBe(500);

    const badStatus = await app.request('/api/v1/todos?status=bogus', {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(badStatus.status).toBe(400);

    const badSpecial = await app.request('/api/v1/special-days', {
      method: 'POST',
      headers: { Authorization: `Bearer ${API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '非法',
        type: 'birthday',
        calendarType: 'solar',
        originYear: 2026,
        originMonth: 2,
        originDay: 30,
      }),
    });
    expect(badSpecial.status).toBe(400);

    const specRes = await app.request('/api/v1/openapi.json');
    const specText = await specRes.text();
    expect(specText).not.toContain('GenericObject');
    expect(specText).toContain('UpdateSpecialDayRequest');
  });

  it('mcp-stdio-bridge negotiates MCP-Protocol-Version, splits batch into single HTTP requests, and reports timeout', async () => {
    const seenProtocolHeaders: Array<string | null> = [];
    const seenBodies: unknown[] = [];
    let reqCount = 0;
    const server = serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (req) => {
        reqCount++;
        seenProtocolHeaders.push(req.headers.get('mcp-protocol-version'));
        const cloned = req.clone();
        const bodyText = await cloned.text();
        try {
          seenBodies.push(JSON.parse(bodyText));
        } catch {
          seenBodies.push(bodyText);
        }
        if (reqCount === 5) {
          await new Promise((r) => setTimeout(r, 800));
        }
        return app.fetch(req);
      },
    });
    await once(server, 'listening');
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    const bridgePath = path.resolve(process.cwd(), 'packages/mcp-stdio-bridge/dist/index.js');
    const child = spawn(process.execPath, [bridgePath], {
      env: {
        ...process.env,
        KEDADO_SERVER_URL: `http://127.0.0.1:${port}`,
        KEDADO_API_KEY: API_KEY,
        KEDADO_MCP_TIMEOUT_MS: '300',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout });
    const nextLine = async () => {
      const [line] = (await once(rl, 'line')) as [string];
      return JSON.parse(line);
    };

    try {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'vitest', version: '1.0.0' },
          },
        })}\n`,
      );
      const initRes = await nextLine();
      expect(initRes.result.protocolVersion).toBeTruthy();

      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      );

      child.stdin.write(
        `${JSON.stringify([
          { jsonrpc: '2.0', id: 2, method: 'ping' },
          { jsonrpc: '2.0', id: 3, method: 'ping' },
        ])}\n`,
      );
      const batchRes = await nextLine();
      expect(Array.isArray(batchRes)).toBe(true);
      expect(batchRes).toHaveLength(2);
      expect(seenBodies.every((b) => !Array.isArray(b))).toBe(true);
      expect(seenProtocolHeaders.slice(1).every((h) => Boolean(h))).toBe(true);

      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' })}\n`);
      const timeoutRes = await nextLine();
      expect(timeoutRes.error.code).toBe(-32001);
    } finally {
      child.stdin.end();
      child.kill();
      server.close();
    }
  });

  it('prevents concurrent completeDailyTask overwrite, separates business time from skewed updatedAt, guards concurrent special-day date PATCH, and stays under D1 100-param limit', async () => {
    // 1. completeDailyTask 乐观锁：读取后若并发同步写入了更高版本，旧完成绝不覆盖或倒退版本
    const origNow = Date.now;
    try {
      Date.now = () => Date.parse('2026-12-23T02:00:00Z');
      const dt = await repo.createDailyTask({ id: 'opt-d1', title: '并发完成', dueDate: '2026-12-23' });

      let enterBatch!: () => void;
      let releaseBatch!: () => void;
      const entered = new Promise<void>((r) => {
        enterBatch = r;
      });
      const hold = new Promise<void>((r) => {
        releaseBatch = r;
      });
      let intercepted = false;
      const gatedDb: DbAdapter = {
        all: (sql, p) => db.all(sql, p),
        get: (sql, p) => db.get(sql, p),
        run: (sql, p) => db.run(sql, p),
        exec: (sql) => db.exec(sql),
        batch: async (stmts) => {
          if (!intercepted) {
            intercepted = true;
            enterBatch();
            await hold;
          }
          return db.batch(stmts);
        },
      };
      const pausedRepo = new KedaDoRepository(gatedDb, {
        defaultTzOffsetMinutes: 480,
        dayRolloverHour: 0,
      });

      const pendingComplete = pausedRepo.completeDailyTask('opt-d1');
      await entered;
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [{ ...dt, dueDate: '2027-01-15', updatedAt: dt.updatedAt + 1000 }],
          dailyTaskLogs: [],
          todos: [],
          specialDays: [],
        },
      });
      releaseBatch();
      await expect(pendingComplete).rejects.toThrow();
      const after = await repo.getDailyTask('opt-d1');
      expect(after?.dueDate).toBe('2027-01-15');
      expect(after?.updatedAt).toBe(dt.updatedAt + 1000);
      expect((await repo.listDailyTaskLogs('opt-d1')).length).toBe(0);

      // 2. 时钟超前 2 天的任务在真实业务日 12-25 完成并立刻撤销：completedAt 与 today 使用真实时钟
      Date.now = () => Date.parse('2026-12-25T08:00:00Z');
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [
            {
              ...dt,
              id: 'skew-d1',
              dueDate: '2026-12-25',
              updatedAt: Date.parse('2026-12-27T08:00:00Z'),
            },
          ],
          dailyTaskLogs: [],
          todos: [],
          specialDays: [],
        },
      });
      const sk = await repo.completeDailyTask('skew-d1');
      expect(sk.log.targetDate).toBe('2026-12-25');
      expect(sk.task.task.dueDate).toBe('2026-12-26');
      expect(sk.log.completedAt).toBe(Date.parse('2026-12-25T08:00:00Z'));
      const reverted = await repo.uncompleteDailyTask('skew-d1');
      expect(reverted.revertedTargetDate).toBe('2026-12-25');
    } finally {
      Date.now = origNow;
    }

    // 3. 并发 PATCH 纪念日月份=2 与 日期=31，乐观锁必须阻断组合出 2 月 31 日
    await repo.createSpecialDay({
      id: 'sp-race',
      title: '并发日期',
      type: 'birthday',
      calendarType: 'solar',
      originYear: 2026,
      originMonth: 1,
      originDay: 28,
    });
    let arrived = 0;
    let releaseBarrier!: () => void;
    const barrier = new Promise<void>((r) => {
      releaseBarrier = r;
    });
    const barrierDb: DbAdapter = {
      all: (sql, p) => db.all(sql, p),
      run: (sql, p) => db.run(sql, p),
      batch: (stmts) => db.batch(stmts),
      exec: (sql) => db.exec(sql),
      get: async <T>(sql: string, p?: SqlParam[]) => {
        const res = await db.get<T>(sql, p);
        if (sql.includes('FROM special_days') && arrived < 2) {
          arrived++;
          if (arrived === 2) releaseBarrier();
          await barrier;
        }
        return res;
      },
    };
    const barrierRepo = new KedaDoRepository(barrierDb, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    const settled = await Promise.allSettled([
      barrierRepo.updateSpecialDay('sp-race', { originMonth: 2 }),
      barrierRepo.updateSpecialDay('sp-race', { originDay: 31 }),
    ]);
    expect(settled.filter((r) => r.status === 'rejected').length).toBe(1);
    const storedSp = await repo.getSpecialDay('sp-race');
    expect(storedSp?.originMonth === 2 && storedSp?.originDay === 31).toBe(false);

    // 4. 模拟 Cloudflare D1 单条 SQL 100 绑定参数上限：99 条推送回显绝不超限
    const d1CheckedDb: DbAdapter = {
      all: <T>(sql: string, p?: SqlParam[]) => {
        if ((p?.length ?? 0) > 100) {
          throw new Error(`D1 bound params exceeded: ${p?.length}`);
        }
        return db.all<T>(sql, p);
      },
      get: (sql, p) => db.get(sql, p),
      run: (sql, p) => db.run(sql, p),
      batch: (stmts) => db.batch(stmts),
      exec: (sql) => db.exec(sql),
    };
    const d1Repo = new KedaDoRepository(d1CheckedDb, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    const res99 = await d1Repo.sync({
      since: 0,
      changes: {
        dailyTasks: [],
        dailyTaskLogs: [],
        specialDays: [],
        todos: Array.from({ length: 99 }, (_, i) => ({
          id: `d1-param-${i}`,
          title: `t${i}`,
          notes: '',
          dueDate: null,
          dueTime: null,
          isAllDay: true,
          status: 'pending' as const,
          completedAt: null,
          priority: 'none' as const,
          tags: [],
          reminders: [],
          showOnWidget: true,
          createdAt: 1,
          updatedAt: 100,
          deletedAt: null,
        })),
      },
    });
    expect(res99.changes.todos.filter((t) => t.id.startsWith('d1-param-')).length).toBe(99);
  });

  it('Round 5: pre/post-commit CAS for daily complete & uncomplete, multi-Worker special day PATCH, D1 0003 migration & non-unique log error preservation', async () => {
    const origNow = Date.now;
    const fixedClock = Date.parse('2026-12-23T02:00:00Z');
    try {
      Date.now = () => fixedClock;

      // 1A. 完成事务提交前遭遇同版本号并发 PATCH 改到期日 -> 0 行受影响，绝不写日志且拒绝完成
      const seedVer = fixedClock + 172_800_000;
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [
            {
              id: 'cas-before',
              title: 'before',
              notes: '',
              dueDate: '2026-12-21',
              reminderTime: null,
              reminders: [],
              isArchived: false,
              sortOrder: 0,
              createdAt: 1,
              updatedAt: seedVer,
              deletedAt: null,
            },
          ],
          dailyTaskLogs: [],
          todos: [],
          specialDays: [],
        },
      });
      let beforeOnce = true;
      const beforeRepo = new KedaDoRepository(
        {
          all: (sql, p) => db.all(sql, p),
          get: (sql, p) => db.get(sql, p),
          run: (sql, p) => db.run(sql, p),
          exec: (sql) => db.exec(sql),
          batch: async (stmts) => {
            if (beforeOnce) {
              beforeOnce = false;
              await repo.updateDailyTask('cas-before', { dueDate: '2027-01-15' });
            }
            return db.batch(stmts);
          },
        },
        { defaultTzOffsetMinutes: 480, dayRolloverHour: 0 },
      );
      await expect(beforeRepo.completeDailyTask('cas-before')).rejects.toThrow();
      expect((await repo.getDailyTask('cas-before'))?.dueDate).toBe('2027-01-15');
      expect(await repo.listDailyTaskLogs('cas-before')).toHaveLength(0);

      // 1B. 完成事务已提交、返回前插入并发改名 -> 绝不重复执行完成（仍只有 1 条日志，dueDate 停留在今日）
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [
            {
              id: 'cas-after',
              title: 'after',
              notes: '',
              dueDate: '2026-12-21',
              reminderTime: null,
              reminders: [],
              isArchived: false,
              sortOrder: 0,
              createdAt: 1,
              updatedAt: seedVer,
              deletedAt: null,
            },
          ],
          dailyTaskLogs: [],
          todos: [],
          specialDays: [],
        },
      });
      let afterOnce = true;
      const afterRepo = new KedaDoRepository(
        {
          all: (sql, p) => db.all(sql, p),
          get: (sql, p) => db.get(sql, p),
          run: (sql, p) => db.run(sql, p),
          exec: (sql) => db.exec(sql),
          batch: async (stmts) => {
            const res = await db.batch(stmts);
            if (afterOnce) {
              afterOnce = false;
              await repo.updateDailyTask('cas-after', { title: 'renamed-midflight' });
            }
            return res;
          },
        },
        { defaultTzOffsetMinutes: 480, dayRolloverHour: 0 },
      );
      const compRes = await afterRepo.completeDailyTask('cas-after');
      expect(compRes.task.task.dueDate).toBe('2026-12-23');
      expect(compRes.log.targetDate).toBe('2026-12-21');
      expect((await repo.getDailyTask('cas-after'))?.dueDate).toBe('2026-12-23');
      expect((await repo.listDailyTaskLogs('cas-after')).map((l) => l.targetDate)).toEqual([
        '2026-12-21',
      ]);

      // 1C. 撤销事务已提交、返回前插入并发改名 -> 仅撤销最近 1 条日志，保留前一条历史日志
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [
            {
              id: 'undo-after',
              title: 'undo',
              notes: '',
              dueDate: '2026-12-24',
              reminderTime: null,
              reminders: [],
              isArchived: false,
              sortOrder: 0,
              createdAt: 1,
              updatedAt: fixedClock + 10_000,
              deletedAt: null,
            },
          ],
          dailyTaskLogs: [
            {
              id: 'undo-after:2026-12-23',
              taskId: 'undo-after',
              targetDate: '2026-12-23',
              completedAt: fixedClock - 1000,
              createdAt: 1,
              updatedAt: fixedClock + 10_000,
              deletedAt: null,
            },
            {
              id: 'undo-after:2026-12-21',
              taskId: 'undo-after',
              targetDate: '2026-12-21',
              completedAt: fixedClock - 5000,
              createdAt: 1,
              updatedAt: fixedClock + 9_999,
              deletedAt: null,
            },
          ],
          todos: [],
          specialDays: [],
        },
      });
      let undoAfterOnce = true;
      const undoAfterRepo = new KedaDoRepository(
        {
          all: (sql, p) => db.all(sql, p),
          get: (sql, p) => db.get(sql, p),
          run: (sql, p) => db.run(sql, p),
          exec: (sql) => db.exec(sql),
          batch: async (stmts) => {
            const res = await db.batch(stmts);
            if (undoAfterOnce) {
              undoAfterOnce = false;
              await repo.updateDailyTask('undo-after', { title: 'renamed-after-undo' });
            }
            return res;
          },
        },
        { defaultTzOffsetMinutes: 480, dayRolloverHour: 0 },
      );
      const undoRes = await undoAfterRepo.uncompleteDailyTask('undo-after');
      expect(undoRes.revertedTargetDate).toBe('2026-12-23');
      expect((await repo.getDailyTask('undo-after'))?.dueDate).toBe('2026-12-23');
      expect((await repo.listDailyTaskLogs('undo-after')).map((l) => l.targetDate)).toEqual([
        '2026-12-21',
      ]);

      // 2. 两个独立 Worker 实例（各自 new KedaDoRepository）并发修改同一纪念日月/日 -> 必须 200 + 400
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [],
          todos: [],
          specialDays: [
            {
              id: 'worker-bd',
              title: 'Worker 并发',
              notes: '',
              type: 'birthday',
              calendarType: 'solar',
              originYear: 2026,
              originMonth: 1,
              originDay: 28,
              isLeapMonth: false,
              leapMonthPolicy: 'leap_then_normal',
              enableCountdown: true,
              enableCumulative: false,
              cumulativeIncludeStartDay: false,
              cumulativeIntervalDays: null,
              cumulativeMilestones: [],
              countdownReminders: [],
              cumulativeReminders: [],
              defaultReminderTime: '09:00',
              showOnWidget: true,
              createdAt: 1,
              updatedAt: seedVer,
              deletedAt: null,
            },
          ],
        },
      });
      let workerReads = 0;
      let releaseWorkers!: () => void;
      const workerBarrier = new Promise<void>((r) => {
        releaseWorkers = r;
      });
      const d1Binding = {
        prepare(sql: string) {
          return {
            bind(...params: SqlParam[]) {
              return {
                sql,
                params,
                first: async () => {
                  const val = await db.get(sql, params);
                  if (sql.includes('FROM special_days') && workerReads < 2) {
                    workerReads++;
                    if (workerReads === 2) releaseWorkers();
                    await workerBarrier;
                  }
                  return val;
                },
                all: async () => ({ results: await db.all(sql, params) }),
                run: async () => db.run(sql, params),
              };
            },
          };
        },
        batch: async (stmts: unknown[]) => {
          const typed = stmts as Array<{ sql: string; params: SqlParam[] }>;
          const results = await db.batch(
            typed.map((s) => ({ sql: s.sql, params: s.params })),
          );
          return results.map((r) => ({ success: true, meta: { changes: r.changes } }));
        },
        exec: async (sql: string) => db.exec(sql),
      };
      const workerResponses = await Promise.all(
        [{ originMonth: 2 }, { originDay: 31 }].map((body) =>
          workerEntry.fetch(
            new Request('https://worker.invalid/api/v1/special-days/worker-bd', {
              method: 'PATCH',
              headers: {
                Authorization: `Bearer ${API_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify(body),
            }),
            { DB: d1Binding as never, KEDADO_API_KEY: API_KEY },
          ),
        ),
      );
      const statuses = workerResponses.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 400]);

      // 3. D1 正式 SQL 迁移链 0001 -> 0002 -> 0003：清洗 2026-02-30、保留合法 2101-01-01 并推进可拉取游标
      const migDb = new NodeSqliteAdapter(':memory:');
      try {
        const sql1 = fs.readFileSync(
          path.resolve(process.cwd(), 'apps/server/migrations/0001_init.sql'),
          'utf8',
        );
        const sql2 = fs.readFileSync(
          path.resolve(process.cwd(), 'apps/server/migrations/0002_sync_seq.sql'),
          'utf8',
        );
        const sql3 = fs.readFileSync(
          path.resolve(process.cwd(), 'apps/server/migrations/0003_sanitize_legacy_dates.sql'),
          'utf8',
        );
        await migDb.exec(sql1);
        await migDb.run(
          `INSERT INTO daily_tasks(id, title, due_date, created_at, updated_at) VALUES('d-bad', '旧每日', '2026-02-30', 1, 1)`,
        );
        await migDb.run(
          `INSERT INTO todos(id, title, due_date, created_at, updated_at) VALUES('t-far', '远期合法', '2101-01-01', 1, 1)`,
        );
        await migDb.run(
          `INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at)
           VALUES('uuid-bad', 'd-bad', '2026-02-30', 2, 2, 2), ('uuid-real', 'd-bad', '2026-02-28', 1, 1, 1)`,
        );
        await migDb.run(
          `INSERT INTO special_days(id, title, type, calendar_type, origin_year, origin_month, origin_day, created_at, updated_at)
           VALUES('sp-bad', '旧生日', 'birthday', 'solar', 2026, 2, 30, 1, 1)`,
        );
        await migDb.exec(sql2);
        const migRepo = new KedaDoRepository(migDb, {
          defaultTzOffsetMinutes: 480,
          dayRolloverHour: 0,
        });
        const before0003 = await migRepo.sync({
          since: 0,
          changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
        });
        await migDb.exec(sql3);
        const delta0003 = await migRepo.sync({
          since: before0003.cursor,
          changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
        });
        expect(delta0003.cursor).toBeGreaterThan(before0003.cursor);
        expect((await migRepo.getDailyTask('d-bad'))?.dueDate).toBe('2026-02-28');
        expect((await migRepo.getTodo('t-far'))?.dueDate).toBe('2101-01-01');
        expect((await migRepo.getSpecialDay('sp-bad'))?.originDay).toBe(28);
        expect(delta0003.changes.dailyTasks.some((d) => d.id === 'd-bad' && d.dueDate === '2026-02-28')).toBe(true);
        expect(delta0003.changes.todos.some((t) => t.id === 't-far')).toBe(false);
        const logsAfter0003 = await migRepo.listDailyTaskLogs('d-bad');
        expect(logsAfter0003).toHaveLength(1);
        expect(logsAfter0003[0]!.targetDate).toBe('2026-02-28');
        expect(logsAfter0003[0]!.completedAt).toBe(1);

        // 再次运行 ensureSchema 不得篡改 2101-01-01，也不得推进游标
        await ensureSchema(migDb);
        expect((await migRepo.getTodo('t-far'))?.dueDate).toBe('2101-01-01');
        const afterEnsure = await migRepo.sync({
          since: delta0003.cursor,
          changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
        });
        expect(afterEnsure.cursor).toBe(delta0003.cursor);
      } finally {
        migDb.close();
      }

      // 4. 日志规范化遇到非唯一键异常时必须抛出并回滚，严禁删除原始合法打卡记录
      const errDb = await createNodeSqliteDb(':memory:');
      try {
        await errDb.run(
          `INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at)
           VALUES('uuid-keep', 'd1', '2026-12-23', 101, 101, 101)`,
        );
        await errDb.exec(
          `CREATE TRIGGER other_error BEFORE UPDATE OF id ON daily_task_logs
           BEGIN SELECT RAISE(ABORT, 'unrelated update error'); END;`,
        );
        await expect(ensureSchema(errDb)).rejects.toThrow('unrelated update error');
        const rowCount = await errDb.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM daily_task_logs`,
        );
        expect(rowCount?.n).toBe(1);
      } finally {
        errDb.close();
      }

      // 5. OpenAPI 声明 409 冲突响应
      const openApiRes = await app.request('/api/v1/openapi.json');
      const spec = (await openApiRes.json()) as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
      };
      expect(spec.paths['/api/v1/daily-tasks/{id}/complete']!.post!.responses['409']).toBeDefined();
      expect(spec.paths['/api/v1/daily-tasks/{id}/uncomplete']!.post!.responses['409']).toBeDefined();
      expect(spec.paths['/api/v1/special-days/{id}']!.patch!.responses['409']).toBeDefined();
    } finally {
      Date.now = origNow;
    }
  });

  it('Round 6: 0003 handles NULL-returning invalid dates, ensureSchema recovers sync_seq=0 after failure, re-complete beats future log tombstone, 409 on special-day CAS exhaustion & same-ms double-complete undo', async () => {
    const origNow = Date.now;
    const fixedClock = Date.parse('2026-12-23T02:00:00Z');
    const sql1 = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/server/migrations/0001_init.sql'),
      'utf8',
    );
    const sql2 = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/server/migrations/0002_sync_seq.sql'),
      'utf8',
    );
    const sql3 = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/server/migrations/0003_sanitize_legacy_dates.sql'),
      'utf8',
    );

    try {
      Date.now = () => fixedClock;

      // 1. P1-01: 0003 完整清洗 SQLite date() 返回 NULL 的非法月/日及乱码，同时保留 2101-01-01 与 2024-02-29，且二次执行幂等
      const cases: Array<[string, string | null]> = [
        ['2026-02-30', '2026-02-28'],
        ['2100-02-29', '2100-02-28'],
        ['2024-02-29', '2024-02-29'],
        ['2101-01-01', '2101-01-01'],
        ['2026-13-01', '2026-12-01'],
        ['2026-00-01', '2026-01-01'],
        ['2026-12-00', '2026-12-01'],
        ['2026-12-32', '2026-12-31'],
        ['oops', null],
      ];
      for (const [raw, expected] of cases) {
        const d = new NodeSqliteAdapter(':memory:');
        try {
          await d.exec(sql1);
          await d.run(
            `INSERT INTO daily_tasks(id, title, due_date, created_at, updated_at) VALUES('D', 'D', ?, 1, 1)`,
            [raw],
          );
          await d.run(
            `INSERT INTO todos(id, title, due_date, created_at, updated_at) VALUES('Y', 'Y', ?, 1, 1)`,
            [raw],
          );
          await d.run(
            `INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at) VALUES('u', 'D', ?, 1, 1, 1)`,
            [raw],
          );
          await d.exec(sql2);
          const beforeSeq = ((await d.get<{ value: number }>(`SELECT value FROM sync_meta`))?.value ?? 0);
          await d.exec(sql3);
          const r = new KedaDoRepository(d, { defaultTzOffsetMinutes: 480, dayRolloverHour: 0 });
          const task = await r.getDailyTask('D');
          const todo = await r.getTodo('Y');
          const logs = await r.listDailyTaskLogs('D');
          if (expected !== null) {
            expect(task?.dueDate).toBe(expected);
            expect(todo?.dueDate).toBe(expected);
            expect(logs[0]?.targetDate).toBe(expected);
          } else {
            expect(task?.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(todo?.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(logs[0]?.targetDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          }
          const afterSeq = ((await d.get<{ value: number }>(`SELECT value FROM sync_meta`))?.value ?? 0);
          if (expected !== raw) {
            expect(afterSeq).toBeGreaterThan(beforeSeq);
          } else {
            expect(afterSeq).toBe(beforeSeq);
          }
          // 幂等二次执行不再推进游标
          await d.exec(sql3);
          const secondSeq = ((await d.get<{ value: number }>(`SELECT value FROM sync_meta`))?.value ?? 0);
          expect(secondSeq).toBe(afterSeq);
        } finally {
          d.close();
        }
      }

      // 2. P1-02: 旧 v1 库跨分片升级中途失败，解除故障后再次 ensureSchema 必须完整恢复全部 46 条历史记录的 sync_seq
      const recoverDb = new NodeSqliteAdapter(':memory:');
      try {
        await recoverDb.exec(sql1);
        for (let i = 0; i < 45; i++) {
          await recoverDb.run(
            `INSERT INTO daily_tasks(id, title, due_date, created_at, updated_at) VALUES(?, 'bad', '2026-02-30', 1, 1)`,
            [`bad-${i}`],
          );
        }
        await recoverDb.run(
          `INSERT INTO daily_tasks(id, title, due_date, created_at, updated_at) VALUES('normal', 'ok', '2026-01-01', 1, 1)`,
        );
        await recoverDb.run(
          `INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at) VALUES('uu', 'normal', '2026-12-01', 1, 1, 1)`,
        );
        await recoverDb.exec(
          `CREATE TRIGGER injected BEFORE UPDATE OF id ON daily_task_logs BEGIN SELECT RAISE(ABORT, 'error'); END;`,
        );
        await expect(ensureSchema(recoverDb)).rejects.toThrow('error');
        await recoverDb.exec(`DROP TRIGGER injected`);
        await ensureSchema(recoverDb);
        const recRepo = new KedaDoRepository(recoverDb, {
          defaultTzOffsetMinutes: 480,
          dayRolloverHour: 0,
        });
        const full = await recRepo.sync({
          since: 0,
          changes: { dailyTasks: [], dailyTaskLogs: [], todos: [], specialDays: [] },
        });
        expect(full.changes.dailyTasks).toHaveLength(46);
        expect(full.changes.dailyTasks.some((t) => t.id === 'normal')).toBe(true);
      } finally {
        recoverDb.close();
      }

      // 3. P1-04: 目标日期已存在领先两天的日志墓碑时，重新完成版本必须严格高于墓碑，且状态变为有效
      await repo.createDailyTask({ id: 'tomb-recomp', title: 'recomp', dueDate: '2026-12-23' });
      const futureTs = fixedClock + 172_800_000;
      await repo.sync({
        since: 0,
        changes: {
          dailyTasks: [],
          dailyTaskLogs: [
            {
              id: 'tomb-recomp:2026-12-23',
              taskId: 'tomb-recomp',
              targetDate: '2026-12-23',
              completedAt: fixedClock - 1000,
              createdAt: 1,
              updatedAt: futureTs,
              deletedAt: futureTs,
            },
          ],
          todos: [],
          specialDays: [],
        },
      });
      const recompRes = await repo.completeDailyTask('tomb-recomp', '2026-12-23');
      expect(recompRes.log.updatedAt).toBeGreaterThan(futureTs);
      expect(recompRes.log.deletedAt).toBeNull();
      const storedLogs = await repo.listDailyTaskLogs('tomb-recomp');
      expect(storedLogs).toHaveLength(1);
      expect(storedLogs[0]!.updatedAt).toBeGreaterThan(futureTs);

      // 4. P2-01: 纪念日 PATCH 耗尽 4 次 CAS 重试后必须返回 HTTP 409
      await repo.createSpecialDay({
        id: 'sp-409',
        title: 'conflict',
        type: 'birthday',
        calendarType: 'solar',
        originYear: 2026,
        originMonth: 1,
        originDay: 28,
      });
      let conflictCount = 0;
      const conflictApp = createKedaDoApp({
        repo: new KedaDoRepository(
          {
            all: (sql, p) => db.all(sql, p),
            get: (sql, p) => db.get(sql, p),
            run: (sql, p) => db.run(sql, p),
            exec: (sql) => db.exec(sql),
            batch: async (stmts) => {
              conflictCount++;
              await repo.updateSpecialDay('sp-409', { title: `rename-${conflictCount}` });
              return db.batch(stmts);
            },
          },
          { defaultTzOffsetMinutes: 480, dayRolloverHour: 0 },
        ),
        apiKey: API_KEY,
      });
      const res409 = await conflictApp.request('/api/v1/special-days/sp-409', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ originDay: 25 }),
      });
      expect(conflictCount).toBe(4);
      expect(res409.status).toBe(409);

      // 5. P2-03: 同一毫秒连续勾选逾期项和今日项后撤销，必须确定性撤销今日项（2026-12-23）
      await repo.createDailyTask({ id: 'same-ms', title: 'same-ms', dueDate: '2026-12-21' });
      await repo.completeDailyTask('same-ms');
      await repo.completeDailyTask('same-ms');
      const undoSameMs = await repo.uncompleteDailyTask('same-ms');
      expect(undoSameMs.revertedTargetDate).toBe('2026-12-23');
      expect((await repo.getDailyTask('same-ms'))?.dueDate).toBe('2026-12-23');
    } finally {
      Date.now = origNow;
    }
  });

  it('validates and normalizes daily repeat rules on REST PATCH and repository create/update', async () => {
    const db = await createNodeSqliteDb(':memory:');
    const repo = new KedaDoRepository(db, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    const app = createKedaDoApp({ repo, apiKey: API_KEY });

    const created = await repo.createDailyTask({
      id: 'rep-1',
      title: '周报',
      notes: '',
      repeatType: 'weekly',
      repeatWeekdays: [5, 1, 5],
      repeatMonthDay: null,
      reminderTime: null,
      reminders: [],
      sortOrder: 0,
    });
    expect(created.repeatWeekdays).toEqual([1, 5]);
    expect(created.repeatMonthDay).toBeNull();

    // 禁止 PATCH 为 weekly 但无 repeatWeekdays（将 repeatWeekdays 清空）
    const badWeekly = await app.request('/api/v1/daily-tasks/rep-1', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ repeatWeekdays: [] }),
    });
    expect(badWeekly.status).toBe(400);

    // 禁止 PATCH 为 monthly 但不提供 repeatMonthDay
    const badMonthly = await app.request('/api/v1/daily-tasks/rep-1', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ repeatType: 'monthly' }),
    });
    expect(badMonthly.status).toBe(400);

    // 切换为 workday 时自动清理 repeatWeekdays 和 repeatMonthDay
    const okWorkday = await app.request('/api/v1/daily-tasks/rep-1', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ repeatType: 'workday' }),
    });
    expect(okWorkday.status).toBe(200);
    const body = (await okWorkday.json()) as {
      repeatType: string;
      repeatWeekdays: number[];
      repeatMonthDay: number | null;
    };
    expect(body.repeatType).toBe('workday');
    expect(body.repeatWeekdays).toEqual([]);
    expect(body.repeatMonthDay).toBeNull();
  });
});
