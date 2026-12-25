import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:home_widget/home_widget.dart';
import '../core/engines/calendar_engine.dart';
import '../core/models/models.dart';
import '../core/theme/app_theme_tokens.dart';
import '../core/utils/date_utils.dart';

class WidgetBridgeService {
  WidgetBridgeService._();
  static final WidgetBridgeService instance = WidgetBridgeService._();

  static const String androidProviderName = 'KedaDoCalendarWidgetProvider';
  static const String kCalendarJsonKey = 'kedado_calendar_month_json';
  static const String kCalendarMonthsByYmKey = 'kedado_calendar_months_by_ym_json';

  /// 预生成 [-3, +6] 共 10 个月的月历快照，以绝对年月 "YYYY-MM" 为键存入共享存储，
  /// 彻底避免跨月后相对偏移键指向旧月份的问题。
  Future<void> syncCalendarWidget({
    required int year,
    required int month,
    required String today,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    required Map<int, HolidayYearSchedule> holidayOverrides,
    required AppThemeTokens tokens,
  }) async {
    if (!Platform.isAndroid) return;
    try {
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
        final jsonMap = snapshot.toWidgetJson(tokens);
        monthsByYm[ymKey] = jsonMap;
        if (offset == 0) {
          currentMonthPayload = jsonMap;
        }
      }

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
      debugPrint('[KedaDo] Failed to update home widget: $e');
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
