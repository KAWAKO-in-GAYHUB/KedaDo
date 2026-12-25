import 'dart:math' as math;
import 'package:lunar/lunar.dart';
import '../models/models.dart';
import '../utils/date_utils.dart';

class CountdownSummary {
  const CountdownSummary({
    required this.nextOccurrenceDate,
    required this.daysRemaining,
    required this.nextOrdinal,
    required this.label,
  });

  final String nextOccurrenceDate;
  final int daysRemaining;
  final int? nextOrdinal;
  final String label;
}

class CumulativeMilestoneInfo {
  const CumulativeMilestoneInfo({
    required this.milestoneDays,
    required this.date,
    required this.daysRemaining,
    required this.label,
  });

  final int milestoneDays;
  final String date;
  final int daysRemaining;
  final String label;
}

class CumulativeSummary {
  const CumulativeSummary({
    required this.originSolarDate,
    required this.elapsedDays,
    required this.label,
    required this.nextMilestone,
  });

  final String originSolarDate;
  final int elapsedDays;
  final String label;
  final CumulativeMilestoneInfo? nextMilestone;
}

class SpecialDayEvaluation {
  const SpecialDayEvaluation({
    required this.item,
    required this.originSolarDate,
    required this.countdown,
    required this.cumulative,
  });

  final SpecialDay item;
  final String? originSolarDate;
  final CountdownSummary? countdown;
  final CumulativeSummary? cumulative;
}

class LunarDateInfo {
  const LunarDateInfo({
    required this.lunarYear,
    required this.lunarMonth,
    required this.lunarDay,
    required this.isLeapMonth,
    required this.lunarMonthName,
    required this.lunarDayName,
    required this.isLastDayOfLunarMonth,
    required this.solarTerm,
  });

  final int lunarYear;
  final int lunarMonth;
  final int lunarDay;
  final bool isLeapMonth;
  final String lunarMonthName;
  final String lunarDayName;
  final bool isLastDayOfLunarMonth;
  final String? solarTerm;
}

class SpecialDayEngine {
  static String? resolveOriginSolarDate(SpecialDay item) {
    final year = item.originYear;
    if (year == null) return null;
    if (item.calendarType == CalendarType.solar) {
      final maxDay = KedaDateUtils.daysInSolarMonth(year, item.originMonth);
      return KedaDateUtils.formatDate(
        year,
        item.originMonth,
        math.min(item.originDay, maxDay),
      );
    }

    final targetMonth = item.isLeapMonth ? -item.originMonth : item.originMonth;
    final lm = LunarMonth.fromYm(year, targetMonth) ??
        LunarMonth.fromYm(year, item.originMonth);
    final actualMonth = LunarMonth.fromYm(year, targetMonth) != null
        ? targetMonth
        : item.originMonth;
    final maxDay = lm?.getDayCount() ?? 29;
    final solar = Lunar.fromYmd(
      year,
      actualMonth,
      math.min(item.originDay, maxDay),
    ).getSolar();
    return KedaDateUtils.formatDate(
      solar.getYear(),
      solar.getMonth(),
      solar.getDay(),
    );
  }

  static String resolveSolarOccurrenceInYear(int year, int month, int day) {
    final maxDay = KedaDateUtils.daysInSolarMonth(year, month);
    return KedaDateUtils.formatDate(year, month, math.min(day, maxDay));
  }

  static String resolveLunarOccurrenceInLunarYear(
    int lunarYear,
    int originMonth,
    int originDay,
    bool isLeapMonth,
    LeapMonthPolicy policy,
  ) {
    final ly = LunarYear.fromYear(lunarYear);
    final useLeap = isLeapMonth &&
        policy == LeapMonthPolicy.leapThenNormal &&
        ly.getLeapMonth() == originMonth;
    final targetMonth = useLeap ? -originMonth : originMonth;
    final lm = LunarMonth.fromYm(lunarYear, targetMonth);
    final maxDay = lm?.getDayCount() ?? 29;
    final solar = Lunar.fromYmd(
      lunarYear,
      targetMonth,
      math.min(originDay, maxDay),
    ).getSolar();
    return KedaDateUtils.formatDate(
      solar.getYear(),
      solar.getMonth(),
      solar.getDay(),
    );
  }

