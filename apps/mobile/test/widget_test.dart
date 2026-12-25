import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:kedado_mobile/core/engines/calendar_engine.dart';
import 'package:kedado_mobile/core/engines/daily_engine.dart';
import 'package:kedado_mobile/core/engines/reminder_engine.dart';
import 'package:kedado_mobile/core/engines/special_day_engine.dart';
import 'package:kedado_mobile/core/models/models.dart';
import 'package:kedado_mobile/core/utils/date_utils.dart';
import 'package:kedado_mobile/data/app_store.dart';
import 'package:kedado_mobile/data/local_db.dart';
import 'package:kedado_mobile/data/sync_service.dart';
import 'package:kedado_mobile/features/daily/daily_page.dart';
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
}
