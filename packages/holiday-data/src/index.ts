export type HolidayBadgeType = 'off' | 'work';

export interface StatutoryDayEntry {
  date: string; // YYYY-MM-DD
  name: string;
  type: HolidayBadgeType; // 'off' = 休, 'work' = 班
}

export interface HolidayYearSchedule {
  year: number;
  region: 'CN';
  source: string;
  updatedAt: string;
  days: Record<string, StatutoryDayEntry>;
}

export interface FixedSolarFestival {
  month: number;
  day: number;
  name: string;
  category: 'cn_public' | 'cn_common' | 'international';
}

export interface NthWeekdayFestival {
  month: number;
  weekday: number; // 0=Sun ... 6=Sat
  nth: number; // 1-based (e.g., 2nd Sunday)
  name: string;
  category: 'international';
}

export interface FixedLunarFestival {
  month: number;
  day: number; // 0 means last day of month (除夕 = 12月最后一天)
  name: string;
  category: 'cn_traditional';
}

/**
 * 中国大陆常用公历国内外节日
 */
export const FIXED_SOLAR_FESTIVALS: FixedSolarFestival[] = [
  { month: 1, day: 1, name: '元旦', category: 'cn_public' },
  { month: 2, day: 14, name: '情人节', category: 'international' },
  { month: 3, day: 8, name: '妇女节', category: 'cn_common' },
  { month: 3, day: 12, name: '植树节', category: 'cn_common' },
  { month: 4, day: 1, name: '愚人节', category: 'international' },
  { month: 5, day: 1, name: '劳动节', category: 'cn_public' },
  { month: 5, day: 4, name: '青年节', category: 'cn_common' },
  { month: 6, day: 1, name: '儿童节', category: 'cn_common' },
  { month: 7, day: 1, name: '建党节', category: 'cn_common' },
  { month: 8, day: 1, name: '建军节', category: 'cn_common' },
  { month: 9, day: 10, name: '教师节', category: 'cn_common' },
  { month: 10, day: 1, name: '国庆节', category: 'cn_public' },
  { month: 10, day: 31, name: '万圣夜', category: 'international' },
  { month: 11, day: 1, name: '万圣节', category: 'international' },
  { month: 12, day: 24, name: '平安夜', category: 'international' },
  { month: 12, day: 25, name: '圣诞节', category: 'international' },
];

/**
 * 按“第几个星期几”计算的常用国际节日
 */
export const NTH_WEEKDAY_FESTIVALS: NthWeekdayFestival[] = [
  { month: 5, weekday: 0, nth: 2, name: '母亲节', category: 'international' },
  { month: 6, weekday: 0, nth: 3, name: '父亲节', category: 'international' },
  { month: 11, weekday: 4, nth: 4, name: '感恩节', category: 'international' },
];

/**
 * 中国传统农历节日（day=0 表示腊月最后一天，自动适配腊月廿九/三十除夕）
 */
export const FIXED_LUNAR_FESTIVALS: FixedLunarFestival[] = [
  { month: 1, day: 1, name: '春节', category: 'cn_traditional' },
  { month: 1, day: 15, name: '元宵节', category: 'cn_traditional' },
  { month: 2, day: 2, name: '龙抬头', category: 'cn_traditional' },
  { month: 5, day: 5, name: '端午节', category: 'cn_traditional' },
  { month: 7, day: 7, name: '七夕', category: 'cn_traditional' },
  { month: 7, day: 15, name: '中元节', category: 'cn_traditional' },
  { month: 8, day: 15, name: '中秋节', category: 'cn_traditional' },
  { month: 9, day: 9, name: '重阳节', category: 'cn_traditional' },
  { month: 12, day: 8, name: '腊八节', category: 'cn_traditional' },
  { month: 12, day: 23, name: '北方小年', category: 'cn_traditional' },
  { month: 12, day: 24, name: '南方小年', category: 'cn_traditional' },
  { month: 12, day: 0, name: '除夕', category: 'cn_traditional' },
];