  static CountdownSummary? findNextCountdown(
    SpecialDay item,
    String referenceDate,
  ) {
    final refYear = int.parse(referenceDate.substring(0, 4));
    String? nextDate;
    int occurrenceYear = refYear;

    if (item.calendarType == CalendarType.solar) {
      final startYear = item.originYear != null
          ? math.max(refYear, item.originYear!)
          : refYear;
      for (var y = startYear; y <= startYear + 2; y++) {
        if (y > 2100) continue;
        final candidate =
            resolveSolarOccurrenceInYear(y, item.originMonth, item.originDay);
        if (KedaDateUtils.diffDays(candidate, referenceDate) >= 0) {
          nextDate = candidate;
          occurrenceYear = y;
          break;
        }
      }
      if (nextDate == null) return null;
    } else {
      final startLunarYear = item.originYear != null
          ? math.max(refYear - 1, item.originYear!)
          : refYear - 1;
      final candidates = <(String date, int lunarYear)>[];
      for (var ly = startLunarYear; ly <= startLunarYear + 3; ly++) {
        if (ly < 1900 || ly > 2100) continue;
        if (item.originYear != null && ly < item.originYear!) continue;
        final date = resolveLunarOccurrenceInLunarYear(
          ly,
          item.originMonth,
          item.originDay,
          item.isLeapMonth,
          item.leapMonthPolicy,
        );
        if (KedaDateUtils.diffDays(date, referenceDate) >= 0) {
          candidates.add((date, ly));
        }
      }
      candidates.sort(
        (a, b) => KedaDateUtils.diffDays(a.$1, b.$1),
      );
      if (candidates.isEmpty) {
        return null;
      }
      nextDate = candidates.first.$1;
      occurrenceYear = candidates.first.$2;
    }

    final daysRemaining = KedaDateUtils.diffDays(nextDate, referenceDate);
    final nextOrdinal =
        item.originYear != null ? occurrenceYear - item.originYear! : null;

    String label;
    if (item.type == SpecialDayType.birthday) {
      final suffix =
          nextOrdinal != null && nextOrdinal > 0 ? '$nextOrdinal岁生日' : '生日';
      label = daysRemaining == 0
          ? '今天是${item.title}$suffix'
          : '还有 $daysRemaining 天是${item.title}$suffix';
    } else {
      final suffix =
          nextOrdinal != null && nextOrdinal > 0 ? ' $nextOrdinal 周年' : '';
      label = daysRemaining == 0
          ? '今天是${item.title}$suffix'
          : '还有 $daysRemaining 天是${item.title}$suffix';
    }

    return CountdownSummary(
      nextOccurrenceDate: nextDate,
      daysRemaining: daysRemaining,
      nextOrdinal: nextOrdinal,
      label: label,
    );
  }

  /// 列出指定日期区间 [startDate, endDate] 内命中的所有倒数日发生日期（支持跨多年大提前量提醒）
  static List<CountdownSummary> listCountdownOccurrencesInRange(
    SpecialDay item,
    String startDate,
    String endDate,
  ) {
    final startY = int.parse(startDate.substring(0, 4));
    final endY = int.parse(endDate.substring(0, 4));
    final minYear = math.max(
      1900,
      item.originYear != null
          ? math.max(startY - 1, item.originYear!)
          : startY - 1,
    );
    final maxYear = math.min(2100, endY + 1);
    final seen = <String>{};
    final results = <CountdownSummary>[];

    for (var y = minYear; y <= maxYear; y++) {
      final occDate = item.calendarType == CalendarType.solar
          ? resolveSolarOccurrenceInYear(y, item.originMonth, item.originDay)
          : resolveLunarOccurrenceInLunarYear(
              y,
              item.originMonth,
              item.originDay,
              item.isLeapMonth,
              item.leapMonthPolicy,
            );
      if (seen.contains(occDate)) continue;
      if (KedaDateUtils.diffDays(occDate, startDate) >= 0 &&
          KedaDateUtils.diffDays(endDate, occDate) >= 0) {
        seen.add(occDate);
        final daysRemaining = KedaDateUtils.diffDays(occDate, startDate);
        final nextOrdinal =
            item.originYear != null ? y - item.originYear! : null;
        String label;
        if (item.type == SpecialDayType.birthday) {
          final suffix =
              nextOrdinal != null && nextOrdinal > 0 ? '$nextOrdinal岁生日' : '生日';
          label = daysRemaining == 0
              ? '今天是${item.title}$suffix'
              : '还有 $daysRemaining 天是${item.title}$suffix';
        } else {
          final suffix =
              nextOrdinal != null && nextOrdinal > 0 ? ' $nextOrdinal 周年' : '';
          label = daysRemaining == 0
              ? '今天是${item.title}$suffix'
              : '还有 $daysRemaining 天是${item.title}$suffix';
        }
        results.add(
          CountdownSummary(
            nextOccurrenceDate: occDate,
            daysRemaining: daysRemaining,
            nextOrdinal: nextOrdinal,
            label: label,
          ),
        );
      }
    }

    results.sort(
      (a, b) => KedaDateUtils.diffDays(
        a.nextOccurrenceDate,
        b.nextOccurrenceDate,
      ),
    );
    return results;
  }

