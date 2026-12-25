const MS_PER_DAY = 86_400_000;

export interface ParsedDate {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatDateStr(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function isValidCalendarDate(dateStr: string): boolean {
  try {
    parseDateStr(dateStr);
    return true;
  } catch {
    return false;
  }
}

export function parseDateStr(dateStr: string): ParsedDate {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date string: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: ${dateStr}`);
  }
  return { year, month, day };
}

export function dateStrToUtcMs(dateStr: string): number {
  const { year, month, day } = parseDateStr(dateStr);
  return Date.UTC(year, month - 1, day);
}

export function utcMsToDateStr(utcMs: number): string {
  const d = new Date(utcMs);
  return formatDateStr(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function addDays(dateStr: string, deltaDays: number): string {
  return utcMsToDateStr(dateStrToUtcMs(dateStr) + deltaDays * MS_PER_DAY);
}

/** 返回 dateA - dateB 的天数差 */
export function diffDays(dateA: string, dateB: string): number {
  return Math.round((dateStrToUtcMs(dateA) - dateStrToUtcMs(dateB)) / MS_PER_DAY);
}

/** 0=Sunday ... 6=Saturday */
export function getWeekday(dateStr: string): number {
  return new Date(dateStrToUtcMs(dateStr)).getUTCDay();
}

export function getDaysInSolarMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * 根据当前 UTC 时间戳、时区偏移（分钟）和换日小时数，计算“今日”业务日期 YYYY-MM-DD。
 * 例如：UTC+8 (480) 且 rolloverHour=0；若 rolloverHour=4，则凌晨 02:30 仍视为前一天。
 */
export function getLogicalToday(
  nowMs: number = Date.now(),
  tzOffsetMinutes: number = 480,
  dayRolloverHour: number = 0,
): string {
  const shifted = new Date(
    nowMs + tzOffsetMinutes * 60_000 - dayRolloverHour * 3_600_000,
  );
  return formatDateStr(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  );
}

/**
 * 将本地日期 + 本地时刻（HH:mm）转换为 UTC 毫秒时间戳
 */
export function localDateTimeToUtcMs(
  dateStr: string,
  timeStr: string,
  tzOffsetMinutes: number = 480,
): number {
  const { year, month, day } = parseDateStr(dateStr);
  const [hourStr, minStr] = timeStr.split(':');
  const hour = Number(hourStr);
  const minute = Number(minStr);
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - tzOffsetMinutes * 60_000;
}

/**
 * 将 UTC 毫秒时间戳格式化为指定时区的 ISO 字符串（含偏移）
 */
export function formatUtcMsToLocalIso(utcMs: number, tzOffsetMinutes: number = 480): string {
  const d = new Date(utcMs + tzOffsetMinutes * 60_000);
  const sign = tzOffsetMinutes >= 0 ? '+' : '-';
  const absOffset = Math.abs(tzOffsetMinutes);
  const oh = pad2(Math.floor(absOffset / 60));
  const om = pad2(absOffset % 60);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}${sign}${oh}:${om}`;
}
