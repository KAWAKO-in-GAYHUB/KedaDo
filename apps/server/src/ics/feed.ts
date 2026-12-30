import {
  addDays,
  computeRuleTriggerUtcMs,
  listCountdownOccurrencesInRange,
  listCumulativeMilestonesInRange,
  localDateTimeToUtcMs,
  type ReminderRule,
} from '@kedado/shared';
import { sha256Hex } from '../auth/web-sessions.js';
import type { DbAdapter } from '../db/adapter.js';
import type { KedaDoRepository } from '../db/repository.js';

const ICS_TOKEN_SETTING_KEY = 'ics_feed_token';

function generateTokenHex(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sanitizeUidSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128);
}

function escapeIcsText(input: string): string {
  return input
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

/** RFC 5545 §3.1: 单行不超过 75 UTF-8 字节，按完整 Unicode 字符边界折叠 */
export function foldIcsLine(line: string, maxOctets = 75): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= maxOctets) return line;

  const out: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = maxOctets;

  for (const ch of line) {
    const chBytes = encoder.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      out.push(current);
      current = ' ' + ch;
      currentBytes = 1 + chBytes;
      limit = maxOctets;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    out.push(current);
  }
  return out.join('\r\n');
}

function formatUtcIcsDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function formatIcsDate(dateStr: string): string {
  return dateStr.replace(/-/g, '');
}

/**
 * 使用 RFC 5545 绝对 UTC TRIGGER;VALUE=DATE-TIME，确保全天事件（如 09:00 提醒）
 * 以及带 timeOfDay 的提前天数提醒都能在精确时刻触发，而不会在午夜 00:00 误响。
 */
function buildValarmLines(
  rules: ReminderRule[],
  eventDate: string,
  baseTime: string,
  summary: string,
  tzOffsetMinutes: number,
): string[] {
  const lines: string[] = [];
  for (const r of rules) {
    const triggerMs = computeRuleTriggerUtcMs(eventDate, baseTime, r, tzOffsetMinutes);
    lines.push('BEGIN:VALARM');
    lines.push('ACTION:DISPLAY');
    lines.push(`DESCRIPTION:${escapeIcsText(summary)}`);
    lines.push(`TRIGGER;VALUE=DATE-TIME:${formatUtcIcsDateTime(triggerMs)}`);
    lines.push('END:VALARM');
  }
  return lines;
}

export class IcsFeedService {
  constructor(
    private readonly db: DbAdapter,
    private readonly repo: KedaDoRepository,
    private readonly tzOffsetMinutes = 480,
  ) {}

  async getOrCreateToken(): Promise<string> {
    const candidate = generateTokenHex(24);
    // 原子 INSERT OR IGNORE 防止首次并发请求生成不同令牌
    await this.db.run(
      `INSERT OR IGNORE INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)`,
      [ICS_TOKEN_SETTING_KEY, candidate, Date.now()],
    );
    const row = await this.db.get<{ value: string }>(
      `SELECT value FROM server_settings WHERE key = ?`,
      [ICS_TOKEN_SETTING_KEY],
    );
    return row?.value ?? candidate;
  }

  async rotateToken(): Promise<string> {
    const token = generateTokenHex(24);
    await this.db.run(
      `INSERT OR REPLACE INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)`,
      [ICS_TOKEN_SETTING_KEY, token, Date.now()],
    );
    return token;
  }

  async verifyToken(candidate: string | undefined): Promise<boolean> {
    if (!candidate || candidate.length < 32) return false;
    const stored = await this.db.get<{ value: string }>(
      `SELECT value FROM server_settings WHERE key = ?`,
      [ICS_TOKEN_SETTING_KEY],
    );
    if (!stored?.value) return false;
    const [hStored, hCandidate] = await Promise.all([
      sha256Hex(stored.value),
      sha256Hex(candidate),
    ]);
    let diff = 0;
    for (let i = 0; i < hStored.length; i++) {
      diff |= hStored.charCodeAt(i) ^ hCandidate.charCodeAt(i);
    }
    return diff === 0 && stored.value.length === candidate.length;
  }

  async generateIcs(nowMs = Date.now()): Promise<string> {
    const today = this.repo.getToday(undefined, nowMs);
    const rangeEnd = addDays(today, 365);
    const [todos, specialDayViews] = await Promise.all([
      this.repo.listTodos({ status: 'pending' }),
      this.repo.listSpecialDays({ type: 'all', today }),
    ]);

    const dtStamp = formatUtcIcsDateTime(nowMs);
    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//KedaDo//Calendar Feed//ZH',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:刻答清单 KedaDo',
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
      'X-PUBLISHED-TTL:PT1H',
    ];