  static String getMilestoneDate(
    String originSolarDate,
    int milestoneDays,
    bool includeStartDay,
  ) {
    final offset = includeStartDay ? milestoneDays - 1 : milestoneDays;
    return KedaDateUtils.addDays(originSolarDate, offset);
  }

  static List<CumulativeMilestoneInfo> listMilestonesInRange(
    SpecialDay item,
    String startDate,
    String endDate,
  ) {
    if (!item.enableCumulative) return [];
    final originSolar = resolveOriginSolarDate(item);
    if (originSolar == null) return [];

    final set = <int>{};
    for (final m in item.cumulativeMilestones) {
      if (m >= 1) set.add(m);
    }

    final step = item.cumulativeIntervalDays;
    if (step != null && step > 0) {
      final rawStart = KedaDateUtils.diffDays(startDate, originSolar) +
          (item.cumulativeIncludeStartDay ? 1 : 0);
      final rawEnd = KedaDateUtils.diffDays(endDate, originSolar) +
          (item.cumulativeIncludeStartDay ? 1 : 0);
      if (rawEnd >= step) {
        final first = math.max(1, (math.max(1, rawStart) / step).ceil());
        final last = rawEnd ~/ step;
        for (var k = first; k <= last; k++) {
          set.add(k * step);
        }
      }
    }

    final sorted = set.toList()..sort();
    final results = <CumulativeMilestoneInfo>[];
    for (final m in sorted) {
      final date = getMilestoneDate(
        originSolar,
        m,
        item.cumulativeIncludeStartDay,
      );
      if (KedaDateUtils.diffDays(date, startDate) >= 0 &&
          KedaDateUtils.diffDays(endDate, date) >= 0) {
        results.add(
          CumulativeMilestoneInfo(
            milestoneDays: m,
            date: date,
            daysRemaining: KedaDateUtils.diffDays(date, startDate),
            label: '${item.title} 第 $m 天',
          ),
        );
      }
    }
    return results;
  }

  static CumulativeSummary? evaluateCumulative(
    SpecialDay item,
    String referenceDate,
  ) {
    if (!item.enableCumulative) return null;
    final originSolar = resolveOriginSolarDate(item);
    if (originSolar == null) return null;

    final rawDiff = KedaDateUtils.diffDays(referenceDate, originSolar);
    final elapsedDays = rawDiff < 0
        ? rawDiff
        : (item.cumulativeIncludeStartDay ? rawDiff + 1 : rawDiff);

    final candidates = <int>[];
    for (final m in item.cumulativeMilestones) {
      final mDate =
          getMilestoneDate(originSolar, m, item.cumulativeIncludeStartDay);
      if (KedaDateUtils.diffDays(mDate, referenceDate) >= 0) {
        candidates.add(m);
      }
    }

    final step = item.cumulativeIntervalDays;
    if (step != null && step > 0) {
      final target = math.max(1, elapsedDays);
      final nextMultiple = (target / step).ceil() * step;
      candidates.add(nextMultiple);
    }

    CumulativeMilestoneInfo? nextMilestone;
    if (candidates.isNotEmpty) {
      candidates.sort();
      final earliest = candidates.first;
      final mDate = getMilestoneDate(
        originSolar,
        earliest,
        item.cumulativeIncludeStartDay,
      );
      final remain = KedaDateUtils.diffDays(mDate, referenceDate);
      nextMilestone = CumulativeMilestoneInfo(
        milestoneDays: earliest,
        date: mDate,
        daysRemaining: remain,
        label: remain == 0
            ? '今天是${item.title}第 $earliest 天'
            : '还有 $remain 天满 $earliest 天',
      );
    }

    final label = elapsedDays >= 0
        ? '${item.title} 已经 $elapsedDays 天'
        : '距离${item.title}开始还有 ${elapsedDays.abs()} 天';

    return CumulativeSummary(
      originSolarDate: originSolar,
      elapsedDays: elapsedDays,
      label: label,
      nextMilestone: nextMilestone,
    );
  }

