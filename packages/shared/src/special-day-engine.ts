import { Lunar, LunarMonth, LunarYear, Solar } from 'lunar-typescript';
import {
  addDays,
  diffDays,
  formatDateStr,
  getDaysInSolarMonth,
  parseDateStr,
} from './date-utils.js';
import type { LeapMonthPolicy, SpecialDay } from './schemas.js';

export interface CountdownSummary {
  nextOccurrenceDate: string; // YYYY-MM-DD (公历)
  daysRemaining: number; // >= 0
  /** 若有 originYear，表示第几周年/几岁生日 */
  nextOrdinal: number | null;
  label: string;
}

export interface CumulativeMilestoneInfo {
  milestoneDays: number;
  date: string; // YYYY-MM-DD (公历)
  daysRemaining: number; // >= 0
  label: string;
}

export interface CumulativeSummary {
  originSolarDate: string; // YYYY-MM-DD
  /** 截至参考日已累计天数（若起始日在未来则为负） */
  elapsedDays: number;
  label: string;
  nextMilestone: CumulativeMilestoneInfo | null;
}

export interface SpecialDayEvaluation {
  item: SpecialDay;
  originSolarDate: string | null;
  countdown: CountdownSummary | null;
  cumulative: CumulativeSummary | null;
}

/**
 * 将给定的公历/农历原始日期转为公历 YYYY-MM-DD（仅当 originYear 存在时有意义）
 */
export function resolveOriginSolarDate(item: Pick<
  SpecialDay,
  'calendarType' | 'originYear' | 'originMonth' | 'originDay' | 'isLeapMonth'
>): string | null {
  if (item.originYear === null) {
    return null;
  }
  if (item.calendarType === 'solar') {
    const maxDay = getDaysInSolarMonth(item.originYear, item.originMonth);
    const clampedDay = Math.min(item.originDay, maxDay);
    return formatDateStr(item.originYear, item.originMonth, clampedDay);
  }
  const monthNum = item.isLeapMonth ? -item.originMonth : item.originMonth;
  const lunarMonth = LunarMonth.fromYm(item.originYear, monthNum);
  const actualMonth = lunarMonth ? monthNum : item.originMonth;
  const maxDay = (lunarMonth ?? LunarMonth.fromYm(item.originYear, item.originMonth))?.getDayCount() ?? 29;
  const clampedDay = Math.min(item.originDay, maxDay);
  const solar = Lunar.fromYmd(item.originYear, actualMonth, clampedDay).getSolar();
  return formatDateStr(solar.getYear(), solar.getMonth(), solar.getDay());
}

/**
 * 将某个公历年份下的公历纪念日/生日映射到 YYYY-MM-DD（处理 2 月 29 日在平年落到 2 月 28 日）
 */
export function resolveSolarOccurrenceInYear(
  targetYear: number,
  month: number,
  day: number,
): string {
  const maxDay = getDaysInSolarMonth(targetYear, month);
  return formatDateStr(targetYear, month, Math.min(day, maxDay));
}

/**
 * 将某个农历年份下的农历纪念日/生日映射到公历 YYYY-MM-DD
 * - 处理闰月策略：
 *   - leap_then_normal：原始为闰月时，当年有该闰月则过闰月，无则过正月初同月
 *   - normal_only：始终过正月初同月
 * - 处理小月：例如农历腊月三十在无三十的年份自动回退到腊月廿九
 */
export function resolveLunarOccurrenceInLunarYear(
  lunarYear: number,
  originMonth: number,
  originDay: number,
  isLeapMonth: boolean,
  leapMonthPolicy: LeapMonthPolicy = 'leap_then_normal',
): string {
  const ly = LunarYear.fromYear(lunarYear);
  const yearLeapMonth = ly.getLeapMonth();
  const useLeap =
    isLeapMonth &&
    leapMonthPolicy === 'leap_then_normal' &&
    yearLeapMonth === originMonth;

  const targetMonth = useLeap ? -originMonth : originMonth;
  const lm = LunarMonth.fromYm(lunarYear, targetMonth);
  const maxDay = lm ? lm.getDayCount() : 29;
  const clampedDay = Math.min(originDay, maxDay);
  const solar = Lunar.fromYmd(lunarYear, targetMonth, clampedDay).getSolar();
  return formatDateStr(solar.getYear(), solar.getMonth(), solar.getDay());
}

