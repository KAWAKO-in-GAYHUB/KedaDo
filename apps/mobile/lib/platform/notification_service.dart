import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:timezone/data/latest_all.dart' as tz_data;
import 'package:timezone/timezone.dart' as tz;
import '../core/engines/reminder_engine.dart';
import '../core/models/models.dart';
import '../data/local_db.dart';

class NotificationService {
  NotificationService._();
  static final NotificationService instance = NotificationService._();

  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  bool _initialized = false;

  static const String channelId = 'kedado_reminders_high';
  static const String channelName = '刻答清单提醒';
  static const String channelDescription = '每日清单、待办事项、生日与纪念日定时提醒';
  static const String _kScheduledSnapshotKey = 'kedado_scheduled_alarms_v2';
  static const String _kMigratedV2Key = 'kedado_alarms_migrated_v2';

  Future<void> init() async {
    if (_initialized || !(Platform.isAndroid || Platform.isIOS)) return;
    tz_data.initializeTimeZones();
    _configureLocalTimezone();

    const androidSettings = AndroidInitializationSettings('ic_stat_kedado');
    const darwinSettings = DarwinInitializationSettings(
      requestAlertPermission: false,
      requestBadgePermission: false,
      requestSoundPermission: false,
    );
    const initSettings = InitializationSettings(
      android: androidSettings,
      iOS: darwinSettings,
    );
    await _plugin.initialize(initSettings);

    final androidPlugin = _plugin.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();
    await androidPlugin?.createNotificationChannel(
      const AndroidNotificationChannel(
        channelId,
        channelName,
        description: channelDescription,
        importance: Importance.max,
        playSound: true,
        enableVibration: true,
      ),
    );
    _initialized = true;
  }

  void _configureLocalTimezone() {
    final offset = DateTime.now().timeZoneOffset;
    if (offset.inMinutes == 480) {
      try {
        tz.setLocalLocation(tz.getLocation('Asia/Shanghai'));
        return;
      } catch (_) {}
    }
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    for (final loc in tz.timeZoneDatabase.locations.values) {
      if (loc.timeZone(nowMs).offset == offset.inMilliseconds) {
        tz.setLocalLocation(loc);
        return;
      }
    }
    tz.setLocalLocation(tz.UTC);
  }

  Future<bool> requestPermissions() async {
    if (!Platform.isAndroid) return true;
    await init();
    final androidPlugin = _plugin.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();
    final notifOk =
        await androidPlugin?.requestNotificationsPermission() ?? true;
    final exactOk =
        await androidPlugin?.requestExactAlarmsPermission() ?? true;
    return notifOk && exactOk;
  }

  Future<bool> _canScheduleExact() async {
    if (!Platform.isAndroid) return true;
    try {
      final androidPlugin = _plugin.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>();
      return await androidPlugin?.canScheduleExactNotifications() ?? true;
    } catch (_) {
      return true;
    }
  }

