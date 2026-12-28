import '../models/models.dart';
import '../theme/app_theme_tokens.dart';
import '../utils/date_utils.dart';
import 'holiday_data.dart';
import 'special_day_engine.dart';

class CalendarCellReminder {
  const CalendarCellReminder({
    required this.id,
    required this.kind,
    required this.title,
    this.completed = false,
    this.time,
  });

  final String id;
  /// 'todo' | 'birthday' | 'anniversary_countdown' | 'anniversary_cumulative'
  final String kind;
  final String title;
  final bool completed;
  final String? time;

  Map<String, dynamic> toJson() => {
        'id': id,
        'kind': kind,
        'title': title,
        'completed': completed,
        if (time != null) 'time': time,
      };
}

class CalendarMonthCell {
  const CalendarMonthCell({
    required this.date,
    required this.day,
    required this.inCurrentMonth,
    required this.isToday,
    required this.isWeekend,
    required this.statutoryBadge,
    required this.statutoryName,
    required this.lunarDayText,
    required this.lunarFullText,
    required this.solarTerm,
    required this.festivals,
    required this.subLabel,
    required this.subLabelType,
    required this.reminders,
  });

  final String date;
  final int day;
  final bool inCurrentMonth;
  final bool isToday;
  final bool isWeekend;
  final HolidayBadgeType? statutoryBadge;
  final String? statutoryName;
  final String lunarDayText;
  final String lunarFullText;
  final String? solarTerm;
  final List<String> festivals;
  final String subLabel;
  final String subLabelType; // 'festival' | 'solar_term' | 'lunar'
  final List<CalendarCellReminder> reminders;

  Map<String, dynamic> toWidgetJson() => {
        'date': date,
        'day': day,
        'inCurrentMonth': inCurrentMonth,
        'isToday': isToday,
        'isWeekend': isWeekend,
        'badge': statutoryBadge?.wire,
        'subLabel': subLabel,
        'subLabelType': subLabelType,
        'reminders': reminders.map((e) => e.toJson()).toList(),
      };
}

class CalendarMonthSnapshot {
  const CalendarMonthSnapshot({
    required this.year,
    required this.month,
    required this.today,
    required this.cells,
  });

  final int year;
  final int month;
  final String today;
  final List<CalendarMonthCell> cells;

  Map<String, dynamic> toWidgetJson(
    AppThemeTokens tokens, {
    AppThemeTokens? lightTokens,
    AppThemeTokens? darkTokens,
    AppBrightnessMode? brightnessMode,
  }) =>
      {
        'year': year,
        'month': month,
        'today': today,
        'title': '$year年$month月',
        'colors': tokens.toWidgetColorMap(),
        if (lightTokens != null) 'lightColors': lightTokens.toWidgetColorMap(),
        if (darkTokens != null) 'darkColors': darkTokens.toWidgetColorMap(),
        if (brightnessMode != null) 'brightnessMode': brightnessMode.id,
        'cells': cells.map((c) => c.toWidgetJson()).toList(),
      };
}

class CalendarEngine {
  static List<String> _getFestivalsForDate(
    String dateStr,
    LunarDateInfo lunarInfo,
  ) {
    final parts = dateStr.split('-');
    final month = int.parse(parts[1]);
    final day = int.parse(parts[2]);
    final weekday = KedaDateUtils.weekdaySun0(dateStr);
    final list = <String>[];

    if (!lunarInfo.isLeapMonth) {
      for (final f in fixedLunarFestivals) {
        if (f.month == lunarInfo.lunarMonth) {
          if (f.day == 0 && lunarInfo.isLastDayOfLunarMonth) {
            list.add(f.name);
          } else if (f.day == lunarInfo.lunarDay) {
            list.add(f.name);
          }
        }
      }
    }

    for (final f in fixedSolarFestivals) {
      if (f.month == month && f.day == day) {
        list.add(f.name);
      }
    }

    for (final f in nthWeekdayFestivals) {
      if (f.month == month && f.weekdaySun0 == weekday) {
        final nth = ((day - 1) ~/ 7) + 1;
        if (nth == f.nth) {
          list.add(f.name);
        }
      }
    }
    return list;
  }