/**
 * 查找参考日（含当天）之后的下一个纪念日/生日公历日期
 */
export function findNextCountdownOccurrence(
  item: Pick<
    SpecialDay,
    | 'type'
    | 'title'
    | 'calendarType'
    | 'originYear'
    | 'originMonth'
    | 'originDay'
    | 'isLeapMonth'
    | 'leapMonthPolicy'
  >,
  referenceDate: string,
): CountdownSummary | null {
  const { year: refYear } = parseDateStr(referenceDate);

  let nextDate = '';
  let occurrenceYear = refYear;

  if (item.calendarType === 'solar') {
    const startYear = item.originYear !== null ? Math.max(refYear, item.originYear) : refYear;
    for (let y = startYear; y <= startYear + 2; y++) {
      if (y > 2100) continue;
      const candidate = resolveSolarOccurrenceInYear(y, item.originMonth, item.originDay);
      if (diffDays(candidate, referenceDate) >= 0) {
        nextDate = candidate;
        occurrenceYear = y;
        break;
      }
    }
    if (!nextDate) return null;
  } else {
    // 农历年可能跨公历前后一年，起始扫描年取 max(refYear - 1, originYear) 向后扫 4 年，
    // 确保即便 originYear 在遥远未来（如 2030）也能准确命中；若超出 2100 历表上限则返回 null 而非负倒数。
    const startLunarYear =
      item.originYear !== null ? Math.max(refYear - 1, item.originYear) : refYear - 1;
    const candidates: Array<{ date: string; lunarYear: number }> = [];
    for (let ly = startLunarYear; ly <= startLunarYear + 3; ly++) {
      if (ly < 1900 || ly > 2100) continue;
      if (item.originYear !== null && ly < item.originYear) continue;
      const date = resolveLunarOccurrenceInLunarYear(
        ly,
        item.originMonth,
        item.originDay,
        item.isLeapMonth,
        item.leapMonthPolicy,
      );
      if (diffDays(date, referenceDate) >= 0) {
        candidates.push({ date, lunarYear: ly });
      }
    }
    candidates.sort((a, b) => diffDays(a.date, b.date));
    if (candidates.length === 0) {
      return null;
    }
    const chosen = candidates[0];
    nextDate = chosen.date;
    occurrenceYear = chosen.lunarYear;
  }

  const daysRemaining = diffDays(nextDate, referenceDate);
  const nextOrdinal = item.originYear !== null ? occurrenceYear - item.originYear : null;

  let label: string;
  if (item.type === 'birthday') {
    const suffix = nextOrdinal !== null && nextOrdinal > 0 ? `${nextOrdinal}岁生日` : '生日';
    label =
      daysRemaining === 0
        ? `今天是${item.title}${suffix}`
        : `还有 ${daysRemaining} 天是${item.title}${suffix}`;
  } else {
    const suffix = nextOrdinal !== null && nextOrdinal > 0 ? ` ${nextOrdinal} 周年` : '';
    label =
      daysRemaining === 0
        ? `今天是${item.title}${suffix}`
        : `还有 ${daysRemaining} 天是${item.title}${suffix}`;
  }

  return {
    nextOccurrenceDate: nextDate,
    daysRemaining,
    nextOrdinal,
    label,
  };
}

/**
 * 列出指定公历日期区间 [startDate, endDate] 内命中的所有倒数周年/生日发生日期（支持跨多年大提前量提醒）
 */
