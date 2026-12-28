import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:home_widget/home_widget.dart';
import '../core/engines/calendar_engine.dart';
import '../core/engines/daily_engine.dart';
import '../core/engines/holiday_data.dart';
import '../core/models/models.dart';
import '../core/theme/app_theme_tokens.dart';
import '../core/utils/date_utils.dart';

class TodayWidgetEntry {
  const TodayWidgetEntry({
    required this.kind,
    required this.id,
    required this.title,
    required this.done,
    required this.label,
    required this.isOverdue,
    required this.sortDate,
    required this.sortTime,
    required this.sortOrder,
    required this.createdAt,
  });

  final String kind; // 'dailyTasks' | 'todos'
  final String id;
  final String title;
  final bool done;
  final String label;
  final bool isOverdue;
  final String sortDate;
  final String sortTime;
  final int sortOrder;
  final int createdAt;

  Map<String, dynamic> toJson() => {
        'kind': kind,
        'id': id,
        'title': title,
        'done': done,
        'label': label,
        'isOverdue': isOverdue,
        'sortDate': sortDate,
        'sortTime': sortTime,
        'sortOrder': sortOrder,
        'createdAt': createdAt,
      };
}

class WidgetBridgeService {
  WidgetBridgeService._();
  static final WidgetBridgeService instance = WidgetBridgeService._();

  static const String androidProviderName = 'KedaDoCalendarWidgetProvider';
  static const String todayAndroidProviderName = 'KedaDoTodayWidgetProvider';
  static const String kCalendarJsonKey = 'kedado_calendar_month_json';
  static const String kCalendarMonthsByYmKey = 'kedado_calendar_months_by_ym_json';
  static const String kWidgetThemeJsonKey = 'kedado_widget_theme_json';
  static const String kTodayItemsJsonKey = 'kedado_today_items_json';
  static const String kHolidayBadgesJsonKey = 'kedado_holiday_badges_json';

  static const String _noDateKey = '9999-99-99';
  static const String _noTimeKey = '99:99';