    // 1. 有截止日期的未完成待办
    for (const todo of todos) {
      if (!todo.dueDate) continue;
      const baseTime = !todo.isAllDay && todo.dueTime ? todo.dueTime : '09:00';
      lines.push('BEGIN:VEVENT');
      lines.push(`UID:kedado-todo-${sanitizeUidSegment(todo.id)}@kedado`);
      lines.push(`DTSTAMP:${dtStamp}`);
      if (!todo.isAllDay && todo.dueTime) {
        const startMs = localDateTimeToUtcMs(todo.dueDate, todo.dueTime, this.tzOffsetMinutes);
        lines.push(`DTSTART:${formatUtcIcsDateTime(startMs)}`);
        lines.push(`DTEND:${formatUtcIcsDateTime(startMs + 30 * 60_000)}`);
      } else {
        lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(todo.dueDate)}`);
        lines.push(`DTEND;VALUE=DATE:${formatIcsDate(addDays(todo.dueDate, 1))}`);
      }
      lines.push(`SUMMARY:${escapeIcsText(todo.title)}`);
      if (todo.notes) {
        lines.push(`DESCRIPTION:${escapeIcsText(todo.notes)}`);
      }
      lines.push(
        ...buildValarmLines(todo.reminders, todo.dueDate, baseTime, todo.title, this.tzOffsetMinutes),
      );
      lines.push('END:VEVENT');
    }

    // 2. 未来 365 天的纪念日/生日倒数与累计里程碑
    for (const view of specialDayViews) {
      const item = view.item;
      const safeId = sanitizeUidSegment(item.id);
      if (item.enableCountdown) {
        const occs = listCountdownOccurrencesInRange(item, today, rangeEnd);
        for (const occ of occs) {
          const eventSummary =
            occ.nextOrdinal !== null
              ? `${item.title}（第 ${occ.nextOrdinal} ${item.type === 'birthday' ? '岁' : '周年'}）`
              : item.title;
          lines.push('BEGIN:VEVENT');
          lines.push(`UID:kedado-sd-cd-${safeId}-${occ.nextOccurrenceDate}@kedado`);
          lines.push(`DTSTAMP:${dtStamp}`);
          lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(occ.nextOccurrenceDate)}`);
          lines.push(`DTEND;VALUE=DATE:${formatIcsDate(addDays(occ.nextOccurrenceDate, 1))}`);
          lines.push(`SUMMARY:${escapeIcsText(eventSummary)}`);
          if (item.notes) {
            lines.push(`DESCRIPTION:${escapeIcsText(item.notes)}`);
          }
          lines.push(
            ...buildValarmLines(
              item.countdownReminders,
              occ.nextOccurrenceDate,
              item.defaultReminderTime,
              eventSummary,
              this.tzOffsetMinutes,
            ),
          );
          lines.push('END:VEVENT');
        }
      }

      if (item.enableCumulative) {
        const milestones = listCumulativeMilestonesInRange(item, today, rangeEnd);
        for (const m of milestones) {
          const milestoneSummary = `${item.title} · 第 ${m.milestoneDays} 天`;
          lines.push('BEGIN:VEVENT');
          lines.push(`UID:kedado-sd-cm-${safeId}-${m.date}-${m.milestoneDays}@kedado`);
          lines.push(`DTSTAMP:${dtStamp}`);
          lines.push(`DTSTART;VALUE=DATE:${formatIcsDate(m.date)}`);
          lines.push(`DTEND;VALUE=DATE:${formatIcsDate(addDays(m.date, 1))}`);
          lines.push(`SUMMARY:${escapeIcsText(milestoneSummary)}`);
          if (item.notes) {
            lines.push(`DESCRIPTION:${escapeIcsText(item.notes)}`);
          }
          lines.push(
            ...buildValarmLines(
              item.cumulativeReminders,
              m.date,
              item.defaultReminderTime,
              milestoneSummary,
              this.tzOffsetMinutes,
            ),
          );
          lines.push('END:VEVENT');
        }
      }
    }

    lines.push('END:VCALENDAR');
    return lines.map((l) => foldIcsLine(l)).join('\r\n') + '\r\n';
  }
}