export function listCountdownOccurrencesInRange(
  item: Pick<
    SpecialDay,
    | 'type'
    | 'title'
    | 'calendarType'
    | 'originYear'
    | 'originMonth'
    | 'originDay'
    | 'isLeapMonth'
    | 'leapMonthPolicy'
  >,
  startDate: string,
  endDate: string,
): CountdownSummary[] {
  const startY = parseDateStr(startDate).year;
  const endY = parseDateStr(endDate).year;
  const minYear = Math.max(
    1900,
    item.originYear !== null ? Math.max(startY - 1, item.originYear) : startY - 1,
  );
  const maxYear = Math.min(2100, endY + 1);
  const seen = new Set<string>();
  const results: CountdownSummary[] = [];

  for (let y = minYear; y <= maxYear; y++) {
    const occDate =
      item.calendarType === 'solar'
        ? resolveSolarOccurrenceInYear(y, item.originMonth, item.originDay)
        : resolveLunarOccurrenceInLunarYear(
            y,
            item.originMonth,
            item.originDay,
            item.isLeapMonth,
            item.leapMonthPolicy,
          );
    if (seen.has(occDate)) continue;
    if (diffDays(occDate, startDate) >= 0 && diffDays(endDate, occDate) >= 0) {
      seen.add(occDate);
      const daysRemaining = diffDays(occDate, startDate);
      const nextOrdinal = item.originYear !== null ? y - item.originYear : null;
      let label: string;
      if (item.type === 'birthday') {
        const suffix = nextOrdinal !== null && nextOrdinal > 0 ? `${nextOrdinal}岁生日` : '生日';
        label =
          daysRemaining === 0
            ? `今天是${item.title}${suffix}`
            : `还有 ${daysRemaining} 天是${item.title}${suffix}`;
      } else {
        const suffix = nextOrdinal !== null && nextOrdinal > 0 ? ` ${nextOrdinal} 周年` : '';
        label =
          daysRemaining === 0
            ? `今天是${item.title}${suffix}`
            : `还有 ${daysRemaining} 天是${item.title}${suffix}`;
      }
      results.push({
        nextOccurrenceDate: occDate,
        daysRemaining,
        nextOrdinal,
        label,
      });
    }
  }

  results.sort((a, b) => diffDays(a.nextOccurrenceDate, b.nextOccurrenceDate));
  return results;
}

/**
 * 计算起始日后第 milestoneDays 天对应的公历日期
 */
export function getMilestoneDate(
  originSolarDate: string,
  milestoneDays: number,
  includeStartDay: boolean,
): string {
  const offset = includeStartDay ? milestoneDays - 1 : milestoneDays;
  return addDays(originSolarDate, offset);
}

/**
 * 列出指定日期区间 [startDate, endDate] 内命中的所有累计日里程碑
 */
export function listCumulativeMilestonesInRange(
  item: SpecialDay,
  startDate: string,
  endDate: string,
): CumulativeMilestoneInfo[] {
  if (!item.enableCumulative) return [];
  const originSolar = resolveOriginSolarDate(item);
  if (!originSolar) return [];

  const milestoneSet = new Set<number>();

  // 1. 自定义里程碑
  for (const m of item.cumulativeMilestones) {
    if (m >= 1) milestoneSet.add(m);
  }

  // 2. 周期里程碑（如每 100 天）
  if (item.cumulativeIntervalDays && item.cumulativeIntervalDays > 0) {
    const step = item.cumulativeIntervalDays;
    const rawStartElapsed =
      diffDays(startDate, originSolar) + (item.cumulativeIncludeStartDay ? 1 : 0);
    const rawEndElapsed =
      diffDays(endDate, originSolar) + (item.cumulativeIncludeStartDay ? 1 : 0);

    if (rawEndElapsed >= step) {
      const firstMultiple = Math.max(1, Math.ceil(Math.max(1, rawStartElapsed) / step));
      const lastMultiple = Math.floor(rawEndElapsed / step);
      for (let k = firstMultiple; k <= lastMultiple; k++) {
        milestoneSet.add(k * step);
      }
    }
  }

  const results: CumulativeMilestoneInfo[] = [];
  for (const m of Array.from(milestoneSet).sort((a, b) => a - b)) {
    const date = getMilestoneDate(originSolar, m, item.cumulativeIncludeStartDay);
    if (diffDays(date, startDate) >= 0 && diffDays(endDate, date) >= 0) {
      results.push({
        milestoneDays: m,
        date,
        daysRemaining: diffDays(date, startDate),
        label: `${item.title} 第 ${m} 天`,
      });
    }
  }

  return results;
}

/**
 * 计算累计日摘要（已累计天数 + 下一个即将到来的里程碑）
 */
