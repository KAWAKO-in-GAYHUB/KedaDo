import '../models/models.dart';
import '../utils/date_utils.dart';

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
  static DailyTaskPresentation evaluate(
    DailyTask task,
    String today, {
    bool? completedTodayLog,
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
    if (delta == -1) {
      if (completedTodayLog == false) {
        return DailyTaskPresentation(
          task: task,
          state: DailyTaskViewState.upcoming,
          overdueDays: 0,
        );
      }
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

  /// 滴答清单风格状态机（与服务端 100% 一致）：
  /// - 逾期项勾完 -> 补记原日期日志，dueDate 立刻刷新为 today
  /// - 今日项勾完 -> 记今日日志，dueDate 推进为 tomorrow
  static CompleteDailyResult computeComplete(DailyTask task, String today) {
    final delta = KedaDateUtils.diffDays(today, task.dueDate);
    if (delta > 0) {
      return CompleteDailyResult(
        nextDueDate: today,
        completedTargetDate: task.dueDate,
        wasOverdue: true,
        refreshedToToday: true,
      );
    }
    if (delta == 0) {
      return CompleteDailyResult(
        nextDueDate: KedaDateUtils.addDays(today, 1),
        completedTargetDate: today,
        wasOverdue: false,
        refreshedToToday: false,
      );
    }
    throw StateError('该每日任务今日已完成，无需重复勾选');
  }

  static ({String restoredDueDate, String revertedTargetDate}) computeUncomplete(
    DailyTask task,
    String today, {
    String? latestLogTargetDate,
    String? latestLogCompletedBusinessDay,
    bool requireLogMatch = false,
  }) {
    if (latestLogCompletedBusinessDay != null &&
        latestLogCompletedBusinessDay != today) {
      throw StateError('仅支持撤销今日完成的操作');
    }
    final tomorrow = KedaDateUtils.addDays(today, 1);
    if (task.dueDate == tomorrow) {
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
