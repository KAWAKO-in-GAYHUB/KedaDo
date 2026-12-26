import '../models/models.dart';
import '../utils/date_utils.dart';
import 'holiday_data.dart';

enum DailyTaskViewState { overdue, dueToday, completedToday, upcoming }

class DailyTaskPresentation {
  const DailyTaskPresentation({
    required this.task,
    required this.state,
    required this.overdueDays,
  });

  final DailyTask task;
  final DailyTaskViewState state;
  final int overdueDays;
}

class CompleteDailyResult {
  const CompleteDailyResult({
    required this.nextDueDate,
    required this.completedTargetDate,
    required this.wasOverdue,
    required this.refreshedToToday,
  });

  final String nextDueDate;
  final String completedTargetDate;
  final bool wasOverdue;
  final bool refreshedToToday;
}

class DailyEngine {
  static const List<String> _weekdayLabels = [
    '',
    '一',
    '二',
    '三',
    '四',
    '五',
    '六',
    '日',
  ];

  /// 判断中国大陆某日是否为工作日（自动适配法定节假日与调休）：
  /// - 法定放假（off）-> 非工作日
  /// - 法定调休补班（work）-> 工作日
  /// - 其他 -> 周一至周五为工作日
  static bool isChineseWorkday(
    String dateStr, {
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final badge = getStatutoryDayBadge(dateStr, overrides: holidayOverrides);
    if (badge?.type == HolidayBadgeType.off) return false;
    if (badge?.type == HolidayBadgeType.work) return true;
    final dt = KedaDateUtils.parseDateUtc(dateStr);
    return dt.weekday >= DateTime.monday && dt.weekday <= DateTime.friday;
  }

  static bool matchesRule({
    required DailyRepeatType repeatType,
    List<int> repeatWeekdays = const [],
    int? repeatMonthDay,
    required String dateStr,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    switch (repeatType) {
      case DailyRepeatType.daily:
        return true;
      case DailyRepeatType.workday:
        return isChineseWorkday(dateStr, holidayOverrides: holidayOverrides);
      case DailyRepeatType.weekly:
        if (repeatWeekdays.isEmpty) return true;
        final dt = KedaDateUtils.parseDateUtc(dateStr); // 1=Mon..7=Sun
        return repeatWeekdays.contains(dt.weekday);
      case DailyRepeatType.monthly:
        if (repeatMonthDay == null) return true;
        final dt = KedaDateUtils.parseDateUtc(dateStr);
        final maxDay = DateTime.utc(dt.year, dt.month + 1, 0).day;
        final effectiveDay =
            repeatMonthDay > maxDay ? maxDay : repeatMonthDay;
        return dt.day == effectiveDay;
    }
  }

  static bool matchesTaskRule(
    DailyTask task,
    String dateStr, {
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    return matchesRule(
      repeatType: task.repeatType,
      repeatWeekdays: task.repeatWeekdays,
      repeatMonthDay: task.repeatMonthDay,
      dateStr: dateStr,
      holidayOverrides: holidayOverrides,
    );
  }

  static String nextRepeatDate(
    String afterDate, {
    required DailyRepeatType repeatType,
    List<int> repeatWeekdays = const [],
    int? repeatMonthDay,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    if (repeatType == DailyRepeatType.daily) {
      return KedaDateUtils.addDays(afterDate, 1);
    }
    for (var i = 1; i <= 400; i++) {
      final candidate = KedaDateUtils.addDays(afterDate, i);
      if (matchesRule(
        repeatType: repeatType,
        repeatWeekdays: repeatWeekdays,
        repeatMonthDay: repeatMonthDay,
        dateStr: candidate,
        holidayOverrides: holidayOverrides,
      )) {
        return candidate;
      }
    }
    return KedaDateUtils.addDays(afterDate, 1);
  }

  static String nextTaskRepeatDate(
    String afterDate,
    DailyTask task, {
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    return nextRepeatDate(
      afterDate,
      repeatType: task.repeatType,
      repeatWeekdays: task.repeatWeekdays,
      repeatMonthDay: task.repeatMonthDay,
      holidayOverrides: holidayOverrides,
    );
  }

  static String resolveInitialDueDate(
    String fromDate, {
    required DailyRepeatType repeatType,
    List<int> repeatWeekdays = const [],
    int? repeatMonthDay,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    if (matchesRule(
      repeatType: repeatType,
      repeatWeekdays: repeatWeekdays,
      repeatMonthDay: repeatMonthDay,
      dateStr: fromDate,
      holidayOverrides: holidayOverrides,
    )) {
      return fromDate;
    }
    return nextRepeatDate(
      fromDate,
      repeatType: repeatType,
      repeatWeekdays: repeatWeekdays,
      repeatMonthDay: repeatMonthDay,
      holidayOverrides: holidayOverrides,
    );
  }

  static String formatRepeatRule(DailyTask task) {
    switch (task.repeatType) {
      case DailyRepeatType.daily:
        return '每日重复';
      case DailyRepeatType.workday:
        return '工作日重复';
      case DailyRepeatType.weekly:
        final days = task.repeatWeekdays
            .where((d) => d >= 1 && d <= 7)
            .toSet()
            .toList()
          ..sort();
        if (days.isEmpty) return '每周重复';
        if (days.length == 7) return '每日重复';
        return '每周${days.map((d) => _weekdayLabels[d]).join('、')}';
      case DailyRepeatType.monthly:
        return task.repeatMonthDay != null
            ? '每月 ${task.repeatMonthDay} 号'
            : '每月重复';
    }
  }

  static DailyTaskPresentation evaluate(
    DailyTask task,
    String today, {
    bool? completedTodayLog,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final safeDueDate =
        KedaDateUtils.isValidDateStr(task.dueDate) ? task.dueDate : today;
    final delta = KedaDateUtils.diffDays(today, safeDueDate);
    if (delta > 0) {
      return DailyTaskPresentation(
        task: task,
        state: DailyTaskViewState.overdue,
        overdueDays: delta,
      );
    }
    if (delta == 0) {
      return DailyTaskPresentation(
        task: task,
        state: DailyTaskViewState.dueToday,
        overdueDays: 0,
      );
    }
    if (completedTodayLog == true) {
      return DailyTaskPresentation(
        task: task,
        state: DailyTaskViewState.completedToday,
        overdueDays: 0,
      );
    }
    if (completedTodayLog == null &&
        safeDueDate ==
            nextTaskRepeatDate(
              today,
              task,
              holidayOverrides: holidayOverrides,
            )) {
      return DailyTaskPresentation(
        task: task,
        state: DailyTaskViewState.completedToday,
        overdueDays: 0,
      );
    }
    return DailyTaskPresentation(
      task: task,
      state: DailyTaskViewState.upcoming,
      overdueDays: 0,
    );
  }

  /// 自定义重复规则状态机（与服务端 100% 一致）：
  /// - 逾期项勾完 -> 补记原日期日志；若今日命中重复规则则刷新为 today，否则推进至下个重复日
  /// - 今日项勾完 -> 记今日日志，dueDate 推进为下个重复日
  static CompleteDailyResult computeComplete(
    DailyTask task,
    String today, {
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final delta = KedaDateUtils.diffDays(today, task.dueDate);
    if (delta > 0) {
      final todayMatches = matchesTaskRule(
        task,
        today,
        holidayOverrides: holidayOverrides,
      );
      return CompleteDailyResult(
        nextDueDate: todayMatches
            ? today
            : nextTaskRepeatDate(
                today,
                task,
                holidayOverrides: holidayOverrides,
              ),
        completedTargetDate: task.dueDate,
        wasOverdue: true,
        refreshedToToday: todayMatches,
      );
    }
    if (delta == 0) {
      return CompleteDailyResult(
        nextDueDate: nextTaskRepeatDate(
          today,
          task,
          holidayOverrides: holidayOverrides,
        ),
        completedTargetDate: today,
        wasOverdue: false,
        refreshedToToday: false,
      );
    }
    throw StateError('该每日任务今日已完成或未到期，无需重复勾选');
  }

  static ({String restoredDueDate, String revertedTargetDate}) computeUncomplete(
    DailyTask task,
    String today, {
    String? latestLogTargetDate,
    String? latestLogCompletedBusinessDay,
    bool requireLogMatch = false,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    if (latestLogCompletedBusinessDay != null &&
        latestLogCompletedBusinessDay != today) {
      throw StateError('仅支持撤销今日完成的操作');
    }
    final expectedNext = nextTaskRepeatDate(
      today,
      task,
      holidayOverrides: holidayOverrides,
    );
    if (task.dueDate == expectedNext) {
      if (latestLogTargetDate != null &&
          KedaDateUtils.diffDays(today, latestLogTargetDate) > 0 &&
          !matchesTaskRule(task, today, holidayOverrides: holidayOverrides)) {
        return (
          restoredDueDate: latestLogTargetDate,
          revertedTargetDate: latestLogTargetDate,
        );
      }
      if (requireLogMatch && latestLogTargetDate != today) {
        throw StateError('今日尚无打卡记录，无法撤销');
      }
      return (restoredDueDate: today, revertedTargetDate: today);
    }
    if (task.dueDate == today &&
        latestLogTargetDate != null &&
        KedaDateUtils.diffDays(today, latestLogTargetDate) > 0) {
      return (
        restoredDueDate: latestLogTargetDate,
        revertedTargetDate: latestLogTargetDate,
      );
    }
    throw StateError('当前状态不支持撤销勾选');
  }
}
