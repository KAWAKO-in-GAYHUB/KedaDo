import 'dart:async';
import 'dart:math' as math;
import 'dart:ui' show Brightness, Color, PlatformDispatcher;
import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart' show ThemeData, ThemeMode;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:uuid/uuid.dart';
import '../core/engines/calendar_engine.dart';
import '../core/engines/daily_engine.dart';
import '../core/engines/special_day_engine.dart';
import '../core/models/models.dart';
import '../core/theme/app_theme_tokens.dart';
import '../core/utils/date_utils.dart';
import '../platform/dynamic_theme_service.dart';
import '../platform/notification_service.dart';
import '../platform/widget_bridge_service.dart';
import 'local_db.dart';
import 'sync_service.dart';
import 'update_service.dart';

typedef UpdateCheckerFn = Future<UpdateInfo> Function({
  String? currentVersionOverride,
});

class AppStore extends ChangeNotifier {
  AppStore({
    required this.db,
    SyncService? syncService,
    Future<Color?> Function()? dynamicSeedLoader,
    UpdateCheckerFn? updateChecker,
  })  : _syncService = syncService ?? SyncService(),
        _dynamicSeedLoader = dynamicSeedLoader ??
            DynamicThemeService.instance.loadSystemDynamicSeedColor,
        _updateChecker = updateChecker ?? UpdateService.checkForUpdate;

  static const String _kThemeStyleKey = 'kedado_theme_style';
  static const String _kBrightnessModeKey = 'kedado_brightness_mode';

  final LocalDb db;
  final SyncService _syncService;
  final Future<Color?> Function() _dynamicSeedLoader;
  final UpdateCheckerFn _updateChecker;
  final Uuid _uuid = const Uuid();
  Timer? _autoSyncDebounce;
  int _lastWriteTs = 0;
  String _lastObservedToday = KedaDateUtils.logicalToday();

  AppThemeStyle _themeStyle = AppThemeStyle.minimal;
  AppBrightnessMode _brightnessMode = AppBrightnessMode.light;
  Color? _dynamicSeedColor;
  int _seedLoadEpoch = 0;
  int _themePersistEpoch = 0;
  int _widgetSyncEpoch = 0;
  String? _lastSyncedWidgetThemeSignature;

  String? _cachedThemeCacheKey;
  ThemeData? _cachedLightThemeData;
  ThemeData? _cachedDarkThemeData;

  AppThemeStyle get themeStyle => _themeStyle;
  AppBrightnessMode get brightnessMode => _brightnessMode;
  ThemeMode get themeMode => _brightnessMode.themeMode;
  Color? get dynamicSeedColor => _dynamicSeedColor;

  AppThemeTokens get lightTokens => AppThemeTokens.resolve(
        style: _themeStyle,
        brightness: Brightness.light,
        dynamicSeedColor: _dynamicSeedColor,
      );

  AppThemeTokens get darkTokens => AppThemeTokens.resolve(
        style: _themeStyle,
        brightness: Brightness.dark,
        dynamicSeedColor: _dynamicSeedColor,
      );

  String _effectiveThemeSeedKey() => _themeStyle == AppThemeStyle.materialYou
      ? '${_dynamicSeedColor?.toARGB32()}'
      : 'fixed';

  void _ensureThemeDataCache() {
    final key = '${_themeStyle.id}:${_effectiveThemeSeedKey()}';
    if (_cachedThemeCacheKey == key &&
        _cachedLightThemeData != null &&
        _cachedDarkThemeData != null) {
      return;
    }
    _cachedThemeCacheKey = key;
    _cachedLightThemeData = lightTokens.toThemeData();
    _cachedDarkThemeData = darkTokens.toThemeData();
  }

  ThemeData get lightThemeData {
    _ensureThemeDataCache();
    return _cachedLightThemeData!;
  }

  ThemeData get darkThemeData {
    _ensureThemeDataCache();
    return _cachedDarkThemeData!;
  }

  AppThemeTokens resolvedTokens([Brightness? platformBrightness]) {
    final effectiveBrightness = switch (_brightnessMode) {
      AppBrightnessMode.light => Brightness.light,
      AppBrightnessMode.dark => Brightness.dark,
      AppBrightnessMode.system =>
        platformBrightness ?? PlatformDispatcher.instance.platformBrightness,
    };
    return effectiveBrightness == Brightness.dark ? darkTokens : lightTokens;
  }

  AppThemeTokens get tokens => resolvedTokens();

  String _currentWidgetThemeSignature([Brightness? platformBrightness]) {
    final effective = resolvedTokens(platformBrightness).brightness;
    return '${_themeStyle.id}:${_brightnessMode.id}:${effective.name}:${_effectiveThemeSeedKey()}';
  }

  SyncConfig _syncConfig = const SyncConfig(
    serverUrl: '',
    apiKey: '',
    lastSyncCursor: 0,
    dayRolloverHour: 0,
  );
  SyncConfig get syncConfig => _syncConfig;

  bool _isSyncing = false;
  bool get isSyncing => _isSyncing;

