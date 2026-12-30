import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKedaDoApp } from '../src/app.js';
import { createNodeSqliteDb, NodeSqliteAdapter } from '../src/db/node-sqlite.js';
import { KedaDoRepository } from '../src/db/repository.js';
import { NodeWebPushService, validatePushEndpoint } from '../src/push/node-web-push.js';
import type {
  PushSubscriptionInput,
  PushSubscriptionSummary,
  PushTestResponse,
  WebPushServiceLike,
} from '../src/push/types.js';

const API_KEY = 'phase0-strong-test-key-123456';

function extractCookiePair(setCookie: string | null): string {
  if (!setCookie) return '';
  return setCookie.split(';')[0] ?? '';
}

describe('KedaDo Web Session Auth & Web Push (Phase 0)', () => {
  let db: NodeSqliteAdapter;
  let repo: KedaDoRepository;
  let pushService: NodeWebPushService;
  let app: ReturnType<typeof createKedaDoApp>;

  beforeEach(async () => {
    db = await createNodeSqliteDb(':memory:');
    repo = new KedaDoRepository(db, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    pushService = new NodeWebPushService(db);
    app = createKedaDoApp({
      repo,
      db,
      pushService,
      apiKey: API_KEY,
    });
  });

  afterEach(() => {
    db.close();
  });

  it('logs in with API key, sets long-lived HttpOnly cookie, enforces CSRF/Origin/protocol, and blocks /mcp', async () => {
    const unauthSession = await app.request('/api/web/auth/session');
    expect(unauthSession.status).toBe(200);
    expect(await unauthSession.json()).toMatchObject({ authenticated: false, pushEnabled: true });

    // 畸形百分号编码 Cookie 不得返回 500
    const badCookieRes = await app.request('/api/web/auth/session', {
      headers: { Cookie: 'kedado_session=%E0%A4%A' },
    });
    expect(badCookieRes.status).toBe(200);
    expect(await badCookieRes.json()).toMatchObject({ authenticated: false });

    // 登录缺少 X-KedaDo-Client 头 -> 403
    const loginNoHeader = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: API_KEY }),
    });
    expect(loginNoHeader.status).toBe(403);

    // 错误密钥被拒
    const badLogin = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: 'wrong-key', deviceName: 'Test iPad' }),
    });
    expect(badLogin.status).toBe(401);

    // 1Panel/Nginx 非标准端口反代（Host 不带端口 + X-Forwarded-Port 带真实端口）应正常放行
    const customPortLogin = await app.request('http://127.0.0.1:8787/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Host: 'todo.example.com',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Port': '8443',
        Origin: 'https://todo.example.com:8443',
      },
      body: JSON.stringify({ apiKey: API_KEY, deviceName: 'Custom Port iPad' }),
    });
    expect(customPortLogin.status).toBe(200);

    // 反代带默认 :443 端口时，同源校验仍能正常归一化放行
    const loginRes = await app.request('http://127.0.0.1:8787/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Host: 'todo.example.com:443',
        'X-Forwarded-Proto': 'https',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: API_KEY, deviceName: 'Boss iPad' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('Set-Cookie');
    expect(setCookie).toContain('kedado_session=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('Max-Age=34560000');
    const cookieHeader = extractCookiePair(setCookie);

    // 用 Cookie 访问今日概览接口，并核对分组字段结构
    const dashRes = await app.request('https://todo.example.com/api/v1/dashboard/today', {
      headers: { Cookie: cookieHeader },
    });
    expect(dashRes.status).toBe(200);
    const dashBody = (await dashRes.json()) as Record<string, unknown>;
    expect(dashBody).toHaveProperty('dailyTasks.dueToday');
    expect(dashBody).toHaveProperty('todos.inbox');
    expect(dashBody).toHaveProperty('upcomingSpecialDays');

    // 写请求缺少 X-KedaDo-Client -> 403
    const csrfBlocked = await app.request('https://todo.example.com/api/v1/todos', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ title: 'Should fail CSRF' }),
    });
    expect(csrfBlocked.status).toBe(403);

    // 同主机但协议降级 (http:// Origin 访问 https://) -> 403
    const protoMismatch = await app.request('https://todo.example.com/api/v1/todos', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'http://todo.example.com',
      },
      body: JSON.stringify({ title: 'Wrong protocol' }),
    });
    expect(protoMismatch.status).toBe(403);

    // 同源 + X-KedaDo-Client: web -> 201
    const createOk = await app.request('https://todo.example.com/api/v1/todos', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ title: 'Created from iPad PWA' }),
    });
    expect(createOk.status).toBe(201);

    // Cookie 绝对不能访问 /mcp
    const mcpWithCookie = await app.request('https://todo.example.com/mcp', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
      },
      body: '{}',
    });
    expect(mcpWithCookie.status).toBe(401);

    // 退出登录立即吊销会话
    const logoutRes = await app.request('https://todo.example.com/api/web/auth/logout', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await app.request('https://todo.example.com/api/v1/dashboard/today', {
      headers: { Cookie: cookieHeader },
    });
    expect(afterLogout.status).toBe(401);
  });

  it('handles 24h sliding renewal safely without renewing on CSRF failure or self-revocation, and invalidates on key rotation', async () => {
    const loginRes = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: API_KEY, deviceName: 'iPad Pro' }),
    });
    const cookieHeader = extractCookiePair(loginRes.headers.get('Set-Cookie'));
    const { session } = (await loginRes.json()) as { session: { id: string } };

    // 将 last_seen_at 拨回 2 天前
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await db.run(`UPDATE web_sessions SET last_seen_at = ? WHERE id = ?`, [twoDaysAgo, session.id]);

    // 被 CSRF 拦截的写请求不得提前更新 last_seen_at
    const blocked = await app.request('https://todo.example.com/api/v1/todos', {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'blocked' }),
    });
    expect(blocked.status).toBe(403);
    const rowAfterBlocked = await db.get<{ last_seen_at: number }>(
      `SELECT last_seen_at FROM web_sessions WHERE id = ?`,
      [session.id],
    );
    expect(rowAfterBlocked?.last_seen_at).toBe(twoDaysAgo);

    // 正常 GET 请求触发滑动续期
    const renewed = await app.request('https://todo.example.com/api/v1/dashboard/today', {
      headers: { Cookie: cookieHeader },
    });
    expect(renewed.status).toBe(200);
    expect(renewed.headers.get('Set-Cookie')).toContain('Max-Age=34560000');

    // 再次拨回 2 天前并踢出当前会话：不得同时种回 400 天 Cookie
    await db.run(`UPDATE web_sessions SET last_seen_at = ? WHERE id = ?`, [twoDaysAgo, session.id]);
    const selfRevoke = await app.request(
      `https://todo.example.com/api/web/auth/sessions/${session.id}`,
      {
        method: 'DELETE',
        headers: {
          Cookie: cookieHeader,
          'X-KedaDo-Client': 'web',
          Origin: 'https://todo.example.com',
        },
      },
    );
    expect(selfRevoke.status).toBe(200);
    const setCookies = selfRevoke.headers.getSetCookie();
    expect(setCookies.some((c) => c.includes('Max-Age=0'))).toBe(true);
    expect(setCookies.some((c) => c.includes('Max-Age=34560000'))).toBe(false);

    // 更换主 API Key 后旧会话自动失效
    const login2 = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: API_KEY }),
    });
    const cookie2 = extractCookiePair(login2.headers.get('Set-Cookie'));
    const rotatedApp = createKedaDoApp({ repo, db, pushService, apiKey: `${API_KEY}-rotated` });
    const afterRotate = await rotatedApp.request('https://todo.example.com/api/v1/dashboard/today', {
      headers: { Cookie: cookie2 },
    });
    expect(afterRotate.status).toBe(401);
  });

  it('enforces login rate limiting using rightmost proxy IP / X-Real-IP', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await app.request('https://todo.example.com/api/web/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-KedaDo-Client': 'web',
          Origin: 'https://todo.example.com',
          // 即使攻击者每次伪造左侧 XFF，右侧真实 IP 保持一致时仍会被限流
          'X-Forwarded-For': `1.2.3.${i}, 203.0.113.9`,
        },
        body: JSON.stringify({ apiKey: 'wrong-key' }),
      });
      expect(res.status).toBe(401);
    }
    const limited = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
        'X-Forwarded-For': '9.9.9.9, 203.0.113.9',
      },
      body: JSON.stringify({ apiKey: API_KEY }),
    });
    expect(limited.status).toBe(429);
  });

  it('auto-generates persistent VAPID keys, strictly validates push endpoints against SSRF, and manages subscriptions', async () => {
    const pub1 = await pushService.getPublicKey();
    const pub2 = await pushService.getPublicKey();
    expect(pub1.length).toBeGreaterThan(40);
    expect(pub1).toBe(pub2);

    // SSRF / IPv6 / CGNAT / 单标签内网名 / 非 443 端口校验
    expect(validatePushEndpoint('http://web.push.apple.com/abc').ok).toBe(false);
    expect(validatePushEndpoint('https://127.0.0.1/push').ok).toBe(false);
    expect(validatePushEndpoint('https://192.168.1.10/push').ok).toBe(false);
    expect(validatePushEndpoint('https://100.64.0.1/push').ok).toBe(false);
    expect(validatePushEndpoint('https://[::ffff:127.0.0.1]/push').ok).toBe(false);
    expect(validatePushEndpoint('https://[fd00::1]/push').ok).toBe(false);
    expect(validatePushEndpoint('https://[fe80::1]/push').ok).toBe(false);
    expect(validatePushEndpoint('https://redis/push').ok).toBe(false);
    expect(validatePushEndpoint('https://web.push.apple.com:8443/abc').ok).toBe(false);
    expect(validatePushEndpoint('https://user:pass@web.push.apple.com/abc').ok).toBe(false);
    expect(validatePushEndpoint('https://web.push.apple.com/QBS123').ok).toBe(true);

    const loginRes = await app.request('https://todo.example.com/api/web/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
        Origin: 'https://todo.example.com',
      },
      body: JSON.stringify({ apiKey: API_KEY, deviceName: 'iPad Pro' }),
    });
    const cookieHeader = extractCookiePair(loginRes.headers.get('Set-Cookie'));

    const keyRes = await app.request('https://todo.example.com/api/web/push/public-key', {
      headers: { Cookie: cookieHeader },
    });
    expect(keyRes.status).toBe(200);
    expect(await keyRes.json()).toEqual({ enabled: true, publicKey: pub1 });

    const subRes = await app.request('https://todo.example.com/api/web/push/subscriptions', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'Content-Type': 'application/json',
        'X-KedaDo-Client': 'web',
      },
      body: JSON.stringify({
        endpoint: 'https://web.push.apple.com/test-subscription-token',
        keys: {
          p256dh: 'BOr7fakePublicKeyForUnitTest1234567890abcdef',
          auth: 'fakeAuthSecret1234',
        },
        deviceName: 'iPad Pro',
      }),
    });
    expect(subRes.status).toBe(201);
    const createdSub = (await subRes.json()) as PushSubscriptionSummary;
    expect(createdSub.endpointHost).toBe('web.push.apple.com');

    // 登出级联删除该会话的推送订阅
    await app.request('https://todo.example.com/api/web/auth/logout', {
      method: 'POST',
      headers: {
        Cookie: cookieHeader,
        'X-KedaDo-Client': 'web',
      },
    });
    const remaining = await pushService.listSubscriptions();
    expect(remaining).toHaveLength(0);
  });

  it('rejects malformed JSON on /api/web/push/test and routes valid requests cleanly', async () => {
    const fakePush: WebPushServiceLike = {
      async getPublicKey() {
        return 'fake-vapid-key';
      },
      async upsertSubscription(_input: PushSubscriptionInput) {
        throw new Error('not used');
      },
      async listSubscriptions() {
        return [];
      },
      async deleteSubscription() {
        return true;
      },
      async sendTestNotification(opts): Promise<PushTestResponse> {
        return {
          scheduled: (opts.delaySeconds ?? 0) > 0,
          delaySeconds: opts.delaySeconds ?? 0,
          sentAt: 1700000000000,
          totalSubscriptions: 1,
          results: opts.delaySeconds
            ? undefined
            : [{ subscriptionId: 'ps_1', endpointHost: 'web.push.apple.com', ok: true, statusCode: 201 }],
        };
      },
    };

    const customApp = createKedaDoApp({ repo, db, pushService: fakePush, apiKey: API_KEY });
    const badJson = await customApp.request('/api/web/push/test', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: '{bad-json',
    });
    expect(badJson.status).toBe(400);

    const res = await customApp.request('/api/web/push/test', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ delaySeconds: 10 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scheduled: true, delaySeconds: 10, totalSubscriptions: 1 });
  });
});
