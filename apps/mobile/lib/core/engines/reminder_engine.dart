import 'dart:math' as math;
import '../models/models.dart';
import '../utils/date_utils.dart';
import 'daily_engine.dart';
import 'special_day_engine.dart';

class ScheduledReminderEvent {
  const ScheduledReminderEvent({
    required this.stableKey,
    required this.title,
    required this.body,
    required this.triggerAt,
    required this.eventDate,
    required this.sourceType,
    this.sourceId = '',
    this.itemTitle = '',
    this.baseTime,
  });

  final String stableKey;
  final String title;
  final String body;
  final DateTime triggerAt;
  final String eventDate;
  final String sourceType;
  final String sourceId;
  final String itemTitle;
  final String? baseTime;
}

class ReminderEngine {
  static DateTime computeTriggerTime(
    String eventDate,
    String eventTime,
    ReminderRule rule,
  ) {
    if (rule.triggerType == ReminderTriggerType.beforeDays) {
      final targetDate = KedaDateUtils.addDays(eventDate, -rule.offsetValue);
      return KedaDateUtils.combineLocalDateTime(
        targetDate,
        rule.timeOfDay ?? eventTime,
      );
    }

    final base = KedaDateUtils.combineLocalDateTime(eventDate, eventTime);
    switch (rule.triggerType) {
      case ReminderTriggerType.onTime:
        return base;
      case ReminderTriggerType.beforeMinutes:
        return base.subtract(Duration(minutes: rule.offsetValue));
      case ReminderTriggerType.beforeHours:
        return base.subtract(Duration(hours: rule.offsetValue));
      case ReminderTriggerType.beforeDays:
        return base;
    }
  }

  static int _maxLeadDays(List<ReminderRule> rules) {
    var maxDays = 0;
    for (final r in rules) {
      switch (r.triggerType) {
        case ReminderTriggerType.beforeDays:
          maxDays = math.max(maxDays, r.offsetValue);
        case ReminderTriggerType.beforeHours:
          maxDays = math.max(maxDays, (r.offsetValue / 24).ceil());
        case ReminderTriggerType.beforeMinutes:
          maxDays = math.max(maxDays, (r.offsetValue / 1440).ceil());
        case ReminderTriggerType.onTime:
          break;
      }
    }
    return maxDays;
  }