  /// 差异化增量调度：
  /// 1. 通过 LocalDb 分配持久化唯一整型 ID（永不碰撞，永不撞测试通知 999001）
  /// 2. 仅取消「尚未到点（prevTriggerMs > nowMs）」且已移除/变更的未来闹钟，
  ///    绝不对已到点弹出的通知调用 cancel(id) 以免撤回状态栏未读提醒！
  /// 3. 跟踪 exact 权限状态与系统 pendingNotificationRequests 核对：获得精确闹钟授权或系统清空后自动重排补齐。
  Future<int> rescheduleDiff({
    required LocalDb db,
    required List<DailyTask> dailyTasks,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    required int dayRolloverHour,
    Map<int, HolidayYearSchedule>? holidayOverrides,
    bool forceVerifySystemPending = false,
  }) async {
    if (!(Platform.isAndroid || Platform.isIOS)) return 0;
    await init();
    _configureLocalTimezone();

    final prefs = await SharedPreferences.getInstance();

    // 一次性从 v1 迁移：清理旧版 hashCode 方式注册的幽灵闹钟，后续永不再调 cancelAll()
    if (prefs.getBool(_kMigratedV2Key) != true) {
      try {
        await _plugin.cancelAll();
      } catch (_) {}
      await prefs.setBool(_kMigratedV2Key, true);
    }

    final now = DateTime.now();
    final nowMs = now.millisecondsSinceEpoch;
    final canExact = await _canScheduleExact();

    final events = ReminderEngine.expandUpcoming(
      dailyTasks: dailyTasks,
      todos: todos,
      specialDays: specialDays,
      now: now,
      horizonDays: 30,
      dayRolloverHour: dayRolloverHour,
      holidayOverrides: holidayOverrides,
    );

    final capped = events.take(120).toList();
    final idMap = await db.getOrAssignNotificationIds(
      capped.map((e) => e.stableKey).toList(),
    );

    // 若要求核对系统挂起闹钟（冷启动/切回前台/权限变更），获取系统实际挂起 ID 集合防脱节
    Set<int>? systemPendingIds;
    if (forceVerifySystemPending) {
      try {
        final pending = await _plugin.pendingNotificationRequests();
        systemPendingIds = pending.map((p) => p.id).toSet();
      } catch (_) {}
    }

    // 读取上次已调度快照：stableKey -> { id, triggerMs, title, body, exact }
    final prevRaw = prefs.getString(_kScheduledSnapshotKey);
    final prevMap = <String, Map<String, dynamic>>{};
    if (prevRaw != null && prevRaw.isNotEmpty) {
      try {
        final decoded = jsonDecode(prevRaw) as Map<String, dynamic>;
        for (final entry in decoded.entries) {
          prevMap[entry.key] = Map<String, dynamic>.from(entry.value as Map);
        }
      } catch (_) {}
    }

    final desiredMap = <String, ScheduledReminderEvent>{
      for (final e in capped) e.stableKey: e,
    };

    // 1. 仅取消「尚未触发」且已移除或触发时间/文案变动的未来闹钟（绝不误撤已弹出在状态栏的通知）
    for (final entry in prevMap.entries) {
      final key = entry.key;
      final prevInfo = entry.value;
      final prevTriggerMs = (prevInfo['triggerMs'] as num?)?.toInt() ?? 0;
      if (prevTriggerMs <= nowMs) {
        // 已到点触发的通知自然淘汰，严禁 cancel(oldId) 撤回状态栏通知
        continue;
      }
      final nextEvt = desiredMap[key];
      final same = nextEvt != null &&
          prevTriggerMs == nextEvt.triggerAt.millisecondsSinceEpoch &&
          prevInfo['title'] == nextEvt.title &&
          prevInfo['body'] == nextEvt.body;
      if (!same) {
        final oldId = (prevInfo['id'] as num?)?.toInt();
        if (oldId != null) {
          try {
            await _plugin.cancel(oldId);
          } catch (_) {}
        }
      }
    }

    // 2. 仅注册新增、变动、精确度可升级或系统缺失的未来闹钟
    final nextSnapshot = <String, Map<String, dynamic>>{};
    final nowTz = tz.TZDateTime.now(tz.local);

    for (final evt in capped) {
      final id = idMap[evt.stableKey];
      if (id == null) continue;
      final triggerMs = evt.triggerAt.millisecondsSinceEpoch;
      final prevInfo = prevMap[evt.stableKey];
      final prevExact = prevInfo?['exact'] == true;
      // 权限授予（false -> true）与权限撤销（true -> false，系统会清空未来精确闹钟）都必须触发重排
      final exactModeChanged = canExact != prevExact;
      final missingInSystem =
          systemPendingIds != null && !systemPendingIds.contains(id);

      final unchanged = prevInfo != null &&
          !exactModeChanged &&
          !missingInSystem &&
          (prevInfo['id'] as num?)?.toInt() == id &&
          (prevInfo['triggerMs'] as num?)?.toInt() == triggerMs &&
          prevInfo['title'] == evt.title &&
          prevInfo['body'] == evt.body;

      final tzTime = tz.TZDateTime.from(evt.triggerAt.toUtc(), tz.local);
      if (!tzTime.isAfter(nowTz)) continue;

      if (unchanged) {
        nextSnapshot[evt.stableKey] = prevInfo;
        continue;
      }

      var scheduled = false;
      var usedExact = false;
      try {
        await _plugin.zonedSchedule(
          id,
          evt.title,
          evt.body,
          tzTime,
          const NotificationDetails(
            android: AndroidNotificationDetails(
              channelId,
              channelName,
              channelDescription: channelDescription,
              importance: Importance.max,
              priority: Priority.high,
            ),
          ),
          androidScheduleMode: AndroidScheduleMode.exactAllowWhileIdle,
        );
        scheduled = true;
        usedExact = true;
      } catch (e) {
        debugPrint('[KedaDo] Exact schedule fallback for ${evt.stableKey}: $e');
        try {
          await _plugin.zonedSchedule(
            id,
            evt.title,
            evt.body,
            tzTime,
            const NotificationDetails(
              android: AndroidNotificationDetails(
                channelId,
                channelName,
                channelDescription: channelDescription,
                importance: Importance.high,
                priority: Priority.high,
              ),
            ),
            androidScheduleMode: AndroidScheduleMode.inexactAllowWhileIdle,
          );
          scheduled = true;
          usedExact = false;
        } catch (_) {}
      }

      if (scheduled) {
        nextSnapshot[evt.stableKey] = {
          'id': id,
          'triggerMs': triggerMs,
          'title': evt.title,
          'body': evt.body,
          'exact': usedExact,
        };
      }
    }

    await prefs.setString(_kScheduledSnapshotKey, jsonEncode(nextSnapshot));
    return nextSnapshot.length;
  }

  Future<void> sendTestNotification() async {
    if (!Platform.isAndroid) return;
    await init();
    await _plugin.show(
      999001,
      '刻答清单 · 测试提醒',
      '通知通道工作正常，你的每日清单与纪念日提醒将准时送达。',
      const NotificationDetails(
        android: AndroidNotificationDetails(
          channelId,
          channelName,
          channelDescription: channelDescription,
          importance: Importance.max,
          priority: Priority.high,
        ),
      ),
    );
  }
}