  String? _lastSyncMessage;
  String? get lastSyncMessage => _lastSyncMessage;

  String? _syncMismatchMessage;
  String? get syncMismatchMessage => _syncMismatchMessage;

  bool _syncPausedByMismatch = false;
  bool get isSyncPausedByMismatch => _syncPausedByMismatch;

  UpdateInfo? _updateInfo;
  UpdateInfo? get updateInfo => _updateInfo;

  UpdateInfo? _pendingUpdateAlert;
  UpdateInfo? get pendingUpdateAlert => _pendingUpdateAlert;

  bool _startupUpdateChecked = false;
  int _updateCheckEpoch = 0;
  bool _manualUpdateRequested = false;
  bool _disposed = false;

  void clearSyncMismatchAlert() {
    if (_disposed || _syncMismatchMessage == null) return;
    _syncMismatchMessage = null;
    notifyListeners();
  }

  void clearPendingUpdateAlert() {
    if (_disposed || _pendingUpdateAlert == null) return;
    _pendingUpdateAlert = null;
    notifyListeners();
  }

  int _scheduledAlarmCount = 0;
  int get scheduledAlarmCount => _scheduledAlarmCount;

  List<DailyTask> _dailyTasks = [];
  Set<String> _completedTodayTaskIds = {};
  List<TodoItem> _todos = [];
  List<SpecialDay> _specialDays = [];
  Map<int, HolidayYearSchedule> _holidayOverrides = {};

  int _dataVersion = 0;
  String? _cachedSpecialDaysKey;
  List<SpecialDayEvaluation>? _cachedSpecialDays;
  String? _cachedMonthKey;
  CalendarMonthSnapshot? _cachedMonthSnapshot;

  int _calendarYear = DateTime.now().year;
  int _calendarMonth = DateTime.now().month;
  String _selectedDate = KedaDateUtils.logicalToday();

  int get calendarYear => _calendarYear;
  int get calendarMonth => _calendarMonth;
  String get selectedDate => _selectedDate;

  String get today =>
      KedaDateUtils.logicalToday(rolloverHour: _syncConfig.dayRolloverHour);

  static const Object _unset = Object();

  int _nextWriteTs([int? minExclusive]) {
    final now = DateTime.now().millisecondsSinceEpoch;
    final floor = math.max(_lastWriteTs + 1, (minExclusive ?? 0) + 1);
    final next = math.max(now, floor);
    _lastWriteTs = next;
    return next;
  }

  void _scheduleAutoSync() {
    if (!_syncConfig.isConfigured || _syncPausedByMismatch) return;
    _autoSyncDebounce?.cancel();
    _autoSyncDebounce = Timer(const Duration(milliseconds: 500), () {
      syncNow(silent: true);
    });
  }

  @override
  void dispose() {
    _disposed = true;
    _autoSyncDebounce?.cancel();
    super.dispose();
  }

  static const String _noDateSortKey = '9999-99-99';
  static const String _noTimeSortKey = '99:99';

  static int compareDateTimeAsc(
    String? dateA,
    String? timeA,
    String? dateB,
    String? timeB,
  ) {
    final dA = (dateA != null && dateA.isNotEmpty) ? dateA : _noDateSortKey;
    final dB = (dateB != null && dateB.isNotEmpty) ? dateB : _noDateSortKey;
    final dateDiff = dA.compareTo(dB);
    if (dateDiff != 0) return dateDiff;
    final tA = (timeA != null && timeA.isNotEmpty) ? timeA : _noTimeSortKey;
    final tB = (timeB != null && timeB.isNotEmpty) ? timeB : _noTimeSortKey;
    return tA.compareTo(tB);
  }

  static int compareDailyTasksByTime(
    DailyTask a,
    DailyTask b, {
    String? overrideDateA,
    String? overrideDateB,
  }) {
    final dtDiff = compareDateTimeAsc(
      overrideDateA ?? a.dueDate,
      a.reminderTime,
      overrideDateB ?? b.dueDate,
      b.reminderTime,
    );
    if (dtDiff != 0) return dtDiff;
    final orderDiff = a.sortOrder.compareTo(b.sortOrder);
    if (orderDiff != 0) return orderDiff;
    final createdDiff = a.createdAt.compareTo(b.createdAt);
    if (createdDiff != 0) return createdDiff;
    return a.title.compareTo(b.title);
  }

  static int compareTodosByTime(TodoItem a, TodoItem b) {
    final aDone = a.status == TodoStatus.completed ? 1 : 0;
    final bDone = b.status == TodoStatus.completed ? 1 : 0;
    if (aDone != bDone) return aDone.compareTo(bDone);
    final dtDiff = compareDateTimeAsc(
      a.dueDate,
      a.dueTime,
      b.dueDate,
      b.dueTime,
    );
    if (dtDiff != 0) return dtDiff;
    final createdDiff = a.createdAt.compareTo(b.createdAt);
    if (createdDiff != 0) return createdDiff;
    return a.title.compareTo(b.title);
  }