  /// 展开未来 horizonDays 天内所有需要注册到系统闹钟的提醒事件
  static List<ScheduledReminderEvent> expandUpcoming({
    required List<DailyTask> dailyTasks,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    required DateTime now,
    int horizonDays = 30,
    int dayRolloverHour = 0,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final today = KedaDateUtils.logicalToday(
      now: now,
      rolloverHour: dayRolloverHour,
    );
    final windowEnd = now.add(Duration(days: horizonDays));
    final horizonEndDate = KedaDateUtils.addDays(today, horizonDays);
    final events = <ScheduledReminderEvent>[];

    void addIfValid(ScheduledReminderEvent evt) {
      if (evt.triggerAt.isAfter(now) && !evt.triggerAt.isAfter(windowEnd)) {
        events.add(evt);
      }
    }

    // 1. 每日 Todo（按动态最大提前量展开，覆盖 24h / 48h 等跨天提前量）
    for (final task in dailyTasks) {
      if (task.deletedAt != null ||
          task.isArchived ||
          task.reminderTime == null ||
          task.reminders.isEmpty) {
        continue;
      }
      final safeDue =
          KedaDateUtils.isValidDateStr(task.dueDate) ? task.dueDate : today;
      final startDay = safeDue.compareTo(today) > 0 ? safeDue : today;
      final extraDays = math.max(1, _maxLeadDays(task.reminders) + 1);
      final extendedEnd = KedaDateUtils.addDays(horizonEndDate, extraDays);
      for (var i = 0; i <= horizonDays + extraDays; i++) {
        final d = KedaDateUtils.addDays(startDay, i);
        if (d.compareTo(extendedEnd) > 0) break;
        if (d != safeDue &&
            !DailyEngine.matchesTaskRule(
              task,
              d,
              holidayOverrides: holidayOverrides,
            )) {
          continue;
        }
        for (var rIdx = 0; rIdx < task.reminders.length; rIdx++) {
          final rule = task.reminders[rIdx];
          final trigger = computeTriggerTime(d, task.reminderTime!, rule);
          addIfValid(
            ScheduledReminderEvent(
              stableKey: 'daily:${task.id}:$d:$rIdx',
              title: '每日清单 · ${task.title}',
              body: '${rule.describe()}（计划时间 ${task.reminderTime}）',
              triggerAt: trigger,
              eventDate: d,
              sourceType: 'daily_task',
              sourceId: task.id,
              itemTitle: task.title,
              baseTime: task.reminderTime,
            ),
          );
        }
      }
    }

    // 2. 非每日待办
    for (final todo in todos) {
      if (todo.deletedAt != null ||
          todo.status == TodoStatus.completed ||
          todo.dueDate == null ||
          todo.reminders.isEmpty) {
        continue;
      }
      final baseTime = todo.dueTime ?? '09:00';
      for (var rIdx = 0; rIdx < todo.reminders.length; rIdx++) {
        final rule = todo.reminders[rIdx];
        final trigger = computeTriggerTime(todo.dueDate!, baseTime, rule);
        addIfValid(
          ScheduledReminderEvent(
            stableKey: 'todo:${todo.id}:$rIdx',
            title: '待办提醒 · ${todo.title}',
            body: '${rule.describe()}（日期 ${todo.dueDate}${todo.dueTime != null ? ' ${todo.dueTime}' : ''}）',
            triggerAt: trigger,
            eventDate: todo.dueDate!,
            sourceType: 'todo',
            sourceId: todo.id,
            itemTitle: todo.title,
            baseTime: rule.timeOfDay ?? baseTime,
          ),
        );
      }
    }

    // 3. 纪念日与生日（倒数日 + 累计日里程碑双提醒独立调度，单条异常隔离防阻断）
    for (final item in specialDays) {
      if (item.deletedAt != null) continue;
      try {
        if (item.enableCountdown && item.countdownReminders.isNotEmpty) {
          final maxBeforeDays = _maxLeadDays(item.countdownReminders);
          final occurrences = SpecialDayEngine.listCountdownOccurrencesInRange(
            item,
            today,
            KedaDateUtils.addDays(horizonEndDate, maxBeforeDays + 2),
          );
          for (final occ in occurrences) {
            for (var rIdx = 0; rIdx < item.countdownReminders.length; rIdx++) {
              final rule = item.countdownReminders[rIdx];
              final trigger = computeTriggerTime(
                occ.nextOccurrenceDate,
                item.defaultReminderTime,
                rule,
              );
              addIfValid(
                ScheduledReminderEvent(
                  stableKey:
                      'sp_cd:${item.id}:${occ.nextOccurrenceDate}:$rIdx',
                  title: item.type == SpecialDayType.birthday
                      ? '生日提醒 · ${item.title}'
                      : '纪念日提醒 · ${item.title}',
                  body:
                      '${occ.label}（${occ.nextOccurrenceDate} · ${rule.describe()}）',
                  triggerAt: trigger,
                  eventDate: occ.nextOccurrenceDate,
                  sourceType: 'special_day_countdown',
                  sourceId: item.id,
                  itemTitle: item.title,
                  baseTime: item.defaultReminderTime,
                ),
              );
            }
          }
        }

        if (item.enableCumulative && item.cumulativeReminders.isNotEmpty) {
          final maxBeforeDays = math.max(60, _maxLeadDays(item.cumulativeReminders));
          final milestones = SpecialDayEngine.listMilestonesInRange(
            item,
            today,
            KedaDateUtils.addDays(horizonEndDate, maxBeforeDays + 2),
          );
          for (final m in milestones) {
            for (var rIdx = 0; rIdx < item.cumulativeReminders.length; rIdx++) {
              final rule = item.cumulativeReminders[rIdx];
              final trigger = computeTriggerTime(
                m.date,
                item.defaultReminderTime,
                rule,
              );
              addIfValid(
                ScheduledReminderEvent(
                  stableKey: 'sp_cum:${item.id}:${m.milestoneDays}:$rIdx',
                  title: '累计日里程碑 · ${item.title}',
                  body: '${m.label}（${m.date} · ${rule.describe()}）',
                  triggerAt: trigger,
                  eventDate: m.date,
                  sourceType: 'special_day_cumulative',
                  sourceId: item.id,
                  itemTitle: item.title,
                  baseTime: item.defaultReminderTime,
                ),
              );
            }
          }
        }
      } catch (_) {
        // 单条异常数据不阻断其余提醒调度
      }
    }

    events.sort((a, b) => a.triggerAt.compareTo(b.triggerAt));
    return events;
  }
}