function buildDayMap(entries: Array<[string, string, HolidayBadgeType]>): Record<string, StatutoryDayEntry> {
  const map: Record<string, StatutoryDayEntry> = {};
  for (const [date, name, type] of entries) {
    map[date] = { date, name, type };
  }
  return map;
}

/**
 * 中国大陆 2025 年法定节假日与调休安排
 */
export const CN_HOLIDAYS_2025: HolidayYearSchedule = {
  year: 2025,
  region: 'CN',
  source: '国务院办公厅关于2025年部分节假日安排的通知',
  updatedAt: '2025-01-01',
  days: buildDayMap([
    ['2025-01-01', '元旦', 'off'],
    ['2025-01-26', '春节调休', 'work'],
    ['2025-01-28', '春节', 'off'],
    ['2025-01-29', '春节', 'off'],
    ['2025-01-30', '春节', 'off'],
    ['2025-01-31', '春节', 'off'],
    ['2025-02-01', '春节', 'off'],
    ['2025-02-02', '春节', 'off'],
    ['2025-02-03', '春节', 'off'],
    ['2025-02-04', '春节', 'off'],
    ['2025-02-08', '春节调休', 'work'],
    ['2025-04-04', '清明节', 'off'],
    ['2025-04-05', '清明节', 'off'],
    ['2025-04-06', '清明节', 'off'],
    ['2025-04-27', '劳动节调休', 'work'],
    ['2025-05-01', '劳动节', 'off'],
    ['2025-05-02', '劳动节', 'off'],
    ['2025-05-03', '劳动节', 'off'],
    ['2025-05-04', '劳动节', 'off'],
    ['2025-05-05', '劳动节', 'off'],
    ['2025-05-31', '端午节', 'off'],
    ['2025-06-01', '端午节', 'off'],
    ['2025-06-02', '端午节', 'off'],
    ['2025-09-28', '国庆中秋调休', 'work'],
    ['2025-10-01', '国庆中秋', 'off'],
    ['2025-10-02', '国庆中秋', 'off'],
    ['2025-10-03', '国庆中秋', 'off'],
    ['2025-10-04', '国庆中秋', 'off'],
    ['2025-10-05', '国庆中秋', 'off'],
    ['2025-10-06', '国庆中秋', 'off'],
    ['2025-10-07', '国庆中秋', 'off'],
    ['2025-10-08', '国庆中秋', 'off'],
    ['2025-10-11', '国庆中秋调休', 'work'],
  ]),
};

/**
 * 中国大陆 2026 年法定节假日与调休安排
 */
export const CN_HOLIDAYS_2026: HolidayYearSchedule = {
  year: 2026,
  region: 'CN',
  source: '国务院办公厅关于2026年部分节假日安排的通知',
  updatedAt: '2026-01-01',
  days: buildDayMap([
    ['2026-01-01', '元旦', 'off'],
    ['2026-01-02', '元旦', 'off'],
    ['2026-01-03', '元旦', 'off'],
    ['2026-01-04', '元旦调休', 'work'],
    ['2026-02-14', '春节调休', 'work'],
    ['2026-02-15', '春节', 'off'],
    ['2026-02-16', '春节', 'off'],
    ['2026-02-17', '春节', 'off'],
    ['2026-02-18', '春节', 'off'],
    ['2026-02-19', '春节', 'off'],
    ['2026-02-20', '春节', 'off'],
    ['2026-02-21', '春节', 'off'],
    ['2026-02-22', '春节', 'off'],
    ['2026-02-23', '春节', 'off'],
    ['2026-02-28', '春节调休', 'work'],
    ['2026-04-04', '清明节', 'off'],
    ['2026-04-05', '清明节', 'off'],
    ['2026-04-06', '清明节', 'off'],
    ['2026-05-01', '劳动节', 'off'],
    ['2026-05-02', '劳动节', 'off'],
    ['2026-05-03', '劳动节', 'off'],
    ['2026-05-04', '劳动节', 'off'],
    ['2026-05-05', '劳动节', 'off'],
    ['2026-05-09', '劳动节调休', 'work'],
    ['2026-06-19', '端午节', 'off'],
    ['2026-06-20', '端午节', 'off'],
    ['2026-06-21', '端午节', 'off'],
    ['2026-09-20', '国庆节调休', 'work'],
    ['2026-09-25', '中秋节', 'off'],
    ['2026-09-26', '中秋节', 'off'],
    ['2026-09-27', '中秋节', 'off'],
    ['2026-10-01', '国庆节', 'off'],
    ['2026-10-02', '国庆节', 'off'],
    ['2026-10-03', '国庆节', 'off'],
    ['2026-10-04', '国庆节', 'off'],
    ['2026-10-05', '国庆节', 'off'],
    ['2026-10-06', '国庆节', 'off'],
    ['2026-10-07', '国庆节', 'off'],
    ['2026-10-10', '国庆节调休', 'work'],
  ]),
};