export function evaluateCumulativeSummary(
  item: SpecialDay,
  referenceDate: string,
): CumulativeSummary | null {
  if (!item.enableCumulative) return null;
  const originSolar = resolveOriginSolarDate(item);
  if (!originSolar) return null;

  const rawDiff = diffDays(referenceDate, originSolar);
  // 起始日在未来时（rawDiff < 0）保持真实差值，不加 +1，避免明天开始错报「已经 0 天」
  const elapsedDays =
    rawDiff < 0 ? rawDiff : item.cumulativeIncludeStartDay ? rawDiff + 1 : rawDiff;

  const candidateMilestones: number[] = [];

  for (const m of item.cumulativeMilestones) {
    const mDate = getMilestoneDate(originSolar, m, item.cumulativeIncludeStartDay);
    if (diffDays(mDate, referenceDate) >= 0) {
      candidateMilestones.push(m);
    }
  }

  if (item.cumulativeIntervalDays && item.cumulativeIntervalDays > 0) {
    const step = item.cumulativeIntervalDays;
    const targetElapsed = Math.max(1, elapsedDays);
    const nextMultiple = Math.ceil(targetElapsed / step) * step;
    candidateMilestones.push(nextMultiple);
  }

  let nextMilestone: CumulativeMilestoneInfo | null = null;
  if (candidateMilestones.length > 0) {
    const earliest = Math.min(...candidateMilestones);
    const mDate = getMilestoneDate(originSolar, earliest, item.cumulativeIncludeStartDay);
    const daysRemaining = diffDays(mDate, referenceDate);
    nextMilestone = {
      milestoneDays: earliest,
      date: mDate,
      daysRemaining,
      label:
        daysRemaining === 0
          ? `今天是${item.title}第 ${earliest} 天`
          : `还有 ${daysRemaining} 天满 ${earliest} 天`,
    };
  }

  const label =
    elapsedDays >= 0
      ? `${item.title} 已经 ${elapsedDays} 天`
      : `距离${item.title}开始还有 ${Math.abs(elapsedDays)} 天`;

  return {
    originSolarDate: originSolar,
    elapsedDays,
    label,
    nextMilestone,
  };
}

/**
 * 综合评估单个纪念日/生日在 referenceDate 视角下的所有展示信息
 */
export function evaluateSpecialDay(
  item: SpecialDay,
  referenceDate: string,
): SpecialDayEvaluation {
  const originSolarDate = resolveOriginSolarDate(item);
  const countdown = item.enableCountdown
    ? findNextCountdownOccurrence(item, referenceDate)
    : null;
  const cumulative = item.enableCumulative
    ? evaluateCumulativeSummary(item, referenceDate)
    : null;

  return {
    item,
    originSolarDate,
    countdown,
    cumulative,
  };
}

/**
 * 获取某公历日期对应的农历信息与节气（供月历小组件使用）
 */
export function getLunarAndTermInfo(dateStr: string): {
  lunarYear: number;
  lunarMonth: number;
  lunarDay: number;
  isLeapMonth: boolean;
  lunarMonthName: string;
  lunarDayName: string;
  isLastDayOfLunarMonth: boolean;
  solarTerm: string | null;
} {
  const { year, month, day } = parseDateStr(dateStr);
  const solar = Solar.fromYmd(year, month, day);
  const lunar = solar.getLunar();
  const lunarMonth = Math.abs(lunar.getMonth());
  const isLeapMonth = lunar.getMonth() < 0;
  const lm = LunarMonth.fromYm(lunar.getYear(), lunar.getMonth());
  const daysInLunarMonth = lm ? lm.getDayCount() : 29;
  const jieQi = lunar.getJieQi();

  const rawMonthChinese = lunar.getMonthInChinese();
  const lunarMonthName = rawMonthChinese.startsWith('闰')
    ? `${rawMonthChinese}月`
    : `${isLeapMonth ? '闰' : ''}${rawMonthChinese}月`;

  return {
    lunarYear: lunar.getYear(),
    lunarMonth,
    lunarDay: lunar.getDay(),
    isLeapMonth,
    lunarMonthName,
    lunarDayName: lunar.getDayInChinese(),
    isLastDayOfLunarMonth: lunar.getDay() === daysInLunarMonth,
    solarTerm: jieQi && jieQi.length > 0 ? jieQi : null,
  };
}