  List<DailyTaskPresentation> get dailyPresentations {
    final list = _dailyTasks
        .map(
          (t) => DailyEngine.evaluate(
            t,
            today,
            completedTodayLog: _completedTodayTaskIds.contains(t.id),
            holidayOverrides: _holidayOverrides,
          ),
        )
        .toList();
    list.sort((a, b) {
      final aDate = a.state == DailyTaskViewState.completedToday
          ? today
          : a.task.dueDate;
      final bDate = b.state == DailyTaskViewState.completedToday
          ? today
          : b.task.dueDate;
      return compareDailyTasksByTime(
        a.task,
        b.task,
        overrideDateA: aDate,
        overrideDateB: bDate,
      );
    });
    return list;
  }

  List<DailyTaskPresentation> get overdueDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.overdue)
      .toList();

  List<DailyTaskPresentation> get dueTodayDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.dueToday)
      .toList();

  List<DailyTaskPresentation> get completedTodayDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.completedToday)
      .toList();

  List<DailyTaskPresentation> get upcomingDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.upcoming)
      .toList();

  List<TodoItem> get allTodos => [..._todos]..sort(compareTodosByTime);
  List<TodoItem> get pendingTodos =>
      _todos.where((t) => t.status == TodoStatus.pending).toList()
        ..sort(compareTodosByTime);
  List<TodoItem> get completedTodos =>
      _todos.where((t) => t.status == TodoStatus.completed).toList()
        ..sort(compareTodosByTime);

  /// 与服务端排序一致：按 min(倒数剩余天数, 下一个累计里程碑剩余天数) 升序
  List<SpecialDayEvaluation> get evaluatedSpecialDays {
    final key = '$_dataVersion:$today';
    if (_cachedSpecialDaysKey == key && _cachedSpecialDays != null) {
      return _cachedSpecialDays!;
    }
    final list = <SpecialDayEvaluation>[];
    for (final s in _specialDays) {
      try {
        list.add(SpecialDayEngine.evaluate(s, today));
      } catch (e) {
        debugPrint('[KedaDo] Skip invalid special day ${s.id}: $e');
      }
    }
    list.sort((a, b) {
      final aDays = math.min(
        a.countdown?.daysRemaining ?? 99999,
        a.cumulative?.nextMilestone?.daysRemaining ?? 99999,
      );
      final bDays = math.min(
        b.countdown?.daysRemaining ?? 99999,
        b.cumulative?.nextMilestone?.daysRemaining ?? 99999,
      );
      return aDays.compareTo(bDays);
    });
    _cachedSpecialDaysKey = key;
    _cachedSpecialDays = list;
    return list;
  }

  CalendarMonthSnapshot get currentMonthSnapshot {
    final key = '$_dataVersion:$_calendarYear:$_calendarMonth:$today';
    if (_cachedMonthKey == key && _cachedMonthSnapshot != null) {
      return _cachedMonthSnapshot!;
    }
    final snap = CalendarEngine.buildMonth(
      year: _calendarYear,
      month: _calendarMonth,
      today: today,
      todos: _todos,
      specialDays: _specialDays,
      holidayOverrides: _holidayOverrides,
    );
    _cachedMonthKey = key;
    _cachedMonthSnapshot = snap;
    return snap;
  }

  CalendarMonthCell get selectedDayCell {
    final safeDate = KedaDateUtils.isValidDateStr(_selectedDate)
        ? _selectedDate
        : today;
    final parts = safeDate.split('-');
    final y = int.parse(parts[0]);
    final m = int.parse(parts[1]);
    final snap = (y == _calendarYear && m == _calendarMonth)
        ? currentMonthSnapshot
        : CalendarEngine.buildMonth(
            year: y,
            month: m,
            today: today,
            todos: _todos,
            specialDays: _specialDays,
            holidayOverrides: _holidayOverrides,
          );
    return snap.cells.firstWhere(
      (c) => c.date == safeDate,
      orElse: () => snap.cells.first,
    );
  }

  /// 仅加载本地数据，毫秒级完成后立即进首屏，不阻塞在网络请求上
  Future<void> loadLocalOnly() async {
    _syncConfig = await _syncService.loadConfig();
    final prefs = await SharedPreferences.getInstance();
    _themeStyle = AppThemeStyle.fromId(prefs.getString(_kThemeStyleKey));
    _brightnessMode =
        AppBrightnessMode.fromId(prefs.getString(_kBrightnessModeKey));
    await _loadDynamicSeedLatest();
    final t = today;
    _lastObservedToday = t;
    final parts = t.split('-');
    _calendarYear = int.parse(parts[0]);
    _calendarMonth = int.parse(parts[1]);
    _selectedDate = t;
    await _reloadFromDb();
  }

  Future<bool> _loadDynamicSeedLatest() async {
    final epoch = ++_seedLoadEpoch;
    final latestSeed = await _dynamicSeedLoader();
    if (epoch != _seedLoadEpoch) return false;
    if (latestSeed == _dynamicSeedColor) return false;
    _dynamicSeedColor = latestSeed;
    return true;
  }

  /// 统一落盘当前最新的主题风格与深浅色模式快照，彻底消除并发切换风格+亮度时的丢写竞态
  Future<void> _persistThemePrefs() async {
    final persistEpoch = ++_themePersistEpoch;
    final styleId = _themeStyle.id;
    final modeId = _brightnessMode.id;
    final prefs = await SharedPreferences.getInstance();
    if (persistEpoch != _themePersistEpoch) return;
    await prefs.setString(_kThemeStyleKey, styleId);
    if (persistEpoch != _themePersistEpoch) return;
    await prefs.setString(_kBrightnessModeKey, modeId);
  }

  Future<void> setThemeStyle(AppThemeStyle style) async {
    if (_themeStyle == style) return;
    _themeStyle = style;
    notifyListeners();
    await _persistThemePrefs();
    if (style == AppThemeStyle.materialYou) {
      final seedChanged = await _loadDynamicSeedLatest();
      if (seedChanged && _themeStyle == AppThemeStyle.materialYou) {
        notifyListeners();
      }
    }
    await _syncWidgetWithCurrentTheme();
  }

  Future<void> setBrightnessMode(AppBrightnessMode mode) async {
    if (_brightnessMode == mode) return;
    _brightnessMode = mode;
    notifyListeners();
    await _persistThemePrefs();
    await _syncWidgetWithCurrentTheme();
  }

  /// 系统深浅色切换或壁纸动态色变化时同步刷新 UI 与桌面小组件
  Future<void> refreshSystemAppearance() async {
    final seedChanged = await _loadDynamicSeedLatest();
    final affectsCurrentUi =
        seedChanged && _themeStyle == AppThemeStyle.materialYou;
    if (affectsCurrentUi) {
      notifyListeners();
    }
    final nextSig = _currentWidgetThemeSignature();
    if (affectsCurrentUi || nextSig != _lastSyncedWidgetThemeSignature) {
      await _syncWidgetWithCurrentTheme();
    }
  }

  Future<void> _syncWidgetWithCurrentTheme() async {
    final syncEpoch = ++_widgetSyncEpoch;
    try {
      final t = today;
      final parts = t.split('-');
      final sig = _currentWidgetThemeSignature();
      final currentTokens = resolvedTokens();
      final currentLight = lightTokens;
      final currentDark = darkTokens;
      final currentMode = _brightnessMode;
      if (syncEpoch != _widgetSyncEpoch) return;
      await WidgetBridgeService.instance.syncCalendarWidget(
        year: int.parse(parts[0]),
        month: int.parse(parts[1]),
        today: t,
        todos: _todos,
        specialDays: _specialDays,
        holidayOverrides: _holidayOverrides,
        tokens: currentTokens,
        lightTokens: currentLight,
        darkTokens: currentDark,
        brightnessMode: currentMode,
      );
      await WidgetBridgeService.instance.syncTodayWidget(
        today: t,
        dailyTasks: _dailyTasks,
        completedTodayTaskIds: _completedTodayTaskIds,
        todos: _todos,
        holidayOverrides: _holidayOverrides,
        tokens: currentTokens,
        lightTokens: currentLight,
        darkTokens: currentDark,
        brightnessMode: currentMode,
      );
      if (syncEpoch == _widgetSyncEpoch) {
        _lastSyncedWidgetThemeSignature = sig;
      }
    } catch (e) {
      debugPrint('[KedaDo] Widget theme sync warning: $e');
    }
  }

  /// 冷启动自动静默检查更新（每次冷启动仅执行一次，网络失败静默忽略）
  Future<UpdateInfo?> checkUpdateOnStartup() async {
    if (_startupUpdateChecked || _disposed) return _updateInfo;
    _startupUpdateChecked = true;
    final epoch = ++_updateCheckEpoch;
    try {
      final info = await _updateChecker();
      if (_disposed || epoch != _updateCheckEpoch) return _updateInfo;
      _updateInfo = info;
      if (!_manualUpdateRequested &&
          info.hasUpdate &&
          info.latestVersion != null) {
        _pendingUpdateAlert = info;
      }
      notifyListeners();
      return info;
    } catch (e) {
      debugPrint('[KedaDo] Startup update check skipped: $e');
      return null;
    }
  }

  /// 设置页手动检查更新（同步更新缓存供界面展示，错误抛给调用方提示）
  Future<UpdateInfo> checkForUpdateManual({
    String? currentVersionOverride,
  }) async {
    _manualUpdateRequested = true;
    final epoch = ++_updateCheckEpoch;
    final info = await _updateChecker(
      currentVersionOverride: currentVersionOverride,
    );
    if (!_disposed && epoch == _updateCheckEpoch) {
      _updateInfo = info;
      notifyListeners();
    }
    return info;
  }

  /// 首屏渲染后再在后台异步初始化闹钟、桌面小组件、首次云端同步与启动更新检查
  Future<void> initializeBackgroundServices() async {
    unawaited(checkUpdateOnStartup());
    try {
      await _refreshPlatformSideEffects(forceVerifySystemPending: true);
    } catch (e) {
      debugPrint('[KedaDo] Side effect init warning: $e');
    }
    if (_syncConfig.isConfigured) {
      await syncNow(silent: true);
    }
  }

  /// 应用切回前台或权限变更后，核对系统挂起闹钟并按需升级精确度/补齐窗口
  Future<void> verifyAlarmsOnResume() async {
    try {
      _scheduledAlarmCount = await NotificationService.instance.rescheduleDiff(
        db: db,
        dailyTasks: _dailyTasks,
        todos: _todos,
        specialDays: _specialDays,
        dayRolloverHour: _syncConfig.dayRolloverHour,
        holidayOverrides: _holidayOverrides,
        forceVerifySystemPending: true,
      );
      notifyListeners();
    } catch (e) {
      debugPrint('[KedaDo] Resume alarm verify warning: $e');
    }
  }

  /// 响应桌面小组件或通知弹窗在原生层直接修改 SQLite 后的状态回流，刷新内存、提醒、小组件并按需触发云端同步
  Future<void> reloadFromExternalChange({
    bool forceVerifySystemPending = true,
  }) async {
    if (_disposed || !db.isOpen) return;
    try {
      await _reloadFromDb();
      if (_disposed || !db.isOpen) return;
      await _refreshPlatformSideEffects(
        forceVerifySystemPending: forceVerifySystemPending,
      );
      if (_disposed || !db.isOpen) return;
      if (await db.hasDirtyChanges()) {
        _scheduleAutoSync();
      }
    } catch (e) {
      if (_disposed || !db.isOpen) return;
      debugPrint('[KedaDo] External change reload warning: $e');
    }
  }

  /// 检测是否跨天（同时服务纯离线用户与在线用户），跨天时自动刷新 UI、闹钟与小组件
  Future<bool> checkDayRollover() async {
    final currentToday = today;
    if (currentToday == _lastObservedToday) return false;
    _lastObservedToday = currentToday;
    final parts = currentToday.split('-');
    _calendarYear = int.parse(parts[0]);
    _calendarMonth = int.parse(parts[1]);
    _selectedDate = currentToday;
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    return true;
  }

  Future<void> _reloadFromDb() async {
    if (_disposed || !db.isOpen) return;
    final dailyTasks = await db.listDailyTasks();
    if (_disposed || !db.isOpen) return;
    final completedIds = await db.listCompletedTodayTaskIds(today);
    if (_disposed || !db.isOpen) return;
    final todos = await db.listTodos();
    if (_disposed || !db.isOpen) return;
    final specialDays = await db.listSpecialDays();
    if (_disposed || !db.isOpen) return;
    final holidays = await db.getHolidayOverrides();
    if (_disposed) return;
    _dailyTasks = dailyTasks;
    _completedTodayTaskIds = completedIds;
    _todos = todos;
    _specialDays = specialDays;
    _holidayOverrides = holidays;
    _dataVersion++;
    notifyListeners();
  }

  Future<void> _refreshPlatformSideEffects({
    bool forceVerifySystemPending = false,
  }) async {
    _scheduledAlarmCount = await NotificationService.instance.rescheduleDiff(
      db: db,
      dailyTasks: _dailyTasks,
      todos: _todos,
      specialDays: _specialDays,
      dayRolloverHour: _syncConfig.dayRolloverHour,
      holidayOverrides: _holidayOverrides,
      forceVerifySystemPending: forceVerifySystemPending,
    );
    final t = today;
    final parts = t.split('-');
    await WidgetBridgeService.instance.syncCalendarWidget(
      year: int.parse(parts[0]),
      month: int.parse(parts[1]),
      today: t,
      todos: _todos,
      specialDays: _specialDays,
      holidayOverrides: _holidayOverrides,
      tokens: resolvedTokens(),
      lightTokens: lightTokens,
      darkTokens: darkTokens,
      brightnessMode: _brightnessMode,
    );
    await WidgetBridgeService.instance.syncTodayWidget(
      today: t,
      dailyTasks: _dailyTasks,
      completedTodayTaskIds: _completedTodayTaskIds,
      todos: _todos,
      holidayOverrides: _holidayOverrides,
      tokens: resolvedTokens(),
      lightTokens: lightTokens,
      darkTokens: darkTokens,
      brightnessMode: _brightnessMode,
    );
    _lastSyncedWidgetThemeSignature = _currentWidgetThemeSignature();
    notifyListeners();
  }

  // ==================== Calendar Navigation ====================

  void shiftCalendarMonth(int delta) {
    final next = DateTime(_calendarYear, _calendarMonth + delta, 1);
    _calendarYear = next.year;
    _calendarMonth = next.month;
    final todayParts = today.split('-');
    final todayY = int.parse(todayParts[0]);
    final todayM = int.parse(todayParts[1]);
    if (_calendarYear == todayY && _calendarMonth == todayM) {
      _selectedDate = today;
    } else {
      _selectedDate = KedaDateUtils.formatDate(_calendarYear, _calendarMonth, 1);
    }
    notifyListeners();
  }

  void jumpToToday() {
    final t = today;
    final parts = t.split('-');
    _calendarYear = int.parse(parts[0]);
    _calendarMonth = int.parse(parts[1]);
    _selectedDate = t;
    notifyListeners();
  }

  void selectDate(String dateStr) {
    if (!KedaDateUtils.isValidDateStr(dateStr)) return;
    final parts = dateStr.split('-');
    _calendarYear = int.parse(parts[0]);
    _calendarMonth = int.parse(parts[1]);
    _selectedDate = dateStr;
    notifyListeners();
  }

  // ==================== Daily Tasks CRUD & Rollover ====================

  Future<void> saveDailyTask({
    DailyTask? existing,
    required String title,
    String notes = '',
    String? dueDate,
    DailyRepeatType repeatType = DailyRepeatType.daily,
    List<int> repeatWeekdays = const [],
    int? repeatMonthDay,
    String? reminderTime,
    List<ReminderRule> reminders = const [],
  }) async {
    final now = _nextWriteTs(existing?.updatedAt);
    final normalizedWeekdays = repeatType == DailyRepeatType.weekly
        ? ((repeatWeekdays.where((d) => d >= 1 && d <= 7).toSet().toList()
              ..sort())
            .isNotEmpty
            ? (repeatWeekdays.where((d) => d >= 1 && d <= 7).toSet().toList()
              ..sort())
            : [KedaDateUtils.parseDateUtc(today).weekday])
        : const <int>[];
    final normalizedMonthDay = repeatType == DailyRepeatType.monthly
        ? (repeatMonthDay ?? KedaDateUtils.parseDateUtc(today).day).clamp(1, 31)
        : null;

    String safeDueDate;
    if (dueDate != null && KedaDateUtils.isValidDateStr(dueDate)) {
      safeDueDate = dueDate;
    } else if (existing == null) {
      safeDueDate = DailyEngine.resolveInitialDueDate(
        today,
        repeatType: repeatType,
        repeatWeekdays: normalizedWeekdays,
        repeatMonthDay: normalizedMonthDay,
        holidayOverrides: _holidayOverrides,
      );
    } else {
      final ruleChanged = existing.repeatType != repeatType ||
          !listEquals(existing.repeatWeekdays, normalizedWeekdays) ||
          existing.repeatMonthDay != normalizedMonthDay;
      if (ruleChanged && existing.dueDate.compareTo(today) >= 0) {
        final doneToday = _completedTodayTaskIds.contains(existing.id);
        safeDueDate = doneToday
            ? DailyEngine.nextRepeatDate(
                today,
                repeatType: repeatType,
                repeatWeekdays: normalizedWeekdays,
                repeatMonthDay: normalizedMonthDay,
                holidayOverrides: _holidayOverrides,
              )
            : DailyEngine.resolveInitialDueDate(
                today,
                repeatType: repeatType,
                repeatWeekdays: normalizedWeekdays,
                repeatMonthDay: normalizedMonthDay,
                holidayOverrides: _holidayOverrides,
              );
      } else {
        safeDueDate = existing.dueDate;
      }
    }

    final task = existing == null
        ? DailyTask(
            id: _uuid.v4(),
            title: title.trim(),
            notes: notes.trim(),
            dueDate: safeDueDate,
            repeatType: repeatType,
            repeatWeekdays: normalizedWeekdays,
            repeatMonthDay: normalizedMonthDay,
            reminderTime: reminderTime,
            reminders: reminders,
            createdAt: now,
            updatedAt: now,
          )
        : existing.copyWith(
            title: title.trim(),
            notes: notes.trim(),
            dueDate: safeDueDate,
            repeatType: repeatType,
            repeatWeekdays: normalizedWeekdays,
            repeatMonthDay: () => normalizedMonthDay,
            reminderTime: () => reminderTime,
            reminders: reminders,
            updatedAt: now,
          );
    await db.upsertDailyTask(task);
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<CompleteDailyResult> completeDailyTask(DailyTask task) async {
    // 分离真实业务时间（completedAt / createdAt）与单调版本时钟（updatedAt）；
    // 目标日志（含墓碑）的版本读取与递增完全在 completeDailyTaskTxn 同一 SQLite 事务内原子完成，
    // 消除与并发 commitSyncResult 之间的异步 TOCTOU 窗口。
    final realNow = DateTime.now().millisecondsSinceEpoch;
    final result = DailyEngine.computeComplete(
      task,
      today,
      holidayOverrides: _holidayOverrides,
    );
    final versionNow = _nextWriteTs(task.updatedAt);
    final updated = task.copyWith(
      dueDate: result.nextDueDate,
      updatedAt: versionNow,
    );
    final log = DailyTaskLog(
      id: LocalDb.deterministicLogId(task.id, result.completedTargetDate),
      taskId: task.id,
      targetDate: result.completedTargetDate,
      completedAt: realNow,
      createdAt: realNow,
      updatedAt: versionNow,
    );
    await db.completeDailyTaskTxn(updated, log);
    await NotificationService.instance.cancelForItem(
      sourceType: 'daily_task',
      sourceId: task.id,
      completedTargetDate: result.completedTargetDate,
    );
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
    return result;
  }

  Future<void> uncompleteDailyTask(DailyTask task) async {
    final latestLog = await db.getLatestDailyTaskLog(task.id);
    final now = _nextWriteTs(
      math.max(task.updatedAt, latestLog?.updatedAt ?? 0),
    );
    final completedBusinessDay = latestLog != null
        ? KedaDateUtils.logicalToday(
            now: DateTime.fromMillisecondsSinceEpoch(latestLog.completedAt),
            rolloverHour: _syncConfig.dayRolloverHour,
          )
        : null;
    final revert = DailyEngine.computeUncomplete(
      task,
      today,
      latestLogTargetDate: latestLog?.targetDate,
      latestLogCompletedBusinessDay: completedBusinessDay,
      requireLogMatch: true,
      holidayOverrides: _holidayOverrides,
    );
    await db.uncompleteDailyTaskTxn(
      task.copyWith(dueDate: revert.restoredDueDate, updatedAt: now),
      revert.revertedTargetDate,
      now,
    );
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<void> deleteDailyTask(DailyTask task) async {
    final now = _nextWriteTs(task.updatedAt);
    await db.upsertDailyTask(
      task.copyWith(deletedAt: () => now, updatedAt: now),
    );
    await NotificationService.instance.cancelForItem(
      sourceType: 'daily_task',
      sourceId: task.id,
    );
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  // ==================== Todos CRUD ====================

  Future<void> saveTodo({
    TodoItem? existing,
    required String title,
    String? notes,
    Object? dueDate = _unset,
    Object? dueTime = _unset,
    TodoPriority? priority,
    List<String>? tags,
    List<ReminderRule>? reminders,
    bool? showOnWidget,
  }) async {
    final now = _nextWriteTs(existing?.updatedAt);
    final String? resolvedDueDate = identical(dueDate, _unset)
        ? existing?.dueDate
        : ((dueDate is String && KedaDateUtils.isValidDateStr(dueDate))
            ? dueDate
            : null);
    final String? resolvedDueTime = identical(dueTime, _unset)
        ? existing?.dueTime
        : (dueTime is String ? dueTime : null);
    final item = existing == null
        ? TodoItem(
            id: _uuid.v4(),
            title: title.trim(),
            notes: (notes ?? '').trim(),
            dueDate: resolvedDueDate,
            dueTime: resolvedDueTime,
            isAllDay: resolvedDueTime == null,
            priority: priority ?? TodoPriority.none,
            tags: tags ?? const [],
            reminders: reminders ?? const [],
            showOnWidget: showOnWidget ?? true,
            createdAt: now,
            updatedAt: now,
          )
        : existing.copyWith(
            title: title.trim(),
            notes: notes != null ? notes.trim() : existing.notes,
            dueDate: () => resolvedDueDate,
            dueTime: () => resolvedDueTime,
            isAllDay: resolvedDueTime == null,
            priority: priority ?? existing.priority,
            tags: tags ?? existing.tags,
            reminders: reminders ?? existing.reminders,
            showOnWidget: showOnWidget ?? existing.showOnWidget,
            updatedAt: now,
          );
    await db.upsertTodo(item);
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<void> toggleTodo(TodoItem todo) async {
    final now = _nextWriteTs(todo.updatedAt);
    final nextStatus = todo.status == TodoStatus.completed
        ? TodoStatus.pending
        : TodoStatus.completed;
    await db.upsertTodo(
      todo.copyWith(
        status: nextStatus,
        completedAt: () => nextStatus == TodoStatus.completed ? now : null,
        updatedAt: now,
      ),
    );
    if (nextStatus == TodoStatus.completed) {
      await NotificationService.instance.cancelForItem(
        sourceType: 'todo',
        sourceId: todo.id,
      );
    }
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<void> deleteTodo(TodoItem todo) async {
    final now = _nextWriteTs(todo.updatedAt);
    await db.upsertTodo(
      todo.copyWith(deletedAt: () => now, updatedAt: now),
    );
    await NotificationService.instance.cancelForItem(
      sourceType: 'todo',
      sourceId: todo.id,
    );
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  // ==================== Special Days CRUD ====================

  Future<void> saveSpecialDay({
    SpecialDay? existing,
    required String title,
    String? notes,
    required SpecialDayType type,
    required CalendarType calendarType,
    int? originYear,
    required int originMonth,
    required int originDay,
    bool isLeapMonth = false,
    LeapMonthPolicy? leapMonthPolicy,
    bool enableCountdown = true,
    bool enableCumulative = false,
    bool cumulativeIncludeStartDay = false,
    int? cumulativeIntervalDays,
    List<int> cumulativeMilestones = const [],
    List<ReminderRule> countdownReminders = const [],
    List<ReminderRule> cumulativeReminders = const [],
    String defaultReminderTime = '09:00',
    bool? showOnWidget,
  }) async {
    final now = _nextWriteTs(existing?.updatedAt);
    final item = existing == null
        ? SpecialDay(
            id: _uuid.v4(),
            title: title.trim(),
            notes: (notes ?? '').trim(),
            type: type,
            calendarType: calendarType,
            originYear: originYear,
            originMonth: originMonth,
            originDay: originDay,
            isLeapMonth: isLeapMonth,
            leapMonthPolicy: leapMonthPolicy ?? LeapMonthPolicy.leapThenNormal,
            enableCountdown: enableCountdown,
            enableCumulative: enableCumulative,
            cumulativeIncludeStartDay: cumulativeIncludeStartDay,
            cumulativeIntervalDays: cumulativeIntervalDays,
            cumulativeMilestones: cumulativeMilestones,
            countdownReminders: countdownReminders,
            cumulativeReminders: cumulativeReminders,
            defaultReminderTime: defaultReminderTime,
            showOnWidget: showOnWidget ?? true,
            createdAt: now,
            updatedAt: now,
          )
        : existing.copyWith(
            title: title.trim(),
            notes: notes != null ? notes.trim() : existing.notes,
            type: type,
            calendarType: calendarType,
            originYear: () => originYear,
            originMonth: originMonth,
            originDay: originDay,
            isLeapMonth: isLeapMonth,
            leapMonthPolicy: leapMonthPolicy ?? existing.leapMonthPolicy,
            enableCountdown: enableCountdown,
            enableCumulative: enableCumulative,
            cumulativeIncludeStartDay: cumulativeIncludeStartDay,
            cumulativeIntervalDays: () => cumulativeIntervalDays,
            cumulativeMilestones: cumulativeMilestones,
            countdownReminders: countdownReminders,
            cumulativeReminders: cumulativeReminders,
            defaultReminderTime: defaultReminderTime,
            showOnWidget: showOnWidget ?? existing.showOnWidget,
            updatedAt: now,
          );
    await db.upsertSpecialDay(item);
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<void> deleteSpecialDay(SpecialDay item) async {
    final now = _nextWriteTs(item.updatedAt);
    await db.upsertSpecialDay(
      item.copyWith(deletedAt: () => now, updatedAt: now),
    );
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  // ==================== Sync & Settings ====================

  Future<SyncResult> testConnection(String url, String apiKey) {
    return _syncService.testConnection(url, apiKey);
  }

  Future<bool> saveSyncSettings({
    required String serverUrl,
    required String apiKey,
    required int dayRolloverHour,
  }) async {
    final prevRollover = _syncConfig.dayRolloverHour;
    final serverChanged = await _syncService.saveConfig(
      serverUrl: serverUrl,
      apiKey: apiKey,
      dayRolloverHour: dayRolloverHour,
    );
    if (serverChanged) {
      // 切换服务端时把本地存量数据标为待推送，确保新服务器能完整接收迁移数据
      await db.markAllDirty();
    }
    _syncPausedByMismatch = false;
    _syncMismatchMessage = null;
    _syncConfig = await _syncService.loadConfig();
    if (prevRollover != _syncConfig.dayRolloverHour) {
      await _reloadFromDb();
      await _refreshPlatformSideEffects();
    } else {
      notifyListeners();
    }
    return serverChanged;
  }

  Future<SyncResult> fullResync() async {
    _syncPausedByMismatch = false;
    _syncMismatchMessage = null;
    await db.markAllDirty();
    await _syncService.resetSyncCursor();
    _syncConfig = await _syncService.loadConfig();
    return syncNow();
  }

  Future<SyncResult> syncNow({bool silent = false}) async {
    if (_isSyncing) {
      return const SyncResult(ok: false, message: '同步进行中');
    }
    if (silent && _syncPausedByMismatch) {
      return SyncResult(
        ok: false,
        message: _lastSyncMessage ?? '同步已暂停：服务端版本不匹配',
        schemaMismatch: true,
      );
    }
    _isSyncing = true;
    if (!silent) notifyListeners();
    try {
      final dayChanged = await checkDayRollover();
      final result = await _syncService.syncNow(db);
      _lastSyncMessage = result.message;
      _syncConfig = await _syncService.loadConfig();

      if (result.schemaMismatch) {
        _syncPausedByMismatch = true;
        _syncMismatchMessage = result.message;
        notifyListeners();
        return result;
      }
      if (result.ok) {
        _syncPausedByMismatch = false;
        _syncMismatchMessage = null;
      }

      // 只要有实际拉取入库（含分页中途失败但前页已提交）或跨天，就刷新本地状态、闹钟与小组件
      if (result.pulledCount > 0 || dayChanged) {
        await _reloadFromDb();
        await _refreshPlatformSideEffects();
      } else if (!silent) {
        notifyListeners();
      }

      // 若请求在途期间用户又做了新编辑，自动补发一次同步把最新改动推上去
      if (result.ok && result.hasRemainingDirty) {
        _scheduleAutoSync();
      }
      return result;
    } finally {
      _isSyncing = false;
      notifyListeners();
    }
  }
}