  /// 构建 42 格（7列×6行，周一起始）月视图日历快照。
  /// 严格只挂载除每日 Todo 以外的提醒（非每日待办、生日、纪念日周年与累计里程碑）。
  static CalendarMonthSnapshot buildMonth({
    required int year,
    required int month,
    required String today,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    Map<int, HolidayYearSchedule>? holidayOverrides,
  }) {
    final firstOfMonth = KedaDateUtils.formatDate(year, month, 1);
    final firstWeekdaySun0 = KedaDateUtils.weekdaySun0(firstOfMonth);
    final leadingDays = (firstWeekdaySun0 + 6) % 7; // 周一为首列
    final gridStart = KedaDateUtils.addDays(firstOfMonth, -leadingDays);
    final gridEnd = KedaDateUtils.addDays(gridStart, 41);

    final reminderMap = <String, List<CalendarCellReminder>>{};
    void addReminder(String dateStr, CalendarCellReminder r) {
      if (dateStr.compareTo(gridStart) < 0 || dateStr.compareTo(gridEnd) > 0) {
        return;
      }
      reminderMap.putIfAbsent(dateStr, () => []).add(r);
    }

    // 1. 非每日待办（同日内按未完成优先、时刻从早到晚排序）
    final sortedTodos = todos
        .where((t) => t.deletedAt == null && t.showOnWidget && t.dueDate != null)
        .toList()
      ..sort((a, b) {
        final doneDiff = (a.status == TodoStatus.completed ? 1 : 0)
            .compareTo(b.status == TodoStatus.completed ? 1 : 0);
        if (doneDiff != 0) return doneDiff;
        final dateDiff = a.dueDate!.compareTo(b.dueDate!);
        if (dateDiff != 0) return dateDiff;
        final tA = (a.dueTime != null && a.dueTime!.isNotEmpty) ? a.dueTime! : '99:99';
        final tB = (b.dueTime != null && b.dueTime!.isNotEmpty) ? b.dueTime! : '99:99';
        final timeDiff = tA.compareTo(tB);
        if (timeDiff != 0) return timeDiff;
        return a.createdAt.compareTo(b.createdAt);
      });
    for (final todo in sortedTodos) {
      addReminder(
        todo.dueDate!,
        CalendarCellReminder(
          id: todo.id,
          kind: 'todo',
          title: todo.title,
          completed: todo.status == TodoStatus.completed,
          time: todo.dueTime,
        ),
      );
    }

    // 2. 生日与纪念日（周年倒数 + 累计里程碑）
    final startYear = int.parse(gridStart.substring(0, 4));
    final endYear = int.parse(gridEnd.substring(0, 4));
    final yearsCovered = {
      startYear - 1,
      startYear,
      endYear,
      endYear + 1,
    }.toList()
      ..sort();

    for (final item in specialDays) {
      if (item.deletedAt != null || !item.showOnWidget) continue;

      if (item.enableCountdown) {
        for (final y in yearsCovered) {
          if (item.originYear != null && y < item.originYear!) continue;
          final occDate = item.calendarType == CalendarType.solar
              ? SpecialDayEngine.resolveSolarOccurrenceInYear(
                  y,
                  item.originMonth,
                  item.originDay,
                )
              : SpecialDayEngine.resolveLunarOccurrenceInLunarYear(
                  y,
                  item.originMonth,
                  item.originDay,
                  item.isLeapMonth,
                  item.leapMonthPolicy,
                );
          if (occDate.compareTo(gridStart) >= 0 &&
              occDate.compareTo(gridEnd) <= 0) {
            final ordinal =
                item.originYear != null ? y - item.originYear! : null;
            String label = item.title;
            if (item.type == SpecialDayType.birthday) {
              label = ordinal != null && ordinal > 0
                  ? '${item.title}($ordinal岁)'
                  : '${item.title}生日';
            } else if (ordinal != null && ordinal > 0) {
              label = '${item.title}$ordinal周年';
            }
            addReminder(
              occDate,
              CalendarCellReminder(
                id: item.id,
                kind: item.type == SpecialDayType.birthday
                    ? 'birthday'
                    : 'anniversary_countdown',
                title: label,
              ),
            );
          }
        }
      }

      if (item.enableCumulative) {
        final milestones = SpecialDayEngine.listMilestonesInRange(
          item,
          gridStart,
          gridEnd,
        );
        for (final m in milestones) {
          addReminder(
            m.date,
            CalendarCellReminder(
              id: '${item.id}:m:${m.milestoneDays}',
              kind: 'anniversary_cumulative',
              title: '${item.title}第${m.milestoneDays}天',
            ),
          );
        }
      }
    }

    final cells = <CalendarMonthCell>[];
    for (var i = 0; i < 42; i++) {
      final dateStr = KedaDateUtils.addDays(gridStart, i);
      final parts = dateStr.split('-');
      final cy = int.parse(parts[0]);
      final cm = int.parse(parts[1]);
      final cd = int.parse(parts[2]);
      final wd = KedaDateUtils.weekdaySun0(dateStr);
      final lunarInfo = SpecialDayEngine.getLunarAndTermInfo(dateStr);
      final festivals = _getFestivalsForDate(dateStr, lunarInfo);
      final statutory = getStatutoryDayBadge(
        dateStr,
        overrides: holidayOverrides,
      );

      final lunarShort = lunarInfo.lunarDay == 1
          ? lunarInfo.lunarMonthName
          : lunarInfo.lunarDayName;

      String subLabel;
      String subLabelType;
      if (festivals.isNotEmpty) {
        subLabel = festivals.first;
        subLabelType = 'festival';
      } else if (lunarInfo.solarTerm != null) {
        subLabel = lunarInfo.solarTerm!;
        subLabelType = 'solar_term';
      } else {
        subLabel = lunarShort;
        subLabelType = 'lunar';
      }

      cells.add(
        CalendarMonthCell(
          date: dateStr,
          day: cd,
          inCurrentMonth: cy == year && cm == month,
          isToday: dateStr == today,
          isWeekend: wd == 0 || wd == 6,
          statutoryBadge: statutory?.type,
          statutoryName: statutory?.name,
          lunarDayText: lunarShort,
          lunarFullText: '${lunarInfo.lunarMonthName}${lunarInfo.lunarDayName}',
          solarTerm: lunarInfo.solarTerm,
          festivals: festivals,
          subLabel: subLabel,
          subLabelType: subLabelType,
          reminders: reminderMap[dateStr] ?? const [],
        ),
      );
    }

    return CalendarMonthSnapshot(
      year: year,
      month: month,
      today: today,
      cells: cells,
    );
  }
}
