import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/foundation.dart';
import 'package:uuid/uuid.dart';
import '../core/engines/calendar_engine.dart';
import '../core/engines/daily_engine.dart';
import '../core/engines/special_day_engine.dart';
import '../core/models/models.dart';
import '../core/theme/app_theme_tokens.dart';
import '../core/utils/date_utils.dart';
import '../platform/notification_service.dart';
import '../platform/widget_bridge_service.dart';
import 'local_db.dart';
import 'sync_service.dart';

class AppStore extends ChangeNotifier {
  AppStore({
    required this.db,
    SyncService? syncService,
  }) : _syncService = syncService ?? SyncService();

  final LocalDb db;
  final SyncService _syncService;
  final Uuid _uuid = const Uuid();
  Timer? _autoSyncDebounce;
  int _lastWriteTs = 0;
  String _lastObservedToday = KedaDateUtils.logicalToday();

  final AppThemeTokens _tokens = AppThemeTokens.minimalLight;
  AppThemeTokens get tokens => _tokens;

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
    if (!_syncConfig.isConfigured) return;
    _autoSyncDebounce?.cancel();
    _autoSyncDebounce = Timer(const Duration(milliseconds: 500), () {
      syncNow(silent: true);
    });
  }

  @override
  void dispose() {
    _autoSyncDebounce?.cancel();
    super.dispose();
  }

  List<DailyTaskPresentation> get dailyPresentations => _dailyTasks
      .map(
        (t) => DailyEngine.evaluate(
          t,
          today,
          completedTodayLog: _completedTodayTaskIds.contains(t.id),
        ),
      )
      .toList();

  List<DailyTaskPresentation> get overdueDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.overdue)
      .toList();

  List<DailyTaskPresentation> get dueTodayDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.dueToday)
      .toList();

  List<DailyTaskPresentation> get completedTodayDaily => dailyPresentations
      .where((p) => p.state == DailyTaskViewState.completedToday)
      .toList();

  List<TodoItem> get allTodos => _todos;
  List<TodoItem> get pendingTodos =>
      _todos.where((t) => t.status == TodoStatus.pending).toList();
  List<TodoItem> get completedTodos =>
      _todos.where((t) => t.status == TodoStatus.completed).toList();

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
    final t = today;
    _lastObservedToday = t;
    final parts = t.split('-');
    _calendarYear = int.parse(parts[0]);
    _calendarMonth = int.parse(parts[1]);
    _selectedDate = t;
    await _reloadFromDb();
  }

  /// 首屏渲染后再在后台异步初始化闹钟、桌面小组件与首次云端同步
  Future<void> initializeBackgroundServices() async {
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
        forceVerifySystemPending: true,
      );
      notifyListeners();
    } catch (e) {
      debugPrint('[KedaDo] Resume alarm verify warning: $e');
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
    _dailyTasks = await db.listDailyTasks();
    _completedTodayTaskIds = await db.listCompletedTodayTaskIds(today);
    _todos = await db.listTodos();
    _specialDays = await db.listSpecialDays();
    _holidayOverrides = await db.getHolidayOverrides();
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
      tokens: _tokens,
    );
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
    String? reminderTime,
    List<ReminderRule> reminders = const [],
  }) async {
    final now = _nextWriteTs(existing?.updatedAt);
    final safeDueDate =
        (dueDate != null && KedaDateUtils.isValidDateStr(dueDate))
            ? dueDate
            : (existing?.dueDate ?? today);
    final task = existing == null
        ? DailyTask(
            id: _uuid.v4(),
            title: title.trim(),
            notes: notes.trim(),
            dueDate: safeDueDate,
            reminderTime: reminderTime,
            reminders: reminders,
            createdAt: now,
            updatedAt: now,
          )
        : existing.copyWith(
            title: title.trim(),
            notes: notes.trim(),
            dueDate: safeDueDate,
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
    final result = DailyEngine.computeComplete(task, today);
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
    await _reloadFromDb();
    await _refreshPlatformSideEffects();
    _scheduleAutoSync();
  }

  Future<void> deleteTodo(TodoItem todo) async {
    final now = _nextWriteTs(todo.updatedAt);
    await db.upsertTodo(
      todo.copyWith(deletedAt: () => now, updatedAt: now),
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
    await db.markAllDirty();
    await _syncService.resetSyncCursor();
    _syncConfig = await _syncService.loadConfig();
    return syncNow();
  }

  Future<SyncResult> syncNow({bool silent = false}) async {
    if (_isSyncing) {
      return const SyncResult(ok: false, message: '同步进行中');
    }
    _isSyncing = true;
    if (!silent) notifyListeners();
    try {
      final dayChanged = await checkDayRollover();
      final result = await _syncService.syncNow(db);
      _lastSyncMessage = result.message;
      _syncConfig = await _syncService.loadConfig();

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
