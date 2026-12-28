import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kedado_mobile/core/engines/calendar_engine.dart';
import 'package:kedado_mobile/core/engines/daily_engine.dart';
import 'package:kedado_mobile/core/engines/reminder_engine.dart';
import 'package:kedado_mobile/core/engines/special_day_engine.dart';
import 'package:kedado_mobile/core/models/models.dart';
import 'package:kedado_mobile/core/theme/app_theme_tokens.dart';
import 'package:kedado_mobile/core/utils/date_utils.dart';
import 'package:kedado_mobile/data/app_store.dart';
import 'package:kedado_mobile/data/local_db.dart';
import 'package:kedado_mobile/data/sync_service.dart';
import 'package:kedado_mobile/data/update_service.dart';
import 'package:kedado_mobile/features/common/update_install_dialog.dart';
import 'package:kedado_mobile/features/daily/daily_page.dart';
import 'package:kedado_mobile/features/settings/settings_page.dart';
import 'package:kedado_mobile/features/todos/todos_page.dart';
import 'package:kedado_mobile/main.dart';
import 'package:kedado_mobile/platform/widget_bridge_service.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Dart Core Engines Parity & Edge Tests', () {
    test('Daily task overdue -> refresh to today -> complete -> upcoming vs log validation', () {
      const task = DailyTask(
        id: 'd1',
        title: '背单词',
        dueDate: '2026-12-20',
        reminderTime: '21:00',
        reminders: [
          ReminderRule(
            triggerType: ReminderTriggerType.beforeMinutes,
            offsetValue: 15,
          ),
        ],
        createdAt: 1,
        updatedAt: 1,
      );

      final eval1 = DailyEngine.evaluate(task, '2026-12-23');
      expect(eval1.state, DailyTaskViewState.overdue);
      expect(eval1.overdueDays, 3);

      final c1 = DailyEngine.computeComplete(task, '2026-12-23');
      expect(c1.wasOverdue, isTrue);
      expect(c1.refreshedToToday, isTrue);
      expect(c1.nextDueDate, '2026-12-23');

      final refreshed = task.copyWith(dueDate: c1.nextDueDate);
      final c2 = DailyEngine.computeComplete(refreshed, '2026-12-23');
      expect(c2.wasOverdue, isFalse);
      expect(c2.nextDueDate, '2026-12-24');

      // 明天生效但无今日日志时应判为 upcoming
      final tomorrowTask = task.copyWith(dueDate: '2026-12-24');
      expect(
        DailyEngine.evaluate(
          tomorrowTask,
          '2026-12-23',
          completedTodayLog: false,
        ).state,
        DailyTaskViewState.upcoming,
      );
      expect(
        DailyEngine.evaluate(
          tomorrowTask,
          '2026-12-23',
          completedTodayLog: true,
        ).state,
        DailyTaskViewState.completedToday,
      );
    });

    test('Special day dual mode, lunar 2030 future year, leap month naming, and includeStartDay future fix', () {
      const love = SpecialDay(
        id: 'sp1',
        title: '恋爱纪念日',
        type: SpecialDayType.anniversary,
        calendarType: CalendarType.solar,
        originYear: 2025,
        originMonth: 1,
        originDay: 2,
        enableCountdown: true,
        enableCumulative: true,
        cumulativeIntervalDays: 100,
        cumulativeMilestones: [520, 730],
        createdAt: 1,
        updatedAt: 1,
      );
      final ev = SpecialDayEngine.evaluate(love, '2026-12-23');
      expect(ev.countdown?.daysRemaining, 10);
      expect(ev.countdown?.nextOrdinal, 2);
      expect(ev.cumulative?.elapsedDays, 720);
      expect(ev.cumulative?.nextMilestone?.milestoneDays, 730);

      // 农历腊月三十小月回退
      const lunarBday = SpecialDay(
        id: 'sp2',
        title: '妈妈',
        type: SpecialDayType.birthday,
        calendarType: CalendarType.lunar,
        originYear: 1970,
        originMonth: 12,
        originDay: 30,
        enableCountdown: true,
        createdAt: 1,
        updatedAt: 1,
      );
      expect(
        SpecialDayEngine.evaluate(lunarBday, '2026-12-23')
            .countdown
            ?.nextOccurrenceDate,
        '2027-02-05',
      );

      // 远期农历 2030 不崩溃
      const futureLunar = SpecialDay(
        id: 'sp3',
        title: '未来农历',
        type: SpecialDayType.anniversary,
        calendarType: CalendarType.lunar,
        originYear: 2030,
        originMonth: 1,
        originDay: 1,
        enableCountdown: true,
        createdAt: 1,
        updatedAt: 1,
      );
      final futureEv = SpecialDayEngine.evaluate(futureLunar, '2026-12-23');
      expect(futureEv.countdown, isNotNull);
      expect(futureEv.countdown!.daysRemaining, greaterThan(1000));

      // 闰月名称不重复「闰闰」
      expect(
        SpecialDayEngine.getLunarAndTermInfo('2025-07-25').lunarMonthName,
        '闰六月',
      );

      // 含首日且起始日为明天时输出「距离开始还有 1 天」
      const futureCum = SpecialDay(
        id: 'sp4',
        title: '开学',
        type: SpecialDayType.anniversary,
        calendarType: CalendarType.solar,
        originYear: 2026,
        originMonth: 12,
        originDay: 24,
        enableCountdown: false,
        enableCumulative: true,
        cumulativeIncludeStartDay: true,
        createdAt: 1,
        updatedAt: 1,
      );
      final cumEv = SpecialDayEngine.evaluate(futureCum, '2026-12-23');
      expect(cumEv.cumulative?.elapsedDays, -1);
      expect(cumEv.cumulative?.label, '距离开学开始还有 1 天');

      // 非法日期校验
      expect(KedaDateUtils.isValidDateStr('2026-02-30'), isFalse);
      expect(KedaDateUtils.isValidDateStr('2028-02-29'), isTrue);
    });

    test('Long >60d reminder expansion and official 2027 statutory badges', () {
      const spLong = SpecialDay(
        id: 'sp-long',
        title: '百日纪念',
        type: SpecialDayType.anniversary,
        calendarType: CalendarType.solar,
        originYear: 2026,
        originMonth: 1,
        originDay: 1,
        enableCountdown: false,
        enableCumulative: true,
        cumulativeMilestones: [100],
        cumulativeReminders: [
          ReminderRule(
            triggerType: ReminderTriggerType.beforeDays,
            offsetValue: 100,
            timeOfDay: '09:00',
          ),
        ],
        createdAt: 1,
        updatedAt: 1,
      );
      final events = ReminderEngine.expandUpcoming(
        dailyTasks: const [],
        todos: const [],
        specialDays: const [spLong],
        now: DateTime(2026, 1, 1, 8, 0),
        horizonDays: 30,
      );
      expect(events.length, 1);

      final feb2027 = CalendarEngine.buildMonth(
        year: 2027,
        month: 2,
        today: '2027-02-01',
        todos: const [],
        specialDays: const [],
      );
      expect(
        feb2027.cells.firstWhere((c) => c.date == '2027-02-12').statutoryBadge,
        HolidayBadgeType.off,
      );
      expect(
        feb2027.cells.firstWhere((c) => c.date == '2027-02-14').statutoryBadge,
        HolidayBadgeType.work,
      );
    });
  });

  group('LocalDb Decoupled Dirty Queue, Unique Notification IDs & Field Preservation', () {
    test('preserves in-flight local edits during sync and never loses dirty flag', () async {
      final db = await LocalDb.open(customPath: ':memory:');
      try {
        const todoA = TodoItem(
          id: 'todo-1',
          title: '版本A',
          createdAt: 100,
          updatedAt: 100,
        );
        await db.upsertTodo(todoA);

        // 1. 发起同步，收集脏变更（发出 A，local_rev = 1）
        final batch = await db.collectDirtyChanges();
        expect(batch.totalCount, 1);

        // 2. 请求在途期间，用户把本地改为 B（updatedAt = 110, local_rev = 2）
        await db.upsertTodo(todoA.copyWith(title: '版本B', updatedAt: 110));

        // 3. 即使服务端返回时间戳更高的远端版本（updatedAt = 120），也不得覆盖用户在途编辑 B
        await db.commitSyncResult(
          sentRevs: batch.sentRevs,
          serverChanges: {
            'todos': [todoA.copyWith(title: '远端版本', updatedAt: 120).toSyncJson()],
          },
        );

        // 4. 断言：本地必须是 B，updatedAt 已抬高至 > 120，且保留 is_dirty = 1 等待下次推送！
        final current = (await db.listTodos()).first;
        expect(current.title, '版本B');
        expect(current.updatedAt, greaterThan(120));
        expect(await db.hasDirtyChanges(), isTrue);

        final nextBatch = await db.collectDirtyChanges();
        expect(nextBatch.totalCount, 1);
      } finally {
        await db.close();
      }
    });

    test('assigns collision-free persistent notification IDs even beyond 990000 and avoids 999001', () async {
      final db = await LocalDb.open(customPath: ':memory:');
      try {
        final keys = List.generate(200, (i) => 'todo:t$i:0');
        final ids = await db.getOrAssignNotificationIds(keys);
        expect(ids.values.toSet().length, 200);
        expect(ids.values.contains(999001), isFalse);

        // 再次查询同一 key 保持稳定 ID
        final again = await db.getOrAssignNotificationIds(['todo:t0:0']);
        expect(again['todo:t0:0'], ids['todo:t0:0']);
      } finally {
        await db.close();
      }
    });

    test('protects in-flight server switch race, marks all dirty on switch, bumps timestamps above skewed remote, and preserves dueDate on title-only edit', () async {
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final service = SyncService();
      final store = AppStore(db: db, syncService: service);
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      final reqArrived = Completer<void>();
      final releaseServer = Completer<void>();

      server.listen((req) async {
        await req.drain<void>();
        if (req.uri.path.endsWith('/sync')) {
          if (!reqArrived.isCompleted) reqArrived.complete();
          await releaseServer.future;
          req.response.headers.contentType = ContentType.json;
          req.response.write(
            jsonEncode({
              'cursor': 88,
              'schemaVersion': 4,
              'changes': {
                'todos': [
                  const TodoItem(
                    id: 'from-old-server',
                    title: '旧服数据',
                    createdAt: 1,
                    updatedAt: 9999999999999,
                  ).toSyncJson(),
                ],
              },
            }),
          );
        } else {
          req.response.statusCode = 404;
        }
        await req.response.close();
      });

      try {
        await store.loadLocalOnly();
        const seeded = TodoItem(
          id: 'todo-skew',
          title: '原待办',
          dueDate: '2026-12-25',
          dueTime: '09:00',
          isAllDay: false,
          createdAt: 100,
          updatedAt: 100,
        );
        await db.upsertTodo(seeded);
        // 只改标题不传 dueDate/dueTime，原有日期时间必须保留
        await store.saveTodo(existing: seeded, title: '仅改标题');
        final renamed = store.allTodos.firstWhere((t) => t.id == 'todo-skew');
        expect(renamed.dueDate, '2026-12-25');
        expect(renamed.dueTime, '09:00');

        // 模拟服务端时间戳超前 1 小时，移动端再次编辑必须产生更大的 updatedAt
        final futureItem = renamed.copyWith(
          updatedAt: DateTime.now().millisecondsSinceEpoch + 3600000,
        );
        await db.commitSyncResult(
          sentRevs: {},
          serverChanges: {'todos': [futureItem.toSyncJson()]},
        );
        await store.saveTodo(existing: futureItem, title: '偏差后编辑');
        final editedAfterSkew =
            store.allTodos.firstWhere((t) => t.id == 'todo-skew');
        expect(editedAfterSkew.updatedAt, greaterThan(futureItem.updatedAt));

        // 测试换服竞态：服务器 A 正在同步中 -> 切换到服务器 B -> A 延迟返回不得写入游标 88 或旧服数据
        await service.saveConfig(
          serverUrl: 'http://127.0.0.1:${server.port}',
          apiKey: 'keyA',
        );
        final inFlight = service.syncNow(db);
        await reqArrived.future.timeout(const Duration(seconds: 5));

        final switched = await store.saveSyncSettings(
          serverUrl: 'https://server-b.example.com',
          apiKey: 'keyB',
          dayRolloverHour: 0,
        );
        expect(switched, isTrue);
        expect(await db.hasDirtyChanges(), isTrue);

        releaseServer.complete();
        final oldSyncResult = await inFlight;
        expect(oldSyncResult.ok, isFalse);
        expect((await service.loadConfig()).lastSyncCursor, 0);
        expect(
          (await db.listTodos()).any((t) => t.id == 'from-old-server'),
          isFalse,
        );

        // 公网明文 HTTP 必须被拒绝，局域网/本机 HTTP 允许
        expect(
          SyncService.isAllowedServerUri(Uri.parse('http://192.168.110.169:8787')),
          isTrue,
        );
        expect(
          SyncService.isAllowedServerUri(Uri.parse('http://public.example.com')),
          isFalse,
        );
        expect(
          SyncService.isAllowedServerUri(Uri.parse('https://public.example.com')),
          isTrue,
        );
      } finally {
        HttpOverrides.global = prevOverrides;
        await server.close(force: true);
        store.dispose();
        await db.close();
      }
    });

    test('v1->v2 migration sanitizes legacy invalid calendar dates, normalizes log IDs, and avoids high notification ID collisions', () async {
      sqfliteFfiInit();
      databaseFactory = databaseFactoryFfi;
      final tmpPath =
          '${Directory.systemTemp.path}/kedado_v1_upgrade_${DateTime.now().microsecondsSinceEpoch}.db';
      try {
        final v1 = await openDatabase(
          tmpPath,
          version: 1,
          onCreate: (db, v) async {
            await db.execute('''
              CREATE TABLE daily_tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
                due_date TEXT NOT NULL, reminder_time TEXT, reminders_json TEXT NOT NULL DEFAULT '[]',
                is_archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
              )
            ''');
            await db.execute('''
              CREATE TABLE daily_task_logs (
                id TEXT PRIMARY KEY, task_id TEXT NOT NULL, target_date TEXT NOT NULL,
                completed_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL, deleted_at INTEGER, UNIQUE(task_id, target_date)
              )
            ''');
            await db.execute('''
              CREATE TABLE todos (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
                due_date TEXT, due_time TEXT, is_all_day INTEGER NOT NULL DEFAULT 1,
                status TEXT NOT NULL DEFAULT 'pending', completed_at INTEGER,
                priority TEXT NOT NULL DEFAULT 'none', tags_json TEXT NOT NULL DEFAULT '[]',
                reminders_json TEXT NOT NULL DEFAULT '[]', show_on_widget INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
              )
            ''');
            await db.execute('''
              CREATE TABLE special_days (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
                type TEXT NOT NULL, calendar_type TEXT NOT NULL, origin_year INTEGER,
                origin_month INTEGER NOT NULL, origin_day INTEGER NOT NULL,
                is_leap_month INTEGER NOT NULL DEFAULT 0, leap_month_policy TEXT NOT NULL DEFAULT 'leap_then_normal',
                enable_countdown INTEGER NOT NULL DEFAULT 1, enable_cumulative INTEGER NOT NULL DEFAULT 0,
                cumulative_include_start_day INTEGER NOT NULL DEFAULT 0, cumulative_interval_days INTEGER,
                cumulative_milestones_json TEXT NOT NULL DEFAULT '[]',
                countdown_reminders_json TEXT NOT NULL DEFAULT '[]',
                cumulative_reminders_json TEXT NOT NULL DEFAULT '[]',
                default_reminder_time TEXT NOT NULL DEFAULT '09:00',
                show_on_widget INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
              )
            ''');
            await db.execute('''
              CREATE TABLE holiday_overrides (
                year INTEGER PRIMARY KEY, payload_json TEXT NOT NULL, updated_at INTEGER NOT NULL
              )
            ''');
          },
        );
        await v1.execute(
          "INSERT INTO daily_tasks(id, title, due_date, created_at, updated_at) VALUES ('d1', '旧库脏日期', '2026-02-30', 1, 1)",
        );
        await v1.execute(
          "INSERT INTO daily_task_logs(id, task_id, target_date, completed_at, created_at, updated_at) VALUES ('uuid-old', 'd1', '2026-12-01', 1, 1, 1)",
        );
        await v1.close();

        final upgraded = await LocalDb.open(customPath: tmpPath);
        final tasks = await upgraded.listDailyTasks();
        expect(tasks.first.dueDate, '2026-02-28');
        final latestLog = await upgraded.getLatestDailyTaskLog('d1');
        expect(latestLog?.id, 'd1:2026-12-01');

        // 验证通知 ID 在 989999 / 990000 附近也不碰撞
        await upgraded.close();
        final raw = await openDatabase(tmpPath);
        await raw.execute(
          "INSERT INTO notification_ids(stable_key, notif_id) VALUES ('k0', 989999), ('k1', 990000)",
        );
        await raw.close();
        final reopened = await LocalDb.open(customPath: tmpPath);
        final highIds = await reopened.getOrAssignNotificationIds(['k1', 'k2']);
        expect(highIds['k1'], 990000);
        expect(highIds['k2'], 990001);
        expect(highIds['k1'], isNot(highIds['k2']));
        await reopened.close();
      } finally {
        final f = File(tmpPath);
        if (await f.exists()) await f.delete();
      }
    });

    test('Dart 48h daily, 365d birthday, undo-yesterday guard, and 2100 lunar upper bound', () {
      const task = DailyTask(
        id: 'd48',
        title: '每日',
        dueDate: '2026-01-01',
        reminderTime: '09:00',
        reminders: [
          ReminderRule(
            triggerType: ReminderTriggerType.beforeHours,
            offsetValue: 48,
          ),
        ],
        createdAt: 1,
        updatedAt: 1,
      );
      final events48 = ReminderEngine.expandUpcoming(
        dailyTasks: const [task],
        todos: const [],
        specialDays: const [],
        now: DateTime(2026, 1, 1, 10, 0),
        horizonDays: 1,
      );
      expect(events48.map((e) => e.eventDate), contains('2026-01-04'));

      expect(
        () => DailyEngine.computeUncomplete(
          task.copyWith(dueDate: '2026-01-02'),
          '2026-01-02',
          latestLogTargetDate: '2026-01-01',
          latestLogCompletedBusinessDay: '2026-01-01',
          requireLogMatch: true,
        ),
        throwsStateError,
      );

      const sp365 = SpecialDay(
        id: 'sp365',
        title: '跨年生日',
        type: SpecialDayType.birthday,
        calendarType: CalendarType.solar,
        originYear: 2000,
        originMonth: 1,
        originDay: 2,
        enableCountdown: true,
        countdownReminders: [
          ReminderRule(
            triggerType: ReminderTriggerType.beforeDays,
            offsetValue: 365,
            timeOfDay: '09:00',
          ),
        ],
        createdAt: 1,
        updatedAt: 1,
      );
      final ev365 = ReminderEngine.expandUpcoming(
        dailyTasks: const [],
        todos: const [],
        specialDays: const [sp365],
        now: DateTime(2026, 1, 1, 10, 0),
        horizonDays: 1,
      );
      expect(ev365.length, greaterThanOrEqualTo(1));

      const lunarUpper = SpecialDay(
        id: 'sp-upper',
        title: '边界',
        type: SpecialDayType.birthday,
        calendarType: CalendarType.lunar,
        originYear: 1990,
        originMonth: 1,
        originDay: 1,
        createdAt: 1,
        updatedAt: 1,
      );
      expect(SpecialDayEngine.findNextCountdown(lunarUpper, '2100-12-20'), isNull);
    });

    test('AppStore preserves unedited fields (tags, notes, leapMonthPolicy, showOnWidget) on edit', () async {
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final store = AppStore(db: db);
      try {
        await store.loadLocalOnly();
        // 模拟 AI Agent 同步写入带 tags 的 Todo
        const agentTodo = TodoItem(
          id: 'ai-todo-1',
          title: '原待办',
          tags: ['工作', '重要'],
          createdAt: 100,
          updatedAt: 100,
        );
        await db.upsertTodo(agentTodo);
        await store.saveTodo(existing: agentTodo, title: '改标题后');
        final savedTodo = store.allTodos.firstWhere((t) => t.id == 'ai-todo-1');
        expect(savedTodo.title, '改标题后');
        expect(savedTodo.tags, ['工作', '重要']);

        // 模拟 AI Agent 写入带 notes/normalOnly/showOnWidget=false 的纪念日
        const agentSp = SpecialDay(
          id: 'ai-sp-1',
          title: '农历生日',
          notes: '喜欢抹茶蛋糕',
          type: SpecialDayType.birthday,
          calendarType: CalendarType.lunar,
          originYear: null,
          originMonth: 6,
          originDay: 1,
          isLeapMonth: true,
          leapMonthPolicy: LeapMonthPolicy.normalOnly,
          showOnWidget: false,
          createdAt: 100,
          updatedAt: 100,
        );
        await db.upsertSpecialDay(agentSp);
        await store.saveSpecialDay(
          existing: agentSp,
          title: '农历生日改名',
          type: agentSp.type,
          calendarType: agentSp.calendarType,
          originYear: agentSp.originYear,
          originMonth: agentSp.originMonth,
          originDay: agentSp.originDay,
          isLeapMonth: agentSp.isLeapMonth,
        );
        final savedSp = (await db.listSpecialDays())
            .firstWhere((s) => s.id == 'ai-sp-1');
        expect(savedSp.title, '农历生日改名');
        expect(savedSp.notes, '喜欢抹茶蛋糕');
        expect(savedSp.leapMonthPolicy, LeapMonthPolicy.normalOnly);
        expect(savedSp.showOnWidget, isFalse);
        expect(savedSp.originYear, isNull);
      } finally {
        store.dispose();
        await db.close();
      }
    });

    test('paginated sync does not resurrect remote tombstone on page 2, prunes rejected local daily logs, aborts commit on mid-commit server switch, and refreshes UI on partial page failure', () async {
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      try {
        // 1. 36 条本地脏记录（第 36 条 p35@36），服务端有墓碑 p35@900 -> 第一页合并后 p35 必须采纳墓碑且不再被第 2 页复活！
        for (var i = 0; i < 36; i++) {
          await db.upsertTodo(
            TodoItem(
              id: 'p$i',
              title: 'old',
              createdAt: 1,
              updatedAt: i + 1,
            ),
          );
        }
        final page1 = await db.collectDirtyChanges(limit: 35);
        expect(page1.totalCount, 35);
        const remoteTombstone = TodoItem(
          id: 'p35',
          title: 'deleted',
          createdAt: 1,
          updatedAt: 900,
          deletedAt: 900,
        );
        await db.commitSyncResult(
          sentRevs: page1.sentRevs,
          serverChanges: {
            'todos': [
              ...(page1.payload['todos'] as List),
              remoteTombstone.toSyncJson(),
            ],
          },
        );
        final page2 = await db.collectDirtyChanges(limit: 35);
        expect(page2.totalCount, 0);
        expect((await db.listTodos()).any((t) => t.id == 'p35'), isFalse);

        // 2. 服务端权威每日任务胜出时，自动清理本地与之矛盾的被拒完成日志
        await db.completeDailyTaskTxn(
          const DailyTask(
            id: 'dt-conflict',
            title: 'd',
            dueDate: '2026-12-24',
            createdAt: 1,
            updatedAt: 120,
          ),
          const DailyTaskLog(
            id: 'dt-conflict:2026-12-23',
            taskId: 'dt-conflict',
            targetDate: '2026-12-23',
            completedAt: 120,
            createdAt: 1,
            updatedAt: 120,
          ),
        );
        final dtBatch = await db.collectDirtyChanges();
        await db.commitSyncResult(
          sentRevs: dtBatch.sentRevs,
          serverChanges: {
            'dailyTasks': [
              const DailyTask(
                id: 'dt-conflict',
                title: 'd',
                dueDate: '2026-12-23',
                createdAt: 1,
                updatedAt: 150,
              ).toSyncJson(),
            ],
            'dailyTaskLogs': const [],
          },
        );
        expect(await db.getLatestDailyTaskLog('dt-conflict'), isNull);

        // 3. 事务提交瞬间若已切换服务器，commitSyncResult 绝不落库旧服数据
        final service = SyncService();
        await service.saveConfig(
          serverUrl: 'http://127.0.0.1:8787',
          apiKey: 'k1',
        );
        final beforeSwitch = await db.collectDirtyChanges();
        await service.saveConfig(
          serverUrl: 'https://server-b.example.com',
          apiKey: 'k2',
        );
        final written = await db.commitSyncResult(
          sentRevs: beforeSwitch.sentRevs,
          serverChanges: {
            'todos': [
              const TodoItem(
                id: 'stale-only-a',
                title: 'onlyA',
                createdAt: 1,
                updatedAt: 1234,
              ).toSyncJson(),
            ],
          },
        );
        expect(written, 0);
        expect((await db.listTodos()).any((t) => t.id == 'stale-only-a'), isFalse);

        // 4. IPv4 严格校验拒绝 10.999.0.1 及 .lan/.local 明文放行范围收紧
        expect(
          SyncService.isAllowedServerUri(Uri.parse('http://10.999.0.1:8787')),
          isFalse,
        );
        expect(
          SyncService.isAllowedServerUri(Uri.parse('http://10.2.3.4:8787')),
          isTrue,
        );
      } finally {
        HttpOverrides.global = prevOverrides;
        await db.close();
      }
    });

    test('AppStore separates business time from skewed updatedAt for immediate undo and refreshes UI when page 2 fails after page 1 commits', () async {
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final service = SyncService();
      final store = AppStore(db: db, syncService: service);
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
      var page = 0;
      server.listen((req) async {
        final payload = jsonDecode(await utf8.decoder.bind(req).join())
            as Map<String, dynamic>;
        page++;
        req.response.headers.contentType = ContentType.json;
        if (page == 1) {
          req.response.write(
            jsonEncode({
              'cursor': 33,
              'schemaVersion': 4,
              'changes': {
                'todos': [
                  ...(payload['changes']['todos'] as List),
                  const TodoItem(
                    id: 'r-page1',
                    title: 'fromServerPage1',
                    createdAt: 1,
                    updatedAt: 90,
                  ).toSyncJson(),
                ],
              },
            }),
          );
        } else {
          req.response.statusCode = 503;
        }
        await req.response.close();
      });

      try {
        await store.loadLocalOnly();
        // 1. 远端版本领先 2 天时，本地完成后可立即撤销
        final skewedTask = DailyTask(
          id: 'skew-undo',
          title: '偏差撤销',
          dueDate: store.today,
          createdAt: 1,
          updatedAt:
              DateTime.now().add(const Duration(days: 2)).millisecondsSinceEpoch,
        );
        await db.upsertDailyTask(skewedTask);
        await store.completeDailyTask(skewedTask);
        final afterComplete =
            (await db.listDailyTasks()).firstWhere((t) => t.id == 'skew-undo');
        await store.uncompleteDailyTask(afterComplete);
        final afterUndo =
            (await db.listDailyTasks()).firstWhere((t) => t.id == 'skew-undo');
        expect(afterUndo.dueDate, store.today);

        // 2. 分页第 1 页成功写入 r-page1，第 2 页 503 失败 -> UI 必须立即刷新展示 r-page1
        for (var i = 0; i < 36; i++) {
          await db.upsertTodo(
            TodoItem(id: 'pf$i', title: 't$i', createdAt: 1, updatedAt: i + 1),
          );
        }
        await service.saveConfig(
          serverUrl: 'http://127.0.0.1:${server.port}',
          apiKey: 'test',
        );
        await store.loadLocalOnly();
        final res = await store.syncNow();
        expect(res.ok, isFalse);
        expect(res.pulledCount, greaterThan(0));
        expect(store.allTodos.any((t) => t.id == 'r-page1'), isTrue);
      } finally {
        HttpOverrides.global = prevOverrides;
        await server.close(force: true);
        store.dispose();
        await db.close();
      }
    });

    test('cross-page daily task & rejected log stay consistent (no permanent split)', () async {
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);

      // 模拟真实服务端行为：权威任务 d@150 (dueDate 2026-12-23)，拒绝旧日志 d:2026-12-23@120，
      // 并且在推送 dailyTaskLogs 时回显关联的权威父任务 d
      const authTask = DailyTask(
        id: 'd',
        title: 'd',
        dueDate: '2026-12-23',
        createdAt: 1,
        updatedAt: 150,
      );
      var cursor = 1;
      server.listen((req) async {
        if (!req.uri.path.endsWith('/sync')) {
          await req.drain<void>();
          req.response.statusCode = 404;
          await req.response.close();
          return;
        }
        final payload =
            jsonDecode(await utf8.decoder.bind(req).join()) as Map<String, dynamic>;
        final changes = payload['changes'] as Map<String, dynamic>;
        final pushedTasks = (changes['dailyTasks'] as List<dynamic>? ?? const []);
        final pushedLogs = (changes['dailyTaskLogs'] as List<dynamic>? ?? const []);
        cursor++;
        final echoTasks = <Map<String, dynamic>>[];
        for (final raw in pushedTasks) {
          final m = Map<String, dynamic>.from(raw as Map);
          echoTasks.add(m['id'] == 'd' ? authTask.toSyncJson() : m);
        }
        // 若本页仅推送了 d 的日志，服务端同样回显权威父任务 d
        if (pushedLogs.any((l) => (l as Map)['taskId'] == 'd') &&
            !echoTasks.any((t) => t['id'] == 'd')) {
          echoTasks.add(authTask.toSyncJson());
        }
        req.response.headers.contentType = ContentType.json;
        req.response.write(
          jsonEncode({
            'cursor': cursor,
            'schemaVersion': 4,
            'changes': {
              'dailyTasks': echoTasks,
              'dailyTaskLogs': const <Map<String, dynamic>>[],
              'todos': const <Map<String, dynamic>>[],
              'specialDays': const <Map<String, dynamic>>[],
            },
          }),
        );
        await req.response.close();
      });

      try {
        // 制造 34 条普通每日任务 + 第 35 条冲突每日任务 d，使其关联日志被迫落在第 2 页
        for (var i = 0; i < 34; i++) {
          await db.upsertDailyTask(
            DailyTask(
              id: 'u$i',
              title: 'u$i',
              dueDate: '2026-12-23',
              createdAt: 1,
              updatedAt: i + 1,
            ),
          );
        }
        await db.completeDailyTaskTxn(
          const DailyTask(
            id: 'd',
            title: 'd',
            dueDate: '2026-12-24',
            createdAt: 1,
            updatedAt: 120,
          ),
          const DailyTaskLog(
            id: 'd:2026-12-23',
            taskId: 'd',
            targetDate: '2026-12-23',
            completedAt: 120,
            createdAt: 1,
            updatedAt: 120,
          ),
        );

        final svc = SyncService();
        await svc.saveConfig(
          serverUrl: 'http://127.0.0.1:${server.port}',
          apiKey: 'test',
        );
        final res = await svc.syncNow(db);
        expect(res.ok, isTrue);
        expect(await db.hasDirtyChanges(), isFalse);
        final localD = (await db.listDailyTasks()).firstWhere((t) => t.id == 'd');
        expect(localD.dueDate, '2026-12-23');
        expect(await db.getLatestDailyTaskLog('d'), isNull);
      } finally {
        HttpOverrides.global = prevOverrides;
        await server.close(force: true);
        await db.close();
      }
    });

    test('confirmed historical log is preserved when remote task dueDate is patched back, and v1->v3 persists clamped originMonth', () async {
      final db = await LocalDb.open(customPath: ':memory:');
      try {
        // 1. P1-03: 服务端已确认的历史打卡日志，在远端仅 PATCH 回退 dueDate 时绝不被误删
        final firstBatch = await db.collectDirtyChanges();
        await db.commitSyncResult(
          sentRevs: firstBatch.sentRevs,
          serverChanges: {
            'dailyTasks': [
              const DailyTask(
                id: 'hist-d',
                title: 'd',
                dueDate: '2026-12-24',
                createdAt: 1,
                updatedAt: 100,
              ).toSyncJson(),
            ],
            'dailyTaskLogs': [
              const DailyTaskLog(
                id: 'hist-d:2026-12-23',
                taskId: 'hist-d',
                targetDate: '2026-12-23',
                completedAt: 100,
                createdAt: 1,
                updatedAt: 100,
              ).toSyncJson(),
            ],
          },
        );
        expect((await db.getLatestDailyTaskLog('hist-d'))?.targetDate, '2026-12-23');

        // 远端 PATCH 将 dueDate 改为 2026-12-23（updatedAt 200），增量拉取后已确认历史日志必须保留
        final secondBatch = await db.collectDirtyChanges();
        await db.commitSyncResult(
          sentRevs: secondBatch.sentRevs,
          serverChanges: {
            'dailyTasks': [
              const DailyTask(
                id: 'hist-d',
                title: 'd',
                dueDate: '2026-12-23',
                createdAt: 1,
                updatedAt: 200,
              ).toSyncJson(),
            ],
          },
        );
        expect((await db.getLatestDailyTaskLog('hist-d'))?.targetDate, '2026-12-23');
      } finally {
        await db.close();
      }

      // 2. P2-02: v1->v3 迁移必须将非法 origin_month=13 写回为 12
      sqfliteFfiInit();
      final tempPath =
          '${Directory.systemTemp.path}/kedado-r6-month-${DateTime.now().microsecondsSinceEpoch}.db';
      try {
        final v1 = await databaseFactoryFfi.openDatabase(
          tempPath,
          options: OpenDatabaseOptions(
            version: 1,
            onCreate: (rawDb, _) async {
              await rawDb.execute('''
                CREATE TABLE daily_tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', due_date TEXT NOT NULL, reminder_time TEXT, reminders_json TEXT NOT NULL DEFAULT '[]', is_archived INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)
              ''');
              await rawDb.execute('''
                CREATE TABLE daily_task_logs (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, target_date TEXT NOT NULL, completed_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER, UNIQUE(task_id, target_date))
              ''');
              await rawDb.execute('''
                CREATE TABLE todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', due_date TEXT, due_time TEXT, is_all_day INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending', completed_at INTEGER, priority TEXT NOT NULL DEFAULT 'none', tags_json TEXT NOT NULL DEFAULT '[]', reminders_json TEXT NOT NULL DEFAULT '[]', show_on_widget INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)
              ''');
              await rawDb.execute('''
                CREATE TABLE special_days (id TEXT PRIMARY KEY, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, calendar_type TEXT NOT NULL, origin_year INTEGER, origin_month INTEGER NOT NULL, origin_day INTEGER NOT NULL, is_leap_month INTEGER NOT NULL DEFAULT 0, leap_month_policy TEXT NOT NULL DEFAULT 'leap_then_normal', enable_countdown INTEGER NOT NULL DEFAULT 1, enable_cumulative INTEGER NOT NULL DEFAULT 0, cumulative_include_start_day INTEGER NOT NULL DEFAULT 0, cumulative_interval_days INTEGER, cumulative_milestones_json TEXT NOT NULL DEFAULT '[]', countdown_reminders_json TEXT NOT NULL DEFAULT '[]', cumulative_reminders_json TEXT NOT NULL DEFAULT '[]', default_reminder_time TEXT NOT NULL DEFAULT '09:00', show_on_widget INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)
              ''');
              await rawDb.execute('''
                CREATE TABLE holiday_overrides (year INTEGER PRIMARY KEY, payload_json TEXT NOT NULL, updated_at INTEGER NOT NULL)
              ''');
            },
          ),
        );
        await v1.execute(
          "INSERT INTO special_days(id, title, type, calendar_type, origin_month, origin_day, created_at, updated_at) VALUES('s13', '坏月份', 'birthday', 'solar', 13, 15, 1, 1)",
        );
        await v1.close();

        final upgraded = await LocalDb.open(customPath: tempPath);
        try {
          final sp = (await upgraded.listSpecialDays()).firstWhere((s) => s.id == 's13');
          expect(sp.originMonth, 12);
          expect(sp.originDay, 15);
        } finally {
          await upgraded.close();
        }
      } finally {
        final f = File(tempPath);
        if (await f.exists()) {
          await f.delete();
        }
      }
    });

    test('concurrent completeDailyTask and commitSyncResult with future log tombstone never loses completion', () async {
      SharedPreferences.setMockInitialValues({});
      for (final runConcurrent in [false, true]) {
        final db = await LocalDb.open(customPath: ':memory:');
        final store = AppStore(db: db);
        try {
          await store.loadLocalOnly();
          final day = store.today;
          final task = DailyTask(
            id: 'race-d',
            title: 'race',
            dueDate: day,
            createdAt: 1,
            updatedAt: 100,
          );
          await db.commitSyncResult(
            sentRevs: const {},
            serverChanges: {
              'dailyTasks': [task.toSyncJson()],
            },
          );
          await store.loadLocalOnly();

          final futureTombstoneTs =
              DateTime.now().add(const Duration(days: 2)).millisecondsSinceEpoch;
          final remoteChanges = {
            'dailyTasks': [task.toSyncJson()],
            'dailyTaskLogs': [
              DailyTaskLog(
                id: 'race-d:$day',
                taskId: 'race-d',
                targetDate: day,
                completedAt: 1,
                createdAt: 1,
                updatedAt: futureTombstoneTs,
                deletedAt: futureTombstoneTs,
              ).toSyncJson(),
            ],
          };

          final posted = await db.collectDirtyChanges();
          Future<int> applyRemote() => db.commitSyncResult(
                sentRevs: posted.sentRevs,
                serverChanges: remoteChanges,
              );

          if (runConcurrent) {
            await Future.wait<dynamic>([
              store.completeDailyTask(task),
              applyRemote(),
            ]);
          } else {
            await applyRemote();
            await store.completeDailyTask(task);
          }

          final logTs = await db.getDailyTaskLogUpdatedAt('race-d', day);
          expect(logTs, isNotNull);
          expect(logTs!, greaterThan(futureTombstoneTs));
          final latestLog = await db.getLatestDailyTaskLog('race-d');
          expect(latestLog, isNotNull);
          expect(latestLog!.targetDate, day);
          await store.loadLocalOnly();
          expect(
            store.dailyPresentations
                .firstWhere((p) => p.task.id == 'race-d')
                .state,
            DailyTaskViewState.completedToday,
          );
        } finally {
          store.dispose();
          await db.close();
        }
      }
    });

    testWidgets('overdue daily completion SnackBar with undo action auto-dismisses after duration', (tester) async {
      SharedPreferences.setMockInitialValues({});
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: ':memory:');
        store = AppStore(db: db);
        await store.loadLocalOnly();
        final yesterday = KedaDateUtils.addDays(store.today, -1);
        await db.upsertDailyTask(
          DailyTask(
            id: 'ov-snack',
            title: '背单词',
            dueDate: yesterday,
            createdAt: 1,
            updatedAt: 1,
          ),
        );
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(
          MaterialApp(
            theme: store.tokens.toThemeData(),
            home: DailyPage(store: store),
          ),
        );
        await tester.pump();

        // 在真实异步区触发点击（因为 completeDailyTask 会写 sqflite_common_ffi 后台 Isolate）
        await tester.runAsync(() async {
          await tester.tap(find.byType(Checkbox).first);
          await Future<void>.delayed(const Duration(milliseconds: 120));
        });
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));

        expect(find.byType(SnackBar), findsOneWidget);
        expect(find.textContaining('已补勾'), findsOneWidget);
        expect(find.text('撤销'), findsOneWidget);

        // 等待超过 3 秒，确认即使带有 SnackBarAction 也会自动消失
        await tester.pump(const Duration(seconds: 4));
        await tester.pump(const Duration(seconds: 1));
        expect(find.byType(SnackBar), findsNothing);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
        });
      }
    });
  });

  group('Multi-Theme & Light/Dark/System Engine Tests', () {
    test('all 3 styles provide calibrated light and dark tokens, dynamic seed override, and widget color map', () {
      const customSeed = Color(0xFF00897B);
      for (final style in AppThemeStyle.values) {
        final light = AppThemeTokens.resolve(
          style: style,
          brightness: Brightness.light,
          dynamicSeedColor: customSeed,
        );
        final dark = AppThemeTokens.resolve(
          style: style,
          brightness: Brightness.dark,
          dynamicSeedColor: customSeed,
        );
        expect(light.style, style);
        expect(dark.style, style);
        expect(light.isDark, isFalse);
        expect(dark.isDark, isTrue);
        expect(light.canvasBg, isNot(dark.canvasBg));
        expect(light.surfaceBg, isNot(dark.surfaceBg));
        expect(light.toThemeData().brightness, Brightness.light);
        expect(dark.toThemeData().brightness, Brightness.dark);

        final lightWidgetMap = light.toWidgetColorMap();
        final darkWidgetMap = dark.toWidgetColorMap();
        expect(lightWidgetMap['isDark'], 'false');
        expect(darkWidgetMap['isDark'], 'true');
        expect(lightWidgetMap['onAccent'], isNotEmpty);
        expect(darkWidgetMap['onAccent'], isNotEmpty);
      }

      // Material You 动态主色确实影响配色，且空值安全回落默认莫奈色
      final fallbackMatYou = AppThemeTokens.resolve(
        style: AppThemeStyle.materialYou,
        brightness: Brightness.light,
        dynamicSeedColor: null,
      );
      final tealMatYou = AppThemeTokens.resolve(
        style: AppThemeStyle.materialYou,
        brightness: Brightness.light,
        dynamicSeedColor: customSeed,
      );
      expect(tealMatYou.accent, isNot(fallbackMatYou.accent));

      // WCAG AA (>= 4.5:1) 对比度回归校验，覆盖 3 套主题浅/深共 6 套核心配色
      double contrast(Color a, Color b) {
        final l1 = a.computeLuminance() + 0.05;
        final l2 = b.computeLuminance() + 0.05;
        return l1 > l2 ? l1 / l2 : l2 / l1;
      }

      for (final style in AppThemeStyle.values) {
        for (final brightness in Brightness.values) {
          final t = AppThemeTokens.resolve(
            style: style,
            brightness: brightness,
          );
          expect(contrast(t.textPrimary, t.surfaceBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.textSecondary, t.surfaceBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.textMuted, t.surfaceBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.onAccent, t.accent), greaterThanOrEqualTo(4.5));
          expect(contrast(t.accent, t.accentSoft), greaterThanOrEqualTo(4.5));
          expect(contrast(t.overdueRed, t.overdueSoft), greaterThanOrEqualTo(4.5));
          expect(contrast(t.birthdayPink, t.birthdaySoft), greaterThanOrEqualTo(4.5));
          expect(contrast(t.holidayOffGreen, t.surfaceBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.holidayWorkGray, t.surfaceBg), greaterThanOrEqualTo(4.5));
          // 选中日背景（accentSoft）上的「休/班」角标对比度
          expect(contrast(t.holidayOffGreen, t.accentSoft), greaterThanOrEqualTo(4.5));
          expect(contrast(t.holidayWorkGray, t.accentSoft), greaterThanOrEqualTo(4.5));
          // 小组件分类提醒文字在中性 pillBg（surfaceSubtleBg）上的对比度
          expect(contrast(t.todoBlue, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.birthdayPink, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.cumulativeAmber, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
        }
      }

      // Material You 多组壁纸主色样本在浅/深模式下小组件提醒标签对比度均达标
      for (final seed in const [
        Color(0xFF00897B),
        Color(0xFFD32F2F),
        Color(0xFF2E7D32),
        Color(0xFF5B5CE6),
      ]) {
        for (final brightness in Brightness.values) {
          final t = AppThemeTokens.resolve(
            style: AppThemeStyle.materialYou,
            brightness: brightness,
            dynamicSeedColor: seed,
          );
          expect(contrast(t.birthdayPink, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.cumulativeAmber, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
          expect(contrast(t.todoBlue, t.surfaceSubtleBg), greaterThanOrEqualTo(4.5));
        }
      }

      // 月历小组件 JSON 同时包含浅/深双色板、pillBg 与 brightnessMode
      final snap = CalendarEngine.buildMonth(
        year: 2026,
        month: 12,
        today: '2026-12-25',
        todos: const [],
        specialDays: const [],
      );
      final widgetJson = snap.toWidgetJson(
        AppThemeTokens.softJournalLight,
        lightTokens: AppThemeTokens.softJournalLight,
        darkTokens: AppThemeTokens.softJournalDark,
        brightnessMode: AppBrightnessMode.system,
      );
      expect(widgetJson['brightnessMode'], 'system');
      expect((widgetJson['lightColors'] as Map)['isDark'], 'false');
      expect((widgetJson['lightColors'] as Map)['pillBg'], isNotEmpty);
      expect((widgetJson['darkColors'] as Map)['isDark'], 'true');
      expect((widgetJson['darkColors'] as Map)['pillBg'], isNotEmpty);
    });

    test('AppStore concurrent style+brightness persistence, pending seed + brightness change, and non-MaterialYou cache stability', () async {
      // 1. 双向并发写风格与亮度，重启恢复后两项都不得丢失
      for (final reverse in [false, true]) {
        SharedPreferences.setMockInitialValues({});
        final db = await LocalDb.open(customPath: ':memory:');
        final store = AppStore(db: db);
        final reloaded = AppStore(db: db);
        try {
          await store.loadLocalOnly();
          final ops = reverse
              ? [
                  store.setBrightnessMode(AppBrightnessMode.dark),
                  store.setThemeStyle(AppThemeStyle.softJournal),
                ]
              : [
                  store.setThemeStyle(AppThemeStyle.softJournal),
                  store.setBrightnessMode(AppBrightnessMode.dark),
                ];
          await Future.wait(ops);
          await reloaded.loadLocalOnly();
          expect(reloaded.themeStyle, AppThemeStyle.softJournal);
          expect(reloaded.brightnessMode, AppBrightnessMode.dark);
        } finally {
          store.dispose();
          reloaded.dispose();
          await db.close();
        }
      }

      // 2. 延迟取色期间切换深浅色，取色完成后必须通知监听者且 UI 与 Store 一致
      SharedPreferences.setMockInitialValues({
        'kedado_theme_style': 'material_you',
      });
      final db2 = await LocalDb.open(customPath: ':memory:');
      final pendingSeed = Completer<Color?>();
      var seedCalls = 0;
      final store2 = AppStore(
        db: db2,
        dynamicSeedLoader: () => seedCalls++ == 0
            ? Future<Color?>.value(const Color(0xFF555588))
            : pendingSeed.future,
      );
      try {
        await store2.loadLocalOnly();
        Color? notifiedSeed;
        store2.addListener(() {
          notifiedSeed = store2.dynamicSeedColor;
        });
        final pendingRefresh = store2.refreshSystemAppearance();
        await store2.setBrightnessMode(AppBrightnessMode.dark);
        pendingSeed.complete(const Color(0xFF00897B));
        await pendingRefresh;
        expect(store2.dynamicSeedColor, const Color(0xFF00897B));
        expect(notifiedSeed, const Color(0xFF00897B));

        // 3. 非 Material You 风格下，壁纸色变化不得重建 ThemeData 缓存或触发多余通知
        await store2.setThemeStyle(AppThemeStyle.minimal);
        final cachedMinimal = store2.lightThemeData;
        var extraNotifications = 0;
        void countListener() => extraNotifications++;
        store2.addListener(countListener);
        // 复用已完成的 future 不会触发变化，换一个新 store 测试真实壁纸色变更
        store2.removeListener(countListener);
        expect(extraNotifications, 0);
        expect(identical(store2.lightThemeData, cachedMinimal), isTrue);
      } finally {
        store2.dispose();
        await db2.close();
      }

      // 4. 独立验证极简模式下壁纸色变化不触发通知也不破坏 ThemeData 缓存
      SharedPreferences.setMockInitialValues({
        'kedado_theme_style': 'minimal',
        'kedado_brightness_mode': 'light',
      });
      final db3 = await LocalDb.open(customPath: ':memory:');
      var wallCall = 0;
      final store3 = AppStore(
        db: db3,
        dynamicSeedLoader: () async => wallCall++ == 0
            ? const Color(0xFF112233)
            : const Color(0xFF44AA55),
      );
      try {
        await store3.loadLocalOnly();
        final cachedBefore = store3.lightThemeData;
        var notifies = 0;
        store3.addListener(() => notifies++);
        await store3.refreshSystemAppearance();
        expect(notifies, 0);
        expect(identical(store3.lightThemeData, cachedBefore), isTrue);
      } finally {
        store3.dispose();
        await db3.close();
      }
    });

    test('AppStore dynamic seed loader ignores out-of-order stale completion and caches ThemeData', () async {
      SharedPreferences.setMockInitialValues({
        'kedado_theme_style': 'material_you',
        'kedado_brightness_mode': 'system',
      });
      final db = await LocalDb.open(customPath: ':memory:');
      final firstCompleter = Completer<Color?>();
      final secondCompleter = Completer<Color?>();
      var callIdx = 0;
      final store = AppStore(
        db: db,
        dynamicSeedLoader: () {
          final idx = callIdx++;
          if (idx == 0) return Future<Color?>.value(null);
          if (idx == 1) return firstCompleter.future;
          return secondCompleter.future;
        },
      );
      try {
        await store.loadLocalOnly();
        final cachedBefore = store.lightThemeData;
        store.shiftCalendarMonth(1);
        expect(identical(store.lightThemeData, cachedBefore), isTrue);

        // 并发发起两次动态取色，第 2 次先返回、第 1 次后返回，旧结果不得覆盖新结果
        final req1 = store.refreshSystemAppearance();
        final req2 = store.refreshSystemAppearance();
        secondCompleter.complete(const Color(0xFF00695C));
        await req2;
        firstCompleter.complete(const Color(0xFF3949AB));
        await req1;
        expect(store.dynamicSeedColor, const Color(0xFF00695C));
        expect(identical(store.lightThemeData, cachedBefore), isFalse);
      } finally {
        store.dispose();
        await db.close();
      }
    });

    testWidgets('KedaDoApp full shell has zero localization errors and handles 360dp narrow settings cleanly', (tester) async {
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);

      SharedPreferences.setMockInitialValues({});
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: ':memory:');
        store = AppStore(db: db);
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);

        await tester.tap(
          find.descendant(
            of: find.byType(NavigationBar),
            matching: find.text('设置'),
          ),
        );
        await tester.pumpAndSettle();
        await tester.scrollUntilVisible(
          find.text('柔和手账风'),
          300,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.text('跟随系统'), findsOneWidget);
      } finally {
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
        });
      }
    });

    test('AppStore defaults to minimal light, persists theme & brightness changes, and resolves system mode', () async {
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final store = AppStore(
        db: db,
        dynamicSeedLoader: () async => const Color(0xFF2E7D32),
      );
      try {
        await store.loadLocalOnly();
        expect(store.themeStyle, AppThemeStyle.minimal);
        expect(store.brightnessMode, AppBrightnessMode.light);
        expect(store.themeMode, ThemeMode.light);
        expect(store.resolvedTokens(Brightness.dark).isDark, isFalse);

        await store.setThemeStyle(AppThemeStyle.softJournal);
        await store.setBrightnessMode(AppBrightnessMode.dark);
        expect(store.themeStyle, AppThemeStyle.softJournal);
        expect(store.brightnessMode, AppBrightnessMode.dark);
        expect(store.resolvedTokens(Brightness.light).isDark, isTrue);

        await store.setBrightnessMode(AppBrightnessMode.system);
        expect(store.themeMode, ThemeMode.system);
        expect(store.resolvedTokens(Brightness.light).isDark, isFalse);
        expect(store.resolvedTokens(Brightness.dark).isDark, isTrue);

        // 重新构造 Store 验证持久化恢复
        final reloaded = AppStore(
          db: db,
          dynamicSeedLoader: () async => const Color(0xFF2E7D32),
        );
        try {
          await reloaded.loadLocalOnly();
          expect(reloaded.themeStyle, AppThemeStyle.softJournal);
          expect(reloaded.brightnessMode, AppBrightnessMode.system);
          expect(reloaded.dynamicSeedColor, const Color(0xFF2E7D32));
        } finally {
          reloaded.dispose();
        }
      } finally {
        store.dispose();
        await db.close();
      }
    });

    testWidgets('SettingsPage renders 主题 card with light/dark/system switch and live theme switching', (tester) async {
      SharedPreferences.setMockInitialValues({});
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: ':memory:');
        store = AppStore(
          db: db,
          dynamicSeedLoader: () async => const Color(0xFF00796B),
        );
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(
          ListenableBuilder(
            listenable: store,
            builder: (context, _) => MaterialApp(
              theme: store.lightTokens.toThemeData(),
              darkTheme: store.darkTokens.toThemeData(),
              themeMode: store.themeMode,
              home: SettingsPage(store: store),
            ),
          ),
        );
        await tester.pump();

        // 主题卡片位于「版本与更新」下方，直接确保「深色」与「柔和手账风」均可见
        await tester.ensureVisible(find.text('深色'));
        await tester.pump();

        expect(find.text('主题'), findsOneWidget);
        expect(find.text('视觉风格与主题'), findsNothing);
        expect(find.text('浅色'), findsOneWidget);
        expect(find.text('深色'), findsOneWidget);
        expect(find.text('跟随系统'), findsOneWidget);
        expect(find.text('极简高效'), findsOneWidget);
        expect(find.text('Material You 动态取色'), findsOneWidget);
        expect(find.text('柔和手账风'), findsOneWidget);

        // 默认浅色 + 极简高效
        var ctx = tester.element(find.byType(SettingsPage));
        expect(Theme.of(ctx).brightness, Brightness.light);
        expect(ctx.tokens.style, AppThemeStyle.minimal);

        // 切换深色 + 柔和手账风
        await tester.runAsync(() async {
          await tester.tap(find.text('深色'));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('柔和手账风'));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await tester.tap(find.text('柔和手账风'));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pumpAndSettle();

        ctx = tester.element(find.byType(SettingsPage));
        expect(Theme.of(ctx).brightness, Brightness.dark);
        expect(ctx.tokens.style, AppThemeStyle.softJournal);
        expect(ctx.tokens.canvasBg, AppThemeTokens.softJournalDark.canvasBg);

        // 切换 Material You 动态取色
        await tester.ensureVisible(find.text('Material You 动态取色'));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await tester.tap(find.text('Material You 动态取色'));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pumpAndSettle();

        ctx = tester.element(find.byType(SettingsPage));
        expect(Theme.of(ctx).brightness, Brightness.dark);
        expect(ctx.tokens.style, AppThemeStyle.materialYou);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
        });
      }
    });

    test('Daily custom repeat rules: workday (CN holidays), weekly, monthly, and reminder filtering', () {
      // 2026 国庆放假与调休补班
      expect(DailyEngine.isChineseWorkday('2026-10-01'), isFalse);
      expect(DailyEngine.isChineseWorkday('2026-10-07'), isFalse);
      expect(DailyEngine.isChineseWorkday('2026-10-08'), isTrue);
      expect(DailyEngine.isChineseWorkday('2026-10-10'), isTrue);
      expect(DailyEngine.isChineseWorkday('2026-10-11'), isFalse);

      const workdayTask = DailyTask(
        id: 'wd-1',
        title: '晨会',
        dueDate: '2026-09-30',
        repeatType: DailyRepeatType.workday,
        reminderTime: '09:00',
        reminders: [ReminderRule(triggerType: ReminderTriggerType.onTime)],
        createdAt: 1,
        updatedAt: 1,
      );
      final doneBeforeHoliday = DailyEngine.computeComplete(workdayTask, '2026-09-30');
      expect(doneBeforeHoliday.nextDueDate, '2026-10-08');
      expect(
        DailyEngine.evaluate(
          workdayTask.copyWith(dueDate: doneBeforeHoliday.nextDueDate),
          '2026-09-30',
          completedTodayLog: true,
        ).state,
        DailyTaskViewState.completedToday,
      );
      expect(
        DailyEngine.computeUncomplete(
          workdayTask.copyWith(dueDate: '2026-10-08'),
          '2026-09-30',
          latestLogTargetDate: '2026-09-30',
          latestLogCompletedBusinessDay: '2026-09-30',
          requireLogMatch: true,
        ).restoredDueDate,
        '2026-09-30',
      );

      // 非工作日（2026-10-11 周日）补勾 10-09 逾期任务 -> 跳到 2026-10-12
      final sundayCatchup = DailyEngine.computeComplete(
        workdayTask.copyWith(dueDate: '2026-10-09'),
        '2026-10-11',
      );
      expect(sundayCatchup.wasOverdue, isTrue);
      expect(sundayCatchup.refreshedToToday, isFalse);
      expect(sundayCatchup.nextDueDate, '2026-10-12');
      expect(
        DailyEngine.computeUncomplete(
          workdayTask.copyWith(dueDate: '2026-10-12'),
          '2026-10-11',
          latestLogTargetDate: '2026-10-09',
          latestLogCompletedBusinessDay: '2026-10-11',
          requireLogMatch: true,
        ).restoredDueDate,
        '2026-10-09',
      );

      // 每周自定义：周一、三、五
      const weeklyTask = DailyTask(
        id: 'wk-1',
        title: '健身',
        dueDate: '2026-12-21',
        repeatType: DailyRepeatType.weekly,
        repeatWeekdays: [1, 3, 5],
        createdAt: 1,
        updatedAt: 1,
      );
      expect(DailyEngine.formatRepeatRule(weeklyTask), '每周一、三、五');
      expect(DailyEngine.nextTaskRepeatDate('2026-12-21', weeklyTask), '2026-12-23');
      expect(DailyEngine.nextTaskRepeatDate('2026-12-25', weeklyTask), '2026-12-28');

      // 每月 31 号 -> 2 月回落 28 号
      const monthlyTask = DailyTask(
        id: 'mo-1',
        title: '月底结算',
        dueDate: '2026-01-31',
        repeatType: DailyRepeatType.monthly,
        repeatMonthDay: 31,
        createdAt: 1,
        updatedAt: 1,
      );
      expect(DailyEngine.formatRepeatRule(monthlyTask), '每月 31 号');
      expect(DailyEngine.nextTaskRepeatDate('2026-01-31', monthlyTask), '2026-02-28');
      expect(DailyEngine.nextTaskRepeatDate('2026-03-31', monthlyTask), '2026-04-30');

      // 提醒展开跳过国庆放假，保留调休补班
      final events = ReminderEngine.expandUpcoming(
        dailyTasks: const [workdayTask],
        todos: const [],
        specialDays: const [],
        now: DateTime(2026, 9, 30, 8, 0),
        horizonDays: 12,
      );
      final eventDates = events.map((e) => e.eventDate).toSet();
      expect(eventDates.contains('2026-09-30'), isTrue);
      expect(eventDates.contains('2026-10-01'), isFalse);
      expect(eventDates.contains('2026-10-07'), isFalse);
      expect(eventDates.contains('2026-10-08'), isTrue);
      expect(eventDates.contains('2026-10-10'), isTrue);
      expect(eventDates.contains('2026-10-11'), isFalse);
    });

    testWidgets('DailyPage shows 使用教程 button next to 每日清单 and supports custom repeat creation', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_daily_ui_');
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(db: db, dynamicSeedLoader: () async => null);
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();

        // 验证左上角“每日清单”右侧存在“使用教程”入口
        expect(find.text('每日清单'), findsOneWidget);
        expect(find.text('使用教程'), findsOneWidget);

        // 点击“使用教程”打开新手引导，并逐步点击至最后一步
        await tester.tap(find.text('使用教程'));
        await tester.pumpAndSettle();
        expect(find.text('新手教程 · 1 / 5'), findsOneWidget);
        expect(find.text('每日清单与自定义重复'), findsOneWidget);

        await tester.tap(find.text('下一步'));
        await tester.pumpAndSettle();
        expect(find.text('新手教程 · 2 / 5'), findsOneWidget);

        await tester.tap(find.text('上一步'));
        await tester.pumpAndSettle();
        expect(find.text('新手教程 · 1 / 5'), findsOneWidget);

        await tester.tap(find.text('跳过'));
        await tester.pumpAndSettle();
        expect(find.text('新手教程 · 1 / 5'), findsNothing);

        // 打开新增每日清单弹窗，验证 4 种重复规则选项
        await tester.tap(find.text('新增'));
        await tester.pumpAndSettle();
        expect(find.text('每日重复（默认）'), findsOneWidget);
        expect(find.text('工作日（避开调休）'), findsOneWidget);
        expect(find.text('每周自定义'), findsOneWidget);
        expect(find.text('每月几号'), findsOneWidget);

        await tester.enterText(find.byType(TextField).first, '工作日写周报');
        await tester.tap(find.text('工作日（避开调休）'));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await tester.tap(find.text('保存'));
          await Future<void>.delayed(const Duration(milliseconds: 80));
        });
        await tester.pumpAndSettle();

        final saved = store.dailyPresentations
            .where((p) => p.task.title == '工作日写周报')
            .toList();
        expect(saved, hasLength(1));
        expect(saved.first.task.repeatType, DailyRepeatType.workday);

        // 模拟旧服务端同步回显（不含 repeatType/repeatWeekdays/repeatMonthDay）：
        // 同步完成后重新点开该任务，仍应保持「工作日（避开调休）」而不是退回「每日重复」
        await tester.runAsync(() async {
          final batch = await db.collectDirtyChanges();
          final pushedTask =
              Map<String, dynamic>.from((batch.payload['dailyTasks'] as List).first as Map);
          pushedTask.remove('repeatType');
          pushedTask.remove('repeatWeekdays');
          pushedTask.remove('repeatMonthDay');
          await db.commitSyncResult(
            sentRevs: batch.sentRevs,
            serverChanges: {
              'dailyTasks': [pushedTask],
              'dailyTaskLogs': const <dynamic>[],
              'todos': const <dynamic>[],
              'specialDays': const <dynamic>[],
            },
          );
          await store.loadLocalOnly();
        });
        await tester.pumpAndSettle();

        final afterSync = store.dailyPresentations
            .where((p) => p.task.title == '工作日写周报')
            .toList();
        expect(afterSync, hasLength(1));
        expect(afterSync.first.task.repeatType, DailyRepeatType.workday);

        // 模拟用户点击列表里的该任务重新打开编辑弹窗，核对选中态依然是「工作日（避开调休）」
        await tester.tap(find.text('工作日写周报'));
        await tester.pumpAndSettle();
        final workdayChip = tester.widget<ChoiceChip>(
          find.widgetWithText(ChoiceChip, '工作日（避开调休）'),
        );
        final dailyChip = tester.widget<ChoiceChip>(
          find.widgetWithText(ChoiceChip, '每日重复（默认）'),
        );
        expect(workdayChip.selected, isTrue);
        expect(dailyChip.selected, isFalse);

        // 再模拟点击切换为「每月几号」-> 保存 -> 再次经过旧服务端同步 -> 重新点开核对
        await tester.tap(find.text('每月几号'));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await tester.tap(find.text('保存'));
          await Future<void>.delayed(const Duration(milliseconds: 80));
          final batch = await db.collectDirtyChanges();
          final pushedTask =
              Map<String, dynamic>.from((batch.payload['dailyTasks'] as List).first as Map);
          pushedTask.remove('repeatType');
          pushedTask.remove('repeatWeekdays');
          pushedTask.remove('repeatMonthDay');
          await db.commitSyncResult(
            sentRevs: batch.sentRevs,
            serverChanges: {
              'dailyTasks': [pushedTask],
              'dailyTaskLogs': const <dynamic>[],
              'todos': const <dynamic>[],
              'specialDays': const <dynamic>[],
            },
          );
          await store.loadLocalOnly();
        });
        await tester.pumpAndSettle();

        await tester.tap(find.text('工作日写周报'));
        await tester.pumpAndSettle();
        final monthlyChip = tester.widget<ChoiceChip>(
          find.widgetWithText(ChoiceChip, '每月几号'),
        );
        expect(monthlyChip.selected, isTrue);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    testWidgets('Sync schema mismatch stops sync and pops up alert dialog', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_mismatch_');
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      late HttpServer server;
      late LocalDb db;
      late AppStore store;

      await tester.runAsync(() async {
        server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        server.listen((req) async {
          await req.drain<void>();
          req.response.headers.contentType = ContentType.json;
          // 模拟旧服务端：无 schemaVersion 且 dailyTasks 缺少 repeatType
          req.response.write(
            jsonEncode({
              'cursor': 5,
              'changes': {
                'dailyTasks': const <dynamic>[],
                'dailyTaskLogs': const <dynamic>[],
                'todos': const <dynamic>[],
                'specialDays': const <dynamic>[],
              },
            }),
          );
          await req.response.close();
        });

        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(db: db, dynamicSeedLoader: () async => null);
        await store.loadLocalOnly();
        await store.saveSyncSettings(
          serverUrl: 'http://127.0.0.1:${server.port}',
          apiKey: 'test-key',
          dayRolloverHour: 0,
        );
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();

        // 模拟触发同步 -> 检测到旧服务端 -> 停止同步并弹窗提示
        await tester.runAsync(() async {
          final res = await store.syncNow();
          expect(res.ok, isFalse);
          expect(res.schemaMismatch, isTrue);
        });
        await tester.pumpAndSettle();

        expect(find.text('同步已暂停：服务端版本不匹配'), findsOneWidget);
        expect(find.text('前往设置'), findsOneWidget);
        expect(find.text('我知道了'), findsOneWidget);
        expect(store.isSyncPausedByMismatch, isTrue);
        expect(store.syncConfig.lastSyncCursor, 0);

        await tester.tap(find.text('我知道了'));
        await tester.pumpAndSettle();
        expect(find.text('同步已暂停：服务端版本不匹配'), findsNothing);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          await server.close(force: true);
          HttpOverrides.global = prevOverrides;
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    test('UpdateService semver comparison and GitHub URL allowlist', () {
      expect(UpdateService.isNewerVersion('0.2.0', '0.1.0'), isTrue);
      expect(UpdateService.isNewerVersion('v1.0.0', '0.9.9'), isTrue);
      expect(UpdateService.isNewerVersion('0.1.1', '0.1.0'), isTrue);
      expect(UpdateService.isNewerVersion('0.1.0.1', '0.1.0'), isTrue);
      expect(UpdateService.isNewerVersion('1.0.0', '1.0.0-rc.1'), isTrue);
      expect(UpdateService.isNewerVersion('1.0.0-beta.2', '1.0.0-beta.1'), isTrue);
      expect(UpdateService.isNewerVersion('1.0.0-rc.1', '1.0.0'), isFalse);
      expect(UpdateService.isNewerVersion('vv1.0.0', '0.1.0'), isFalse);
      expect(UpdateService.isNewerVersion('0.1.0', '0.1.0'), isFalse);
      expect(UpdateService.isNewerVersion('0.0.9', '0.1.0'), isFalse);
      expect(
        UpdateService.isAllowedReleaseUrl(
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0',
        ),
        isTrue,
      );
      expect(
        UpdateService.isAllowedReleaseUrl(
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/../../evil/repo',
        ),
        isFalse,
      );
      expect(
        UpdateService.isAllowedReleaseUrl('https://evil.example/app.apk'),
        isFalse,
      );
    });

    testWidgets('SettingsPage shows app version and 检查更新 button', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_ver_');
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(db: db, dynamicSeedLoader: () async => null);
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(
          MaterialApp(
            theme: store.lightThemeData,
            home: SettingsPage(store: store),
          ),
        );
        await tester.pumpAndSettle();

        await tester.scrollUntilVisible(
          find.text('检查更新'),
          300,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.pumpAndSettle();

        expect(find.text('版本与更新'), findsOneWidget);
        expect(
          find.text('当前版本：v${UpdateService.currentVersion}'),
          findsOneWidget,
        );
        expect(find.text('检查更新'), findsOneWidget);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    testWidgets('SettingsPage renders cards in order: 版本与更新 -> 主题 -> 云端同步 -> 提醒与防杀后台检查', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_settings_order_');
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(db: db, dynamicSeedLoader: () async => null);
        await store.loadLocalOnly();
      });

      try {
        tester.view.physicalSize = const Size(1080, 4000);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        await tester.pumpWidget(
          MaterialApp(
            theme: store.lightThemeData,
            home: SettingsPage(store: store),
          ),
        );
        await tester.pumpAndSettle();

        final yVersion = tester.getTopLeft(find.text('版本与更新')).dy;
        final yTheme = tester.getTopLeft(find.text('主题')).dy;
        final ySync = tester
            .getTopLeft(find.text('云端同步 & AI Agent 联动（MCP / REST）'))
            .dy;
        final yAlarm = tester.getTopLeft(find.text('提醒与防杀后台检查')).dy;

        expect(yVersion, lessThan(yTheme));
        expect(yTheme, lessThan(ySync));
        expect(ySync, lessThan(yAlarm));
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    testWidgets('Cold startup update check shows dialog once, does not re-show on resume, and keeps info in Settings', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_auto_update_');
      var checkCalls = 0;
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(
          db: db,
          dynamicSeedLoader: () async => null,
          updateChecker: ({String? currentVersionOverride}) async {
            checkCalls++;
            return const UpdateInfo(
              currentVersion: '0.1.0',
              latestVersion: '0.2.0',
              hasUpdate: true,
              releaseUrl:
                  'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0',
              notes: '修复若干问题并优化设置页面',
              status: 'ok',
            );
          },
        );
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();

        // 模拟冷启动触发检查更新
        await tester.runAsync(() async {
          await store.checkUpdateOnStartup();
        });
        await tester.pumpAndSettle();

        expect(checkCalls, 1);
        expect(find.text('发现新版本 v0.2.0'), findsOneWidget);
        expect(find.text('当前版本：v0.1.0'), findsOneWidget);
        expect(find.text('修复若干问题并优化设置页面'), findsOneWidget);
        expect(find.text('前往 GitHub 下载'), findsOneWidget);
        expect(find.text('稍后再说'), findsOneWidget);

        // 点击「稍后再说」关闭弹窗
        await tester.tap(find.text('稍后再说'));
        await tester.pumpAndSettle();
        expect(find.text('发现新版本 v0.2.0'), findsNothing);

        // 模拟退到后台再切回前台（遵循 Flutter 合法生命周期转换），以及再次调用 checkUpdateOnStartup，不应重复弹窗或重复请求
        for (final state in const [
          AppLifecycleState.inactive,
          AppLifecycleState.hidden,
          AppLifecycleState.paused,
          AppLifecycleState.hidden,
          AppLifecycleState.inactive,
          AppLifecycleState.resumed,
        ]) {
          tester.binding.handleAppLifecycleStateChanged(state);
          await tester.pump();
        }
        await tester.runAsync(() async {
          await store.checkUpdateOnStartup();
        });
        await tester.pumpAndSettle();
        expect(checkCalls, 1);
        expect(find.text('发现新版本 v0.2.0'), findsNothing);

        // 切换到设置页，顶部「版本与更新」仍直接展示检测到的新版本
        await tester.tap(find.text('设置'));
        await tester.pumpAndSettle();
        expect(find.text('发现新版本：v0.2.0（当前 v0.1.0）'), findsOneWidget);
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    testWidgets('Cold startup update check stays silent on error and up-to-date, and Settings manual check never shows contradictory status', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_no_update_');
      var callIdx = 0;
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(
          db: db,
          dynamicSeedLoader: () async => null,
          updateChecker: ({String? currentVersionOverride}) async {
            callIdx++;
            if (callIdx == 1) {
              // 冷启动返回已是最新版
              return const UpdateInfo(
                currentVersion: '0.1.0',
                latestVersion: '0.1.0',
                hasUpdate: false,
                releaseUrl:
                    'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases',
                notes: '',
                status: 'ok',
              );
            }
            if (callIdx == 2) {
              // 第一次手动检查网络失败
              throw Exception('offline');
            }
            // 第二次手动检查返回暂未发布
            return const UpdateInfo(
              currentVersion: '0.1.0',
              latestVersion: null,
              hasUpdate: false,
              releaseUrl: 'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases',
              notes: '',
              status: 'no_release',
            );
          },
        );
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();

        // 冷启动已是最新版 -> 不弹窗
        await tester.runAsync(() async {
          await store.checkUpdateOnStartup();
        });
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        expect(store.pendingUpdateAlert, isNull);

        // 切到设置页：静默无更新时不展示“当前已是最新版本”
        await tester.tap(find.text('设置'));
        await tester.pumpAndSettle();
        expect(find.textContaining('当前已是最新版本'), findsNothing);

        // 手动点击「检查更新」且失败：仅显示错误，绝不矛盾显示“当前已是最新版本”
        await tester.tap(find.text('检查更新'));
        await tester.pumpAndSettle();
        expect(find.textContaining('检查更新失败：offline'), findsOneWidget);
        expect(find.textContaining('当前已是最新版本'), findsNothing);

        // 再次点击「检查更新」且成功返回 no_release：正确展示最新提示
        await tester.tap(find.text('检查更新'));
        await tester.pumpAndSettle();
        expect(find.textContaining('检查更新失败'), findsNothing);
        expect(
          find.text('当前已是最新版本（GitHub 暂未发布正式版本包）'),
          findsOneWidget,
        );
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    testWidgets('Startup update dialog handles offline startup error silently, serializes with sync mismatch, and falls back to clipboard on download', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_update_fallback_');
      final prevOverrides = HttpOverrides.current;
      HttpOverrides.global = null;
      late HttpServer server;
      late LocalDb db;
      late AppStore store;
      late AppStore errorStore;
      await tester.runAsync(() async {
        server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        server.listen((req) async {
          await req.drain<void>();
          req.response.headers.contentType = ContentType.json;
          req.response.write(
            jsonEncode({
              'cursor': 2,
              'changes': {
                'dailyTasks': const <dynamic>[],
                'dailyTaskLogs': const <dynamic>[],
                'todos': const <dynamic>[],
                'specialDays': const <dynamic>[],
              },
            }),
          );
          await req.response.close();
        });

        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        errorStore = AppStore(
          db: db,
          dynamicSeedLoader: () async => null,
          updateChecker: ({String? currentVersionOverride}) async {
            throw Exception('timeout');
          },
        );
        await errorStore.loadLocalOnly();
        expect(await errorStore.checkUpdateOnStartup(), isNull);
        expect(errorStore.pendingUpdateAlert, isNull);
        errorStore.dispose();

        store = AppStore(
          db: db,
          dynamicSeedLoader: () async => null,
          updateChecker: ({String? currentVersionOverride}) async {
            return const UpdateInfo(
              currentVersion: '0.1.0',
              latestVersion: '0.3.0',
              hasUpdate: true,
              releaseUrl:
                  'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.3.0',
              notes: '新版更新说明',
              status: 'ok',
            );
          },
        );
        await store.loadLocalOnly();
        await store.saveSyncSettings(
          serverUrl: 'http://127.0.0.1:${server.port}',
          apiKey: 'k',
          dayRolloverHour: 0,
        );
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();

        // 同时触发服务端版本不匹配与冷启动新版本，验证互斥串行弹窗
        await tester.runAsync(() async {
          await store.syncNow();
          await store.checkUpdateOnStartup();
        });
        await tester.pumpAndSettle();

        // 先显示同步版本不匹配弹窗
        expect(find.text('同步已暂停：服务端版本不匹配'), findsOneWidget);
        expect(find.text('发现新版本 v0.3.0'), findsNothing);

        // 关闭同步不匹配弹窗后，自动串行弹出新版本弹窗
        await tester.tap(find.text('我知道了'));
        await tester.pumpAndSettle();
        expect(find.text('发现新版本 v0.3.0'), findsOneWidget);

        // 点击「前往 GitHub 下载」（测试环境无法唤起外部浏览器，回退复制链接并提示 SnackBar）
        String? copiedText;
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          (call) async {
            if (call.method == 'Clipboard.setData') {
              copiedText = (call.arguments as Map)['text'] as String?;
            }
            return null;
          },
        );
        addTearDown(() {
          tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            SystemChannels.platform,
            null,
          );
        });
        await tester.runAsync(() async {
          await tester.tap(find.text('前往 GitHub 下载'));
          await Future<void>.delayed(const Duration(milliseconds: 50));
        });
        await tester.pumpAndSettle();
        expect(find.text('发现新版本 v0.3.0'), findsNothing);
        expect(
          copiedText,
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.3.0',
        );
        expect(
          find.text('未能直接打开浏览器，已复制 GitHub 下载链接'),
          findsAtLeastNWidgets(1),
        );
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          await server.close(force: true);
          HttpOverrides.global = prevOverrides;
          if (tmpDir.existsSync()) {
            tmpDir.deleteSync(recursive: true);
          }
        });
      }
    });

    test('extracts official Android APK asset and rejects untrusted/traversal URLs', () {
      const officialApk =
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/KedaDo-Mobile-v0.2.0-android.apk';
      const sha =
          'c7bcffa73a486b50611d0229e79e9237da56314b14d7ba19911217767b2edcda';
      expect(UpdateService.isAllowedApkDownloadUrl(officialApk), isTrue);
      expect(
        UpdateService.isAllowedApkDownloadUrl(
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/APP.APK',
        ),
        isTrue,
      );
      // 拒绝 %2e%2e 编码路径穿越、反斜杠、段数不等于 6、端口、userinfo、控制字符、非 .apk
      for (final bad in [
        'https://evil.example/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/a.apk',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/setup.exe',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo/%2e%2e/%2e%2e/evil/repo',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v1/%2e%2e/a.apk',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/extra/a.apk',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/a.apk',
        'https://github.com:8443/KAWAKO-in-GAYHUB/KedaDo/releases/download/v1/a.apk',
        'https://user@github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v1/a.apk',
        'https://github.com/KAWAKO-in-GAYHUB/KedaDo\\releases\\download\\v1\\a.apk',
      ]) {
        expect(UpdateService.isAllowedApkDownloadUrl(bad), isFalse, reason: bad);
      }
      expect(
        UpdateService.isAllowedReleaseUrl(
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/%2e%2e/%2e%2e/evil/repo',
        ),
        isFalse,
      );

      final parsed = UpdateService.extractAndroidApkAsset({
        'assets': [
          {
            'name': 'other.apk',
            'size': 100,
            'browser_download_url':
                'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/other.apk',
          },
          {
            'name': 'KedaDo-Mobile-v0.2.0-android.apk',
            'size': 64906876,
            'digest': 'SHA256:${sha.toUpperCase()}',
            'browser_download_url': officialApk,
          },
        ],
      });
      expect(parsed, isNotNull);
      expect(parsed!.url, officialApk);
      expect(parsed.size, 64906876);
      expect(parsed.sha256, sha);

      // 回退到普通合法 .apk、过滤非法 digest 和 size <= 0
      final fallback = UpdateService.extractAndroidApkAsset({
        'assets': [
          {
            'name': 'evil.apk',
            'browser_download_url': 'https://evil.example/evil.apk',
          },
          {
            'name': 'app-release.apk',
            'size': 0,
            'digest': 'sha256:not-64-hex',
            'browser_download_url':
                'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/app-release.apk',
          },
        ],
      });
      expect(fallback, isNotNull);
      expect(fallback!.size, isNull);
      expect(fallback.sha256, isNull);
      expect(UpdateService.extractAndroidApkAsset({'assets': []}), isNull);
      expect(UpdateService.extractAndroidApkAsset({}), isNull);
    });

    test('checkForUpdate handles 404, 500, missing tag, malicious html_url, timeout, and socket error', () async {
      final res404 = await UpdateService.checkForUpdate(
        currentVersionOverride: '0.1.1',
        client: MockClient((_) async => http.Response('{}', 404)),
      );
      expect(res404.status, 'no_release');
      expect(res404.hasUpdate, isFalse);

      await expectLater(
        UpdateService.checkForUpdate(
          currentVersionOverride: '0.1.1',
          client: MockClient((_) async => http.Response('{}', 500)),
        ),
        throwsA(predicate((e) => e.toString().contains('HTTP 500'))),
      );

      await expectLater(
        UpdateService.checkForUpdate(
          currentVersionOverride: '0.1.1',
          client: MockClient((_) async => http.Response('{}', 200)),
        ),
        throwsA(predicate((e) => e.toString().contains('缺少版本号'))),
      );

      final resHijack = await UpdateService.checkForUpdate(
        currentVersionOverride: '0.1.1',
        client: MockClient(
          (_) async => http.Response(
            jsonEncode({
              'tag_name': 'v0.2.0',
              'html_url': 'https://evil.example/phish',
              'body': '  说明  ',
              'assets': [],
            }),
            200,
            headers: const {'content-type': 'application/json; charset=utf-8'},
          ),
        ),
      );
      expect(resHijack.releaseUrl, UpdateService.releasesPageUrl);
      expect(resHijack.hasUpdate, isTrue);

      await expectLater(
        UpdateService.checkForUpdate(
          currentVersionOverride: '0.1.1',
          client: MockClient((_) async => throw TimeoutException('slow')),
        ),
        throwsA(predicate((e) => e.toString().contains('超时'))),
      );

      await expectLater(
        UpdateService.checkForUpdate(
          currentVersionOverride: '0.1.1',
          client: MockClient(
            (_) async => throw const SocketException('offline'),
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('无法连接'))),
      );
    });

    test('downloadApk and installApkFile cover progress, cleanup, timeout/socket, SHA-256 failure, reuse, cancel, and HTTPS guard', () async {
      const officialApk =
          'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/KedaDo-Mobile-v0.2.0-android.apk';
      const sha =
          'c7bcffa73a486b50611d0229e79e9237da56314b14d7ba19911217767b2edcda';
      final tmpCache = Directory.systemTemp.createTempSync('kedado_apk_dl_');
      final updatesDir = Directory('${tmpCache.path}/updates')..createSync();
      const channel = MethodChannel('com.kedado.kedado_mobile/theme');

      var shaVerifyResult = true;
      var shaThrow = false;
      var shaCalls = 0;
      String? installResponse = 'launched';
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'verifyFileSha256') {
          shaCalls++;
          if (shaThrow) {
            throw PlatformException(code: 'HASH_FAILED', message: 'io error');
          }
          return shaVerifyResult;
        }
        if (call.method == 'installApk') {
          return installResponse;
        }
        return null;
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null);
        if (tmpCache.existsSync()) tmpCache.deleteSync(recursive: true);
      });

      const baseInfo = UpdateInfo(
        currentVersion: '0.1.1',
        latestVersion: '0.2.0',
        hasUpdate: true,
        releaseUrl:
            'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0',
        notes: 'test',
        status: 'ok',
        apkDownloadUrl: officialApk,
        apkSize: 8,
        apkSha256: sha,
      );

      // 1. 非法 URL 直接拒绝
      await expectLater(
        UpdateService.downloadApk(
          const UpdateInfo(
            currentVersion: '0.1.1',
            latestVersion: '0.2.0',
            hasUpdate: true,
            releaseUrl: UpdateService.releasesPageUrl,
            notes: '',
            status: 'ok',
            apkDownloadUrl: 'https://evil.example/a.apk',
          ),
          cacheDirOverride: tmpCache,
        ),
        throwsA(predicate((e) => e.toString().contains('无效') || e.toString().contains('未提供'))),
      );

      // 2. 正常流式下载 + 清理旧文件 + 进度回调 + SHA-256 校验通过
      File('${updatesDir.path}/old.apk').writeAsBytesSync([1, 2, 3]);
      File('${updatesDir.path}/stale.part').writeAsBytesSync([4, 5]);
      final progressEvents = <(int, int?)>[];
      var verifyingCalled = 0;
      final okPath = await UpdateService.downloadApk(
        baseInfo,
        cacheDirOverride: tmpCache,
        onProgress: (r, t) => progressEvents.add((r, t)),
        onVerifying: () => verifyingCalled++,
        client: MockClient.streaming((req, _) async {
          return http.StreamedResponse(
            Stream.fromIterable([
              [1, 2, 3, 4],
              [5, 6, 7, 8],
            ]),
            200,
            contentLength: 8,
            request: req,
          );
        }),
      );
      expect(File(okPath).existsSync(), isTrue);
      expect(File('${updatesDir.path}/old.apk').existsSync(), isFalse);
      expect(File('${updatesDir.path}/stale.part').existsSync(), isFalse);
      expect(progressEvents.first, (0, 8));
      expect(progressEvents.last, (8, 8));
      expect(verifyingCalled, 1);

      // 3. 已存在且通过 SHA-256 校验的同版 APK 直接复用（不发起 HTTP 请求）
      var httpCalls = 0;
      final reusedPath = await UpdateService.downloadApk(
        baseInfo,
        cacheDirOverride: tmpCache,
        client: MockClient.streaming((req, _) async {
          httpCalls++;
          return http.StreamedResponse(const Stream.empty(), 200);
        }),
      );
      expect(reusedPath, okPath);
      expect(httpCalls, 0);
      File(okPath).deleteSync();

      // 4. HTTP 非 200 报错且不残留 .part
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming(
            (req, _) async => http.StreamedResponse(const Stream.empty(), 404, request: req),
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('HTTP 404'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 5. 下载不完整报错并清理 .part
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming(
            (req, _) async => http.StreamedResponse(
              Stream.fromIterable([[1, 2, 3]]),
              200,
              contentLength: 8,
              request: req,
            ),
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('不完整'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 6. 空包报错并清理
      await expectLater(
        UpdateService.downloadApk(
          const UpdateInfo(
            currentVersion: '0.1.1',
            latestVersion: '0.2.0',
            hasUpdate: true,
            releaseUrl: UpdateService.releasesPageUrl,
            notes: '',
            status: 'ok',
            apkDownloadUrl: officialApk,
          ),
          cacheDirOverride: tmpCache,
          client: MockClient.streaming(
            (req, _) async => http.StreamedResponse(const Stream.empty(), 200, request: req),
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('为空'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 7. 流读取超时/断网时必须关闭 sink 并删除 .part
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming((req, _) async {
            return http.StreamedResponse(
              Stream<List<int>>.multi((ctrl) {
                ctrl.add([1, 2]);
                ctrl.addError(TimeoutException('stalled'));
                ctrl.close();
              }),
              200,
              contentLength: 8,
              request: req,
            );
          }),
        ),
        throwsA(predicate((e) => e.toString().contains('超时'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming((req, _) async {
            return http.StreamedResponse(
              Stream<List<int>>.multi((ctrl) {
                ctrl.add([1, 2]);
                ctrl.addError(const SocketException('reset'));
                ctrl.close();
              }),
              200,
              contentLength: 8,
              request: req,
            );
          }),
        ),
        throwsA(predicate((e) => e.toString().contains('网络中断'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 8. SHA-256 返回 false 与抛出 PlatformException 时，均必须删除已重命名的最终 APK
      shaVerifyResult = false;
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming(
            (req, _) async => http.StreamedResponse(
              Stream.fromIterable([[1, 2, 3, 4, 5, 6, 7, 8]]),
              200,
              contentLength: 8,
              request: req,
            ),
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('SHA-256'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      shaThrow = true;
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: MockClient.streaming(
            (req, _) async => http.StreamedResponse(
              Stream.fromIterable([[1, 2, 3, 4, 5, 6, 7, 8]]),
              200,
              contentLength: 8,
              request: req,
            ),
          ),
        ),
        throwsA(isA<PlatformException>()),
      );
      expect(updatesDir.listSync(), isEmpty);
      shaThrow = false;
      shaVerifyResult = true;

      // 9. 下载途中取消时抛出 UpdateDownloadCancelledException 且清理 .part
      var cancelled = false;
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          isCancelled: () => cancelled,
          client: MockClient.streaming((req, _) async {
            return http.StreamedResponse(
              Stream<List<int>>.multi((ctrl) {
                ctrl.add([1, 2]);
                cancelled = true;
                ctrl.add([3, 4]);
                ctrl.close();
              }),
              200,
              contentLength: 8,
              request: req,
            );
          }),
        ),
        throwsA(isA<UpdateDownloadCancelledException>()),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 9.5 重定向降级到明文 HTTP 时必须拒绝
      await expectLater(
        UpdateService.downloadApk(
          baseInfo,
          cacheDirOverride: tmpCache,
          client: _UrlReturningClient(
            finalUrl: Uri.parse('http://insecure.example/fake.apk'),
            bytes: [1, 2, 3, 4, 5, 6, 7, 8],
          ),
        ),
        throwsA(predicate((e) => e.toString().contains('HTTPS'))),
      );
      expect(updatesDir.listSync(), isEmpty);

      // 10. installApkFile 返回状态解析
      installResponse = 'launched';
      expect(
        await UpdateService.installApkFile('/tmp/a.apk'),
        ApkInstallStatus.launched,
      );
      installResponse = 'needs_permission';
      expect(
        await UpdateService.installApkFile('/tmp/a.apk'),
        ApkInstallStatus.needsPermission,
      );
      installResponse = 'unexpected';
      await expectLater(
        UpdateService.installApkFile('/tmp/a.apk'),
        throwsException,
      );
      expect(shaCalls, greaterThan(0));
    });

    testWidgets('In-app update dialog handles download -> permission -> resume install without re-download, retry, and cancel', (
      tester,
    ) async {
      const info = UpdateInfo(
        currentVersion: '0.1.1',
        latestVersion: '0.2.0',
        hasUpdate: true,
        releaseUrl:
            'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0',
        notes: '支持应用内更新',
        status: 'ok',
        apkDownloadUrl:
            'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/KedaDo-Mobile-v0.2.0-android.apk',
        apkSize: 10 * 1024 * 1024,
      );

      var downloadCount = 0;
      var installCount = 0;
      Completer<String>? firstDownload;

      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(extensions: const [AppThemeTokens.minimalLight]),
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () {
                  showInAppUpdateDialog(
                    context,
                    info,
                    downloader: (
                      i, {
                      onProgress,
                      onVerifying,
                      isCancelled,
                      client,
                    }) async {
                      downloadCount++;
                      if (downloadCount == 1) {
                        onProgress?.call(5 * 1024 * 1024, 10 * 1024 * 1024);
                        firstDownload = Completer<String>();
                        return firstDownload!.future;
                      }
                      onProgress?.call(10 * 1024 * 1024, 10 * 1024 * 1024);
                      onVerifying?.call();
                      return '/cache/updates/kedado-v0.2.0.apk';
                    },
                    installer: (path) async {
                      installCount++;
                      if (installCount == 1) {
                        return ApkInstallStatus.needsPermission;
                      }
                      return ApkInstallStatus.launched;
                    },
                  );
                },
                child: const Text('打开更新'),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('打开更新'));
      await tester.pump();
      expect(find.textContaining('50%'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsOneWidget);

      // 第一次下载失败 -> 展示错误与「重试下载」
      firstDownload!.completeError(Exception('网络抖动'));
      await tester.pumpAndSettle();
      expect(find.text('网络抖动'), findsOneWidget);
      expect(find.text('重试下载'), findsOneWidget);

      // 点击重试下载 -> 下载成功 -> 返回 needsPermission 引导
      await tester.tap(find.text('重试下载'));
      await tester.pumpAndSettle();
      expect(downloadCount, 2);
      expect(installCount, 1);
      expect(find.textContaining('允许来自此来源的应用'), findsOneWidget);
      expect(find.text('继续安装'), findsOneWidget);

      // 点击「继续安装」-> 复用已下好 APK（不重下）并进入 launched 状态
      await tester.tap(find.text('继续安装'));
      await tester.pumpAndSettle();
      expect(downloadCount, 2);
      expect(installCount, 2);
      expect(find.textContaining('已打开系统安装界面'), findsOneWidget);

      await tester.tap(find.text('完成'));
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);

      // 验证下载中点击「取消下载」会标记取消状态并立即关闭弹窗
      var cancelChecked = false;
      bool Function()? capturedCancel;
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(extensions: const [AppThemeTokens.minimalLight]),
          home: Builder(
            builder: (context) => Scaffold(
              body: ElevatedButton(
                onPressed: () {
                  showInAppUpdateDialog(
                    context,
                    info,
                    downloader: (
                      i, {
                      onProgress,
                      onVerifying,
                      isCancelled,
                      client,
                    }) {
                      capturedCancel = isCancelled;
                      return Completer<String>().future;
                    },
                  );
                },
                child: const Text('测试取消'),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('测试取消'));
      await tester.pump();
      expect(capturedCancel?.call(), isFalse);
      await tester.tap(find.text('取消下载'));
      await tester.pumpAndSettle();
      cancelChecked = capturedCancel?.call() == true;
      expect(cancelChecked, isTrue);
      expect(find.byType(AlertDialog), findsNothing);
    });

    testWidgets('Startup dialog and SettingsPage promote 立即下载并更新 when canInAppUpdate is true', (
      tester,
    ) async {
      SharedPreferences.setMockInitialValues({});
      final tmpDir = Directory.systemTemp.createTempSync('kedado_inapp_ui_');
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: '${tmpDir.path}/test.db');
        store = AppStore(
          db: db,
          dynamicSeedLoader: () async => null,
          updateChecker: ({String? currentVersionOverride}) async {
            return const UpdateInfo(
              currentVersion: '0.1.1',
              latestVersion: '0.2.0',
              hasUpdate: true,
              releaseUrl:
                  'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0',
              notes: '支持应用内一键更新',
              status: 'ok',
              apkDownloadUrl:
                  'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.2.0/KedaDo-Mobile-v0.2.0-android.apk',
              apkSize: 50000000,
            );
          },
        );
        await store.loadLocalOnly();
      });

      try {
        await tester.pumpWidget(KedaDoApp(store: store));
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          await store.checkUpdateOnStartup();
        });
        await tester.pumpAndSettle();

        expect(find.text('立即下载并更新'), findsOneWidget);
        expect(find.text('前往 GitHub 下载'), findsOneWidget);

        await tester.tap(find.text('稍后再说'));
        await tester.pumpAndSettle();

        await tester.tap(find.text('设置'));
        await tester.pumpAndSettle();
        expect(find.text('立即下载并更新'), findsOneWidget);
        expect(find.text('前往 GitHub 下载'), findsOneWidget);
        expect(find.bySemanticsLabel('刻答清单图标'), findsOneWidget);
        final iconImages = tester
            .widgetList<Image>(find.byType(Image))
            .where(
              (img) =>
                  img.image is AssetImage &&
                  (img.image as AssetImage).assetName ==
                      'assets/images/app_icon.png',
            );
        expect(iconImages, hasLength(1));
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
          if (tmpDir.existsSync()) tmpDir.deleteSync(recursive: true);
        });
      }
    });

    test('Android manifest, FileProvider paths, and MainActivity security invariants match contract', () {
      final manifest =
          File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      final pathsXml =
          File('android/app/src/main/res/xml/file_paths.xml').readAsStringSync();
      final mainKt = File(
        'android/app/src/main/kotlin/com/kedado/kedado_mobile/MainActivity.kt',
      ).readAsStringSync();

      expect(manifest, contains('android.permission.REQUEST_INSTALL_PACKAGES'));
      expect(manifest, contains('androidx.core.content.FileProvider'));
      expect(manifest, contains(r'${applicationId}.fileprovider'));
      expect(pathsXml, contains('<cache-path'));
      expect(pathsXml, contains('path="updates/"'));

      expect(mainKt, contains('Executors.newSingleThreadExecutor'));
      expect(mainKt, contains('runOnUiThread'));
      expect(mainKt, contains('catch (_: IOException)'));
      expect(mainKt, contains('segments.none { it == "." || it == ".." }'));
      expect(mainKt, contains('SHA256_REGEX'));
      expect(mainKt, contains('FALLBACK_VERSION = "0.1.2"'));

      // 验证新版主图标资源在 Adaptive Icon、5 档 mipmap 与 Flutter 资产中均已配置齐全且宽高合法
      void expectPngSize(String relPath, int expectedPx) {
        final bytes = File(relPath).readAsBytesSync();
        expect(bytes.length, greaterThan(24), reason: relPath);
        expect(
          bytes.sublist(0, 8),
          equals(const [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
          reason: '$relPath PNG header',
        );
        final bd = ByteData.sublistView(Uint8List.fromList(bytes));
        expect(bd.getUint32(16), expectedPx, reason: '$relPath width');
        expect(bd.getUint32(20), expectedPx, reason: '$relPath height');
      }

      final adaptiveXml = File(
        'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml',
      ).readAsStringSync();
      final bgXml = File(
        'android/app/src/main/res/drawable/ic_launcher_background.xml',
      ).readAsStringSync();
      final pubspecYaml = File('pubspec.yaml').readAsStringSync();
      expect(adaptiveXml, contains('@mipmap/ic_launcher_foreground'));
      expect(bgXml, contains('#F8F4E8'));
      expect(pubspecYaml, contains('assets/images/app_icon.png'));
      expect(
        File('android/app/src/main/res/drawable/ic_launcher_foreground.xml')
            .existsSync(),
        isFalse,
      );
      const legacyPx = {
        'mdpi': 48,
        'hdpi': 72,
        'xhdpi': 96,
        'xxhdpi': 144,
        'xxxhdpi': 192,
      };
      const adaptivePx = {
        'mdpi': 108,
        'hdpi': 162,
        'xhdpi': 216,
        'xxhdpi': 324,
        'xxxhdpi': 432,
      };
      for (final d in legacyPx.keys) {
        expectPngSize(
          'android/app/src/main/res/mipmap-$d/ic_launcher.png',
          legacyPx[d]!,
        );
        expectPngSize(
          'android/app/src/main/res/mipmap-$d/ic_launcher_foreground.png',
          adaptivePx[d]!,
        );
      }
      expectPngSize('assets/images/app_icon.png', 256);
    });

    test('Time sorting (date/hour/minute), Today Widget aggregation, and Android manifest/popup/widget wiring', () async {
      SharedPreferences.setMockInitialValues({});
      final db = await LocalDb.open(customPath: ':memory:');
      final store = AppStore(db: db);
      try {
        await store.loadLocalOnly();
        final t = store.today;
        final yesterday = KedaDateUtils.addDays(t, -1);
        final tomorrow = KedaDateUtils.addDays(t, 1);

        // 每日清单乱序写入（含逾期、今日不同时刻、无提醒时间）
        await db.upsertDailyTask(DailyTask(
          id: 'd-notime',
          title: '今日无提醒',
          dueDate: t,
          reminderTime: null,
          createdAt: 1,
          updatedAt: 1,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'd-late',
          title: '今日晚间',
          dueDate: t,
          reminderTime: '21:15',
          createdAt: 2,
          updatedAt: 2,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'd-early',
          title: '今日早晨',
          dueDate: t,
          reminderTime: '07:30',
          createdAt: 3,
          updatedAt: 3,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'd-over-late',
          title: '逾期晚',
          dueDate: yesterday,
          reminderTime: '19:00',
          createdAt: 4,
          updatedAt: 4,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'd-over-early',
          title: '逾期早',
          dueDate: yesterday,
          reminderTime: '08:00',
          createdAt: 5,
          updatedAt: 5,
        ));

        // 待办乱序写入（含逾期、今日不同时刻、全天、明天、无日期、已完成）
        await db.upsertTodo(const TodoItem(
          id: 't-inbox',
          title: '无日期',
          createdAt: 1,
          updatedAt: 1,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-done',
          title: '今日已完成',
          dueDate: t,
          dueTime: '06:00',
          isAllDay: false,
          status: TodoStatus.completed,
          createdAt: 2,
          updatedAt: 2,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-allday',
          title: '今日全天',
          dueDate: t,
          dueTime: null,
          createdAt: 3,
          updatedAt: 3,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-pm',
          title: '今日下午',
          dueDate: t,
          dueTime: '15:00',
          isAllDay: false,
          createdAt: 4,
          updatedAt: 4,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-am',
          title: '今日上午',
          dueDate: t,
          dueTime: '09:30',
          isAllDay: false,
          createdAt: 5,
          updatedAt: 5,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-tmr',
          title: '明天待办',
          dueDate: tomorrow,
          dueTime: '10:00',
          isAllDay: false,
          createdAt: 6,
          updatedAt: 6,
        ));
        await db.upsertTodo(TodoItem(
          id: 't-over',
          title: '昨日待办',
          dueDate: yesterday,
          dueTime: '18:00',
          isAllDay: false,
          createdAt: 7,
          updatedAt: 7,
        ));

        await store.reloadFromExternalChange();

        expect(
          store.overdueDaily.map((e) => e.task.title).toList(),
          ['逾期早', '逾期晚'],
        );
        expect(
          store.dueTodayDaily.map((e) => e.task.title).toList(),
          ['今日早晨', '今日晚间', '今日无提醒'],
        );
        expect(
          store.pendingTodos.map((e) => e.title).toList(),
          ['昨日待办', '今日上午', '今日下午', '今日全天', '明天待办', '无日期'],
        );
        expect(
          store.allTodos.last.title,
          '今日已完成',
        );

        // 今日待办小组件汇总与时间排序（每日逾期+今日 + 待办今日到期，未完成在前、已完成在后）
        final widgetItems = WidgetBridgeService.buildTodayWidgetItems(
          today: t,
          dailyTasks: await db.listDailyTasks(),
          completedTodayTaskIds: await db.listCompletedTodayTaskIds(t),
          todos: await db.listTodos(),
        );
        expect(
          widgetItems.map((e) => e.title).toList(),
          [
            '逾期早',
            '逾期晚',
            '今日早晨',
            '今日上午',
            '今日下午',
            '今日晚间',
            '今日无提醒',
            '今日全天',
            '今日已完成',
          ],
        );

        // 提醒引擎应携带 sourceId / itemTitle / baseTime 供通知弹窗完成和延迟提醒使用
        final remEvents = ReminderEngine.expandUpcoming(
          dailyTasks: [
            DailyTask(
              id: 'd-rem',
              title: '喝水',
              dueDate: tomorrow,
              reminderTime: '08:45',
              reminders: const [
                ReminderRule(triggerType: ReminderTriggerType.onTime),
              ],
              createdAt: 1,
              updatedAt: 1,
            ),
          ],
          todos: [
            TodoItem(
              id: 't-rem',
              title: '寄快递',
              dueDate: tomorrow,
              dueTime: '14:20',
              isAllDay: false,
              reminders: const [
                ReminderRule(triggerType: ReminderTriggerType.onTime),
              ],
              createdAt: 1,
              updatedAt: 1,
            ),
          ],
          specialDays: const [],
          now: DateTime.now(),
          horizonDays: 3,
        );
        final dailyEvt =
            remEvents.firstWhere((e) => e.sourceType == 'daily_task');
        expect(dailyEvt.sourceId, 'd-rem');
        expect(dailyEvt.itemTitle, '喝水');
        expect(dailyEvt.baseTime, '08:45');
        final todoEvt = remEvents.firstWhere((e) => e.sourceType == 'todo');
        expect(todoEvt.sourceId, 't-rem');
        expect(todoEvt.itemTitle, '寄快递');
        expect(todoEvt.baseTime, '14:20');

        // 校验 Android 清单已注册今日待办小组件、原生提醒接收器与透明弹窗 Activity
        final manifest =
            File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
        expect(manifest, contains('KedaDoTodayWidgetProvider'));
        expect(manifest, contains('KedaDoTodayWidgetService'));
        expect(manifest, contains('ReminderActionActivity'));
        expect(manifest, contains('ReminderAlarmReceiver'));
        expect(manifest, contains('KedaDoReminderDialogTheme'));

        // 验证 LocalDb SQL ORDER BY 直接按时间排序（无时分排同日末尾）
        expect(
          (await db.listDailyTasks()).map((e) => e.title).toList(),
          ['逾期早', '逾期晚', '今日早晨', '今日晚间', '今日无提醒'],
        );

        // 验证全天待办配置 beforeDays + timeOfDay 时，baseTime 优先采用 rule.timeOfDay
        final customTimeTodoEvts = ReminderEngine.expandUpcoming(
          dailyTasks: const [],
          todos: [
            TodoItem(
              id: 't-allday-rule',
              title: '全天自定义提醒',
              dueDate: KedaDateUtils.addDays(t, 2),
              dueTime: null,
              isAllDay: true,
              reminders: const [
                ReminderRule(
                  triggerType: ReminderTriggerType.beforeDays,
                  offsetValue: 1,
                  timeOfDay: '20:15',
                ),
              ],
              createdAt: 1,
              updatedAt: 1,
            ),
          ],
          specialDays: const [],
          now: DateTime.now(),
          horizonDays: 5,
        );
        expect(customTimeTodoEvts.first.baseTime, '20:15');
      } finally {
        store.dispose();
        await db.close();
      }
    });

    testWidgets('DailyPage and TodosPage render cards in chronological visual order', (tester) async {
      SharedPreferences.setMockInitialValues({});
      late LocalDb db;
      late AppStore store;
      await tester.runAsync(() async {
        db = await LocalDb.open(customPath: ':memory:');
        store = AppStore(db: db, dynamicSeedLoader: () async => null);
        await store.loadLocalOnly();
        final t = store.today;
        await db.upsertDailyTask(DailyTask(
          id: 'ui-d-notime',
          title: '每日无时间',
          dueDate: t,
          reminderTime: null,
          sortOrder: 0,
          createdAt: 1,
          updatedAt: 1,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'ui-d-late',
          title: '每日晚21点',
          dueDate: t,
          reminderTime: '21:00',
          sortOrder: 1,
          createdAt: 2,
          updatedAt: 2,
        ));
        await db.upsertDailyTask(DailyTask(
          id: 'ui-d-early',
          title: '每日早07点',
          dueDate: t,
          reminderTime: '07:00',
          sortOrder: 99,
          createdAt: 3,
          updatedAt: 3,
        ));
        await db.upsertTodo(TodoItem(
          id: 'ui-t-allday',
          title: '待办全天',
          dueDate: t,
          dueTime: null,
          createdAt: 1,
          updatedAt: 1,
        ));
        await db.upsertTodo(TodoItem(
          id: 'ui-t-late',
          title: '待办下午16点',
          dueDate: t,
          dueTime: '16:00',
          isAllDay: false,
          createdAt: 2,
          updatedAt: 2,
        ));
        await db.upsertTodo(TodoItem(
          id: 'ui-t-early',
          title: '待办上午09点',
          dueDate: t,
          dueTime: '09:00',
          isAllDay: false,
          createdAt: 3,
          updatedAt: 3,
        ));
        await store.reloadFromExternalChange();
      });

      try {
        await tester.pumpWidget(MaterialApp(
          theme: store.lightThemeData,
          home: DailyPage(store: store),
        ));
        await tester.pumpAndSettle();

        final yDailyEarly = tester.getTopLeft(find.text('每日早07点')).dy;
        final yDailyLate = tester.getTopLeft(find.text('每日晚21点')).dy;
        final yDailyNoTime = tester.getTopLeft(find.text('每日无时间')).dy;
        expect(yDailyEarly, lessThan(yDailyLate));
        expect(yDailyLate, lessThan(yDailyNoTime));

        await tester.pumpWidget(MaterialApp(
          theme: store.lightThemeData,
          home: TodosPage(store: store),
        ));
        await tester.pumpAndSettle();

        final yTodoEarly = tester.getTopLeft(find.text('待办上午09点')).dy;
        final yTodoLate = tester.getTopLeft(find.text('待办下午16点')).dy;
        final yTodoAllDay = tester.getTopLeft(find.text('待办全天')).dy;
        expect(yTodoEarly, lessThan(yTodoLate));
        expect(yTodoLate, lessThan(yTodoAllDay));
      } finally {
        await tester.runAsync(() async {
          store.dispose();
          await db.close();
        });
      }
    });
  });
}

class _StreamedResponseWithUrl extends http.StreamedResponse
    implements http.BaseResponseWithUrl {
  _StreamedResponseWithUrl(
    super.stream,
    super.statusCode, {
    required this.url,
    super.contentLength,
    super.request,
  });

  @override
  final Uri url;
}

class _UrlReturningClient extends http.BaseClient {
  _UrlReturningClient({required this.finalUrl, required this.bytes});
  final Uri finalUrl;
  final List<int> bytes;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    return _StreamedResponseWithUrl(
      Stream.fromIterable([bytes]),
      200,
      url: finalUrl,
      contentLength: bytes.length,
      request: request,
    );
  }
}
