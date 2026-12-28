import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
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

  static const MethodChannel _nativeReminderChannel =
      MethodChannel('com.kedado.kedado_mobile/reminders');

  final FlutterLocalNotificationsPlugin _plugin =
      FlutterLocalNotificationsPlugin();
  bool _initialized = false;
  Future<int> _rescheduleChain = Future<int>.value(0);

  static const String channelId = 'kedado_reminders_high';
  static const String channelName = '刻答清单提醒';
  static const String channelDescription = '每日清单、待办事项、生日与纪念日定时提醒';
  static const String _kScheduledSnapshotKey = 'kedado_scheduled_alarms_v3';
  static const String _kMigratedV3Key = 'kedado_alarms_migrated_v3';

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

  /// 取消指定任务/待办的已弹出通知与关联推迟/未触发闹钟（App 内完成、删除或修改时调用）
  Future<void> cancelForItem({
    required String sourceType,
    required String sourceId,
    String? completedTargetDate,
  }) async {
    if (!Platform.isAndroid || sourceId.isEmpty) return;
    try {
      await _nativeReminderChannel.invokeMethod<void>('cancelForItem', {
        'sourceType': sourceType,
        'sourceId': sourceId,
        'completedTargetDate': completedTargetDate ?? '',
      });
    } catch (e) {
      debugPrint('[KedaDo] cancelForItem warning: $e');
    }
  }

  /// 差异化增量调度（串行互斥，避免切前台并发竞态覆写快照或重注册已完成闹钟）：
  /// 1. 通过 LocalDb 分配持久化唯一整型 ID（永不碰撞，永不撞测试通知 999001）
  /// 2. Android 端使用原生 KedaDoReminderManager 调度定时提醒，点击每日清单/待办通知弹出轻量操作弹窗（完成 / 稍后提醒）而非直接进入 App；
  /// 3. 仅取消「尚未到点（prevTriggerMs > nowMs）」且已移除/变更的未来闹钟，绝不误撤已弹出在状态栏的未读通知。
  Future<int> rescheduleDiff({
    required LocalDb db,
    required List<DailyTask> dailyTasks,
    required List<TodoItem> todos,
    required List<SpecialDay> specialDays,
    required int dayRolloverHour,
    Map<int, HolidayYearSchedule>? holidayOverrides,
    bool forceVerifySystemPending = false,
  }) {
    final next = _rescheduleChain.catchError((_) => 0).then(
          (_) => _rescheduleDiffImpl(
            db: db,
            dailyTasks: dailyTasks,
            todos: todos,
            specialDays: specialDays,
            dayRolloverHour: dayRolloverHour,
            holidayOverrides: holidayOverrides,
            forceVerifySystemPending: forceVerifySystemPending,
          ),
        );
    _rescheduleChain = next;
    return next;
  }

  Future<int> _rescheduleDiffImpl({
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

    // 一次性从旧版插件闹钟迁移至 v3（Android 原生自定义通知弹窗接收器），避免新旧重复触发
    if (prefs.getBool(_kMigratedV3Key) != true) {
      try {
        await _plugin.cancelAll();
      } catch (_) {}
      await prefs.setBool(_kMigratedV3Key, true);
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

    Set<int>? systemPendingIds;
    if (forceVerifySystemPending) {
      try {
        if (Platform.isAndroid) {
          final rawIds = await _nativeReminderChannel
              .invokeListMethod<int>('getPendingAlarmIds');
          systemPendingIds = (rawIds ?? const <int>[]).toSet();
        } else {
          final pending = await _plugin.pendingNotificationRequests();
          systemPendingIds = pending.map((p) => p.id).toSet();
        }
      } catch (_) {}
    }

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

    // 1. 仅取消「尚未触发」且已移除或触发时间/文案变动的未来闹钟
    for (final entry in prevMap.entries) {
      final key = entry.key;
      final prevInfo = entry.value;
      final prevTriggerMs = (prevInfo['triggerMs'] as num?)?.toInt() ?? 0;
      if (prevTriggerMs <= nowMs) {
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
            if (Platform.isAndroid) {
              await _nativeReminderChannel.invokeMethod<void>(
                'cancelAlarm',
                {'id': oldId},
              );
            } else {
              await _plugin.cancel(oldId);
            }
          } catch (_) {}
        }
      }
    }

    // 2. 仅注册新增、变动、精确度变化或系统缺失的未来闹钟
    final nextSnapshot = <String, Map<String, dynamic>>{};
    final nowTz = tz.TZDateTime.now(tz.local);

    for (final evt in capped) {
      final id = idMap[evt.stableKey];
      if (id == null) continue;
      final triggerMs = evt.triggerAt.millisecondsSinceEpoch;
      final prevInfo = prevMap[evt.stableKey];
      final prevExact = prevInfo?['exact'] == true;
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

      if (Platform.isAndroid) {
        try {
          final res = await _nativeReminderChannel.invokeMethod<bool>(
            'scheduleAlarm',
            {
              'id': id,
              'stableKey': evt.stableKey,
              'title': evt.title,
              'body': evt.body,
              'triggerMs': triggerMs,
              'eventDate': evt.eventDate,
              'sourceType': evt.sourceType,
              'sourceId': evt.sourceId,
              'itemTitle': evt.itemTitle,
              'baseTime': evt.baseTime ?? '',
            },
          );
          scheduled = true;
          usedExact = res == true;
        } catch (e) {
          debugPrint('[KedaDo] Native schedule alarm failed for ${evt.stableKey}: $e');
        }
      } else {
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