  static SpecialDayEvaluation evaluate(SpecialDay item, String referenceDate) {
    return SpecialDayEvaluation(
      item: item,
      originSolarDate: resolveOriginSolarDate(item),
      countdown:
          item.enableCountdown ? findNextCountdown(item, referenceDate) : null,
      cumulative:
          item.enableCumulative ? evaluateCumulative(item, referenceDate) : null,
    );
  }

  static LunarDateInfo getLunarAndTermInfo(String dateStr) {
    final parts = dateStr.split('-');
    final solar = Solar.fromYmd(
      int.parse(parts[0]),
      int.parse(parts[1]),
      int.parse(parts[2]),
    );
    final lunar = solar.getLunar();
    final rawMonth = lunar.getMonth();
    final isLeap = rawMonth < 0;
    final lm = LunarMonth.fromYm(lunar.getYear(), rawMonth);
    final daysInMonth = lm?.getDayCount() ?? 29;
    final jieQi = lunar.getJieQi();

    final rawMonthName = lunar.getMonthInChinese();
    final lunarMonthName = rawMonthName.startsWith('闰')
        ? '$rawMonthName月'
        : '${isLeap ? '闰' : ''}$rawMonthName月';

    return LunarDateInfo(
      lunarYear: lunar.getYear(),
      lunarMonth: rawMonth.abs(),
      lunarDay: lunar.getDay(),
      isLeapMonth: isLeap,
      lunarMonthName: lunarMonthName,
      lunarDayName: lunar.getDayInChinese(),
      isLastDayOfLunarMonth: lunar.getDay() == daysInMonth,
      solarTerm: jieQi.isNotEmpty ? jieQi : null,
    );
  }

  static String formatOriginDisplay(SpecialDay item) {
    if (item.calendarType == CalendarType.solar) {
      final y = item.originYear != null ? '${item.originYear}年' : '';
      return '公历 $y${item.originMonth}月${item.originDay}日';
    }
    const monthNames = [
      '',
      '正月',
      '二月',
      '三月',
      '四月',
      '五月',
      '六月',
      '七月',
      '八月',
      '九月',
      '十月',
      '冬月',
      '腊月',
    ];
    final mName = item.originMonth >= 1 && item.originMonth <= 12
        ? monthNames[item.originMonth]
        : '${item.originMonth}月';
    final y = item.originYear != null ? '${item.originYear}年' : '';
    final leap = item.isLeapMonth ? '闰' : '';
    return '农历 $y$leap$mName${_lunarDayName(item.originDay)}';
  }

  static String _lunarDayName(int day) {
    const names = [
      '',
      '初一',
      '初二',
      '初三',
      '初四',
      '初五',
      '初六',
      '初七',
      '初八',
      '初九',
      '初十',
      '十一',
      '十二',
      '十三',
      '十四',
      '十五',
      '十六',
      '十七',
      '十八',
      '十九',
      '二十',
      '廿一',
      '廿二',
      '廿三',
      '廿四',
      '廿五',
      '廿六',
      '廿七',
      '廿八',
      '廿九',
      '三十',
    ];
    return day >= 1 && day <= 30 ? names[day] : '$day日';
  }
}
