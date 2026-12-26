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
  static const String kWidgetThemeJsonKey = 'kedado_widget_theme_json';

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