  /// 汇总今日待办小组件条目（与桌面端「今日清单」一致）：
  /// - 每日清单：已逾期 + 今日待完成 + 今日已完成；
  /// - 待办事项：今日到期且 showOnWidget 为 true；
  /// - 排序：未完成在前、已完成在后，各自内部按日、时、分升序（无具体时分的排在当天最后）。
  static List<TodayWidgetEntry> buildTodayWidgetItems({
    required String today,
    required List<DailyTask> dailyTasks,
    required Set<String> completedTodayTaskIds,
    required List<TodoItem> todos,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final entries = <TodayWidgetEntry>[];

    for (final task in dailyTasks) {
      if (task.deletedAt != null || task.isArchived) continue;
      final eval = DailyEngine.evaluate(
        task,
        today,
        completedTodayLog: completedTodayTaskIds.contains(task.id),
        holidayOverrides: holidayOverrides,
      );
      if (eval.state == DailyTaskViewState.upcoming) continue;

      final isOverdue = eval.state == DailyTaskViewState.overdue;
      final isDone = eval.state == DailyTaskViewState.completedToday;
      final time =
          (task.reminderTime != null && task.reminderTime!.isNotEmpty)
              ? task.reminderTime
              : null;
      final repeatLabel = DailyEngine.formatRepeatRule(task);
      final label = isOverdue
          ? (time != null ? '逾期 ${eval.overdueDays} 天 · $time' : '逾期 ${eval.overdueDays} 天')
          : (time ?? repeatLabel);

      entries.add(
        TodayWidgetEntry(
          kind: 'dailyTasks',
          id: task.id,
          title: task.title,
          done: isDone,
          label: label,
          isOverdue: isOverdue,
          sortDate: isDone ? today : task.dueDate,
          sortTime: time ?? _noTimeKey,
          sortOrder: task.sortOrder,
          createdAt: task.createdAt,
        ),
      );
    }

    for (final todo in todos) {
      if (todo.deletedAt != null || !todo.showOnWidget || todo.dueDate != today) {
        continue;
      }
      final time =
          (todo.dueTime != null && todo.dueTime!.isNotEmpty) ? todo.dueTime : null;
      entries.add(
        TodayWidgetEntry(
          kind: 'todos',
          id: todo.id,
          title: todo.title,
          done: todo.status == TodoStatus.completed,
          label: time ?? '待办',
          isOverdue: false,
          sortDate: todo.dueDate ?? _noDateKey,
          sortTime: time ?? _noTimeKey,
          sortOrder: 0,
          createdAt: todo.createdAt,
        ),
      );
    }

    entries.sort((a, b) {
      final doneDiff = (a.done ? 1 : 0).compareTo(b.done ? 1 : 0);
      if (doneDiff != 0) return doneDiff;
      final dateDiff = a.sortDate.compareTo(b.sortDate);
      if (dateDiff != 0) return dateDiff;
      final timeDiff = a.sortTime.compareTo(b.sortTime);
      if (timeDiff != 0) return timeDiff;
      final orderDiff = a.sortOrder.compareTo(b.sortOrder);
      if (orderDiff != 0) return orderDiff;
      final createdDiff = a.createdAt.compareTo(b.createdAt);
      if (createdDiff != 0) return createdDiff;
      return a.title.compareTo(b.title);
    });

    return entries;
  }

  static Map<String, String> buildMergedHolidayBadges(
    Map<int, HolidayYearSchedule>? holidayOverrides,
  ) {
    final merged = <int, HolidayYearSchedule>{
      ...builtinCnHolidays,
      ...?holidayOverrides,
    };
    final out = <String, String>{};
    for (final schedule in merged.values) {
      for (final entry in schedule.days.entries) {
        out[entry.key] = entry.value.type.wire;
      }
    }
    return out;
  }

  /// 预生成 [-3, +6] 共 10 个月的月历快照，以绝对年月 "YYYY-MM" 为键存入共享存储，
  /// 并同时持久化浅/深两套主题色板与 brightnessMode，确保「跟随系统」脱离 App 进程也能实时切换深浅色。
  Future<void> syncCalendarWidget({
    required int year,
    required int month,
    required String today,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    required Map<int, HolidayYearSchedule> holidayOverrides,
    required AppThemeTokens tokens,
    AppThemeTokens? lightTokens,
    AppThemeTokens? darkTokens,
    AppBrightnessMode brightnessMode = AppBrightnessMode.light,
  }) async {
    if (!Platform.isAndroid) return;
    try {
      final resolvedLight = lightTokens ??
          AppThemeTokens.resolve(
            style: tokens.style,
            brightness: Brightness.light,
          );
      final resolvedDark = darkTokens ??
          AppThemeTokens.resolve(
            style: tokens.style,
            brightness: Brightness.dark,
          );
      final themePayload = <String, dynamic>{
        'brightnessMode': brightnessMode.id,
        'lightColors': resolvedLight.toWidgetColorMap(),
        'darkColors': resolvedDark.toWidgetColorMap(),
      };

      final monthsByYm = <String, dynamic>{};
      Map<String, dynamic>? currentMonthPayload;

      for (var offset = -3; offset <= 6; offset++) {
        final shifted = DateTime(year, month + offset, 1);
        final ymKey = '${shifted.year}-${KedaDateUtils.pad2(shifted.month)}';
        final snapshot = CalendarEngine.buildMonth(
          year: shifted.year,
          month: shifted.month,
          today: today,
          todos: todos,
          specialDays: specialDays,
          holidayOverrides: holidayOverrides,
        );
        final jsonMap = snapshot.toWidgetJson(
          tokens,
          lightTokens: resolvedLight,
          darkTokens: resolvedDark,
          brightnessMode: brightnessMode,
        );
        monthsByYm[ymKey] = jsonMap;
        if (offset == 0) {
          currentMonthPayload = jsonMap;
        }
      }

      await HomeWidget.saveWidgetData<String>(
        kWidgetThemeJsonKey,
        jsonEncode(themePayload),
      );
      await HomeWidget.saveWidgetData<String>(
        kHolidayBadgesJsonKey,
        jsonEncode(buildMergedHolidayBadges(holidayOverrides)),
      );
      await HomeWidget.saveWidgetData<String>(
        kCalendarMonthsByYmKey,
        jsonEncode(monthsByYm),
      );
      if (currentMonthPayload != null) {
        await HomeWidget.saveWidgetData<String>(
          kCalendarJsonKey,
          jsonEncode(currentMonthPayload),
        );
      }
      await HomeWidget.updateWidget(
        name: androidProviderName,
        androidName: androidProviderName,
      );
    } catch (e) {
      debugPrint('[KedaDo] Failed to update calendar widget: $e');
    }
  }

  /// 同步「今日待办」桌面小组件快照并通知 Android 刷新列表视图
  Future<void> syncTodayWidget({
    required String today,
    required List<DailyTask> dailyTasks,
    required Set<String> completedTodayTaskIds,
    required List<TodoItem> todos,
    required Map<int, HolidayYearSchedule> holidayOverrides,
    required AppThemeTokens tokens,
    AppThemeTokens? lightTokens,
    AppThemeTokens? darkTokens,
    AppBrightnessMode brightnessMode = AppBrightnessMode.light,
  }) async {
    if (!Platform.isAndroid) return;
    try {
      final resolvedLight = lightTokens ??
          AppThemeTokens.resolve(
            style: tokens.style,
            brightness: Brightness.light,
          );
      final resolvedDark = darkTokens ??
          AppThemeTokens.resolve(
            style: tokens.style,
            brightness: Brightness.dark,
          );
      final themePayload = <String, dynamic>{
        'brightnessMode': brightnessMode.id,
        'lightColors': resolvedLight.toWidgetColorMap(),
        'darkColors': resolvedDark.toWidgetColorMap(),
      };
      final items = buildTodayWidgetItems(
        today: today,
        dailyTasks: dailyTasks,
        completedTodayTaskIds: completedTodayTaskIds,
        todos: todos,
        holidayOverrides: holidayOverrides,
      );

      await HomeWidget.saveWidgetData<String>(
        kWidgetThemeJsonKey,
        jsonEncode(themePayload),
      );
      await HomeWidget.saveWidgetData<String>(
        kHolidayBadgesJsonKey,
        jsonEncode(buildMergedHolidayBadges(holidayOverrides)),
      );
      await HomeWidget.saveWidgetData<String>(
        kTodayItemsJsonKey,
        jsonEncode({
          'today': today,
          'items': items.map((e) => e.toJson()).toList(),
        }),
      );
      await HomeWidget.updateWidget(
        name: todayAndroidProviderName,
        androidName: todayAndroidProviderName,
      );
    } catch (e) {
      debugPrint('[KedaDo] Failed to update today widget: $e');
    }
  }

  Future<Uri?> getInitialWidgetLaunchUri() async {
    if (!Platform.isAndroid) return null;
    try {
      return await HomeWidget.initiallyLaunchedFromHomeWidget();
    } catch (_) {
      return null;
    }
  }

  Stream<Uri?> widgetClickedStream() {
    if (!Platform.isAndroid) return const Stream.empty();
    return HomeWidget.widgetClicked;
  }
}