/**
 * 中国大陆 2027 年法定节假日与调休安排
 */
export const CN_HOLIDAYS_2027: HolidayYearSchedule = {
  year: 2027,
  region: 'CN',
  source: '国务院办公厅关于2027年部分节假日安排的通知',
  updatedAt: '2026-11-05',
  days: buildDayMap([
    ['2027-01-01', '元旦', 'off'],
    ['2027-01-02', '元旦', 'off'],
    ['2027-01-03', '元旦', 'off'],
    ['2027-01-31', '春节调休', 'work'],
    ['2027-02-05', '春节', 'off'],
    ['2027-02-06', '春节', 'off'],
    ['2027-02-07', '春节', 'off'],
    ['2027-02-08', '春节', 'off'],
    ['2027-02-09', '春节', 'off'],
    ['2027-02-10', '春节', 'off'],
    ['2027-02-11', '春节', 'off'],
    ['2027-02-12', '春节', 'off'],
    ['2027-02-13', '春节', 'off'],
    ['2027-02-14', '春节调休', 'work'],
    ['2027-04-03', '清明节', 'off'],
    ['2027-04-04', '清明节', 'off'],
    ['2027-04-05', '清明节', 'off'],
    ['2027-05-01', '劳动节', 'off'],
    ['2027-05-02', '劳动节', 'off'],
    ['2027-05-03', '劳动节', 'off'],
    ['2027-05-04', '劳动节', 'off'],
    ['2027-05-05', '劳动节', 'off'],
    ['2027-05-08', '劳动节调休', 'work'],
    ['2027-06-09', '端午节', 'off'],
    ['2027-09-15', '中秋节', 'off'],
    ['2027-09-26', '国庆节调休', 'work'],
    ['2027-10-01', '国庆节', 'off'],
    ['2027-10-02', '国庆节', 'off'],
    ['2027-10-03', '国庆节', 'off'],
    ['2027-10-04', '国庆节', 'off'],
    ['2027-10-05', '国庆节', 'off'],
    ['2027-10-06', '国庆节', 'off'],
    ['2027-10-07', '国庆节', 'off'],
    ['2027-10-09', '国庆节调休', 'work'],
  ]),
};

export const BUILTIN_CN_HOLIDAYS: Record<number, HolidayYearSchedule> = {
  2025: CN_HOLIDAYS_2025,
  2026: CN_HOLIDAYS_2026,
  2027: CN_HOLIDAYS_2027,
};

export function getBuiltinHolidayYear(year: number): HolidayYearSchedule | null {
  return BUILTIN_CN_HOLIDAYS[year] ?? null;
}

export function getStatutoryDayBadge(
  dateStr: string,
  overrides?: Record<number, HolidayYearSchedule>,
): StatutoryDayEntry | null {
  const year = Number(dateStr.slice(0, 4));
  const schedule = overrides?.[year] ?? BUILTIN_CN_HOLIDAYS[year];
  if (!schedule) return null;
  return schedule.days[dateStr] ?? null;
}
