import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'package:path/path.dart' as p;
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import '../core/models/models.dart';
import '../core/utils/date_utils.dart';

class DirtySyncBatch {
  const DirtySyncBatch({
    required this.payload,
    required this.sentRevs,
    required this.totalCount,
  });

  final Map<String, dynamic> payload;
  /// table -> { id -> local_rev }
  final Map<String, Map<String, int>> sentRevs;
  final int totalCount;
}

class LocalDb {
  LocalDb._(this._db);

  final Database _db;
  static const int _schemaVersion = 4;

  /// 由 SyncService 注入配置代数读取器，确保事务提交瞬间若已切换服务器则立即放弃写入（避免循环依赖）
  static int Function() configEpochReader = () => 0;

  int? _lastCollectedConfigEpoch;
  Map<String, Map<String, int>>? _preSyncDirtyRevs;

  static Future<LocalDb> open({String? customPath}) async {
    if (Platform.isWindows || Platform.isLinux || Platform.isMacOS) {
      sqfliteFfiInit();
      databaseFactory = databaseFactoryFfi;
    }

    final dbPath = customPath ??
        p.join(await getDatabasesPath(), 'kedado_local.db');

    final db = await openDatabase(
      dbPath,
      version: _schemaVersion,
      onCreate: (db, version) async {
        await _createSchema(db);
      },
      onUpgrade: (db, oldVersion, newVersion) async {
        if (oldVersion < 2) {
          await _upgradeToV2(db);
        }
        if (oldVersion < 3) {
          await _sanitizeLegacyData(db);
        }
        if (oldVersion < 4) {
          await _upgradeToV4(db);
        }
      },
    );
    return LocalDb._(db);
  }

  static Future<void> _createSchema(Database db) async {
    await db.execute('''
      CREATE TABLE IF NOT EXISTS daily_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        due_date TEXT NOT NULL,
        repeat_type TEXT NOT NULL DEFAULT 'daily',
        repeat_weekdays_json TEXT NOT NULL DEFAULT '[]',
        repeat_month_day INTEGER,
        reminder_time TEXT,
        reminders_json TEXT NOT NULL DEFAULT '[]',
        is_archived INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        is_dirty INTEGER NOT NULL DEFAULT 0,
        local_rev INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_daily_tasks_dirty ON daily_tasks(is_dirty)',
    );

    await db.execute('''
      CREATE TABLE IF NOT EXISTS daily_task_logs (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        target_date TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        is_dirty INTEGER NOT NULL DEFAULT 0,
        local_rev INTEGER NOT NULL DEFAULT 0,
        UNIQUE(task_id, target_date)
      )
    ''');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_daily_task_logs_dirty ON daily_task_logs(is_dirty)',
    );

    await db.execute('''
      CREATE TABLE IF NOT EXISTS todos (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        due_date TEXT,
        due_time TEXT,
        is_all_day INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'pending',
        completed_at INTEGER,
        priority TEXT NOT NULL DEFAULT 'none',
        tags_json TEXT NOT NULL DEFAULT '[]',
        reminders_json TEXT NOT NULL DEFAULT '[]',
        show_on_widget INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        is_dirty INTEGER NOT NULL DEFAULT 0,
        local_rev INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_todos_dirty ON todos(is_dirty)',
    );

    await db.execute('''
      CREATE TABLE IF NOT EXISTS special_days (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        calendar_type TEXT NOT NULL,
        origin_year INTEGER,
        origin_month INTEGER NOT NULL,
        origin_day INTEGER NOT NULL,
        is_leap_month INTEGER NOT NULL DEFAULT 0,
        leap_month_policy TEXT NOT NULL DEFAULT 'leap_then_normal',
        enable_countdown INTEGER NOT NULL DEFAULT 1,
        enable_cumulative INTEGER NOT NULL DEFAULT 0,
        cumulative_include_start_day INTEGER NOT NULL DEFAULT 0,
        cumulative_interval_days INTEGER,
        cumulative_milestones_json TEXT NOT NULL DEFAULT '[]',
        countdown_reminders_json TEXT NOT NULL DEFAULT '[]',
        cumulative_reminders_json TEXT NOT NULL DEFAULT '[]',
        default_reminder_time TEXT NOT NULL DEFAULT '09:00',
        show_on_widget INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        is_dirty INTEGER NOT NULL DEFAULT 0,
        local_rev INTEGER NOT NULL DEFAULT 0
      )
    ''');
    await db.execute(
      'CREATE INDEX IF NOT EXISTS idx_special_days_dirty ON special_days(is_dirty)',
    );

    await db.execute('''
      CREATE TABLE IF NOT EXISTS holiday_overrides (
        year INTEGER PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    ''');

    await db.execute('''
      CREATE TABLE IF NOT EXISTS notification_ids (
        stable_key TEXT PRIMARY KEY,
        notif_id INTEGER NOT NULL UNIQUE
      )
    ''');
  }

  static String _sanitizeLegacyDate(String raw, String fallback) {
    if (KedaDateUtils.isValidDateStr(raw)) return raw;
    final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(raw);
    if (match != null) {
      final y = int.parse(match.group(1)!);
      if (y < 1) return fallback;
      final m = int.parse(match.group(2)!).clamp(1, 12);
      final lastDay = DateTime.utc(y, m + 1, 0).day;
      final d = int.parse(match.group(3)!).clamp(1, lastDay);
      return KedaDateUtils.formatDate(y, m, d);
    }
    return fallback;
  }

  static Future<void> _upgradeToV2(Database db) async {
    const tables = ['daily_tasks', 'daily_task_logs', 'todos', 'special_days'];
    for (final t in tables) {
      final info = await db.rawQuery('PRAGMA table_info($t)');
      final names = info.map((r) => r['name'] as String).toSet();
      if (!names.contains('is_dirty')) {
        await db.execute(
          'ALTER TABLE $t ADD COLUMN is_dirty INTEGER NOT NULL DEFAULT 1',
        );
      }
      if (!names.contains('local_rev')) {
        await db.execute(
          'ALTER TABLE $t ADD COLUMN local_rev INTEGER NOT NULL DEFAULT 1',
        );
      }
      await db.execute('CREATE INDEX IF NOT EXISTS idx_${t}_dirty ON $t(is_dirty)');
    }
    await db.execute('''
      CREATE TABLE IF NOT EXISTS notification_ids (
        stable_key TEXT PRIMARY KEY,
        notif_id INTEGER NOT NULL UNIQUE
      )
    ''');
  }

  static Future<void> _upgradeToV4(Database db) async {
    final info = await db.rawQuery('PRAGMA table_info(daily_tasks)');
    final names = info.map((r) => r['name'] as String).toSet();
    if (!names.contains('repeat_type')) {
      await db.execute(
        "ALTER TABLE daily_tasks ADD COLUMN repeat_type TEXT NOT NULL DEFAULT 'daily'",
      );
    }
    if (!names.contains('repeat_weekdays_json')) {
      await db.execute(
        "ALTER TABLE daily_tasks ADD COLUMN repeat_weekdays_json TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!names.contains('repeat_month_day')) {
      await db.execute(
        'ALTER TABLE daily_tasks ADD COLUMN repeat_month_day INTEGER',
      );
    }
  }

  /// v3 升级清洗：覆盖从 v1 或旧版 v2 升上来的全部历史脏日期（daily_tasks / todos / daily_task_logs / special_days）与旧 UUID 日志 ID
  static Future<void> _sanitizeLegacyData(Database db) async {
    final fallbackToday = KedaDateUtils.logicalToday();

    final dailyRows = await db.query('daily_tasks', columns: ['id', 'due_date']);
    for (final r in dailyRows) {
      final raw = r['due_date'] as String;
      final fixed = _sanitizeLegacyDate(raw, fallbackToday);
      if (fixed != raw) {
        await db.update(
          'daily_tasks',
          {'due_date': fixed},
          where: 'id = ?',
          whereArgs: [r['id']],
        );
      }
    }

    final todoRows = await db.query(
      'todos',
      columns: ['id', 'due_date'],
      where: 'due_date IS NOT NULL',
    );
    for (final r in todoRows) {
      final raw = r['due_date'] as String;
      final fixed = _sanitizeLegacyDate(raw, fallbackToday);
      if (fixed != raw) {
        await db.update(
          'todos',
          {'due_date': fixed},
          where: 'id = ?',
          whereArgs: [r['id']],
        );
      }
    }

    // 日志规范化：先保留已合法记录，再优先保留目标日期原本合法的旧 UUID 记录；
    // 仅在明确确认存在同任务同日可保留记录时才删除重复脏行，绝不吞掉非唯一键异常。
    final logRows = await db.query(
      'daily_task_logs',
      columns: ['id', 'task_id', 'target_date', 'updated_at'],
      orderBy: 'updated_at DESC, id ASC',
    );
    final claimedTaskDates = <String>{};
    final validDateNeedsIdFix = <Map<String, Object?>>[];
    final invalidDateRows = <Map<String, Object?>>[];

    for (final r in logRows) {
      final oldId = r['id'] as String;
      final taskId = r['task_id'] as String;
      final rawDate = r['target_date'] as String;
      final dateOk = KedaDateUtils.isValidDateStr(rawDate);
      final canonicalId = deterministicLogId(taskId, rawDate);
      if (dateOk && oldId == canonicalId) {
        claimedTaskDates.add(canonicalId);
      } else if (dateOk) {
        validDateNeedsIdFix.add(r);
      } else {
        invalidDateRows.add(r);
      }
    }

    for (final r in [...validDateNeedsIdFix, ...invalidDateRows]) {
      final oldId = r['id'] as String;
      final taskId = r['task_id'] as String;
      final rawDate = r['target_date'] as String;
      final fixedDate = _sanitizeLegacyDate(rawDate, fallbackToday);
      final canonicalId = deterministicLogId(taskId, fixedDate);
      if (claimedTaskDates.contains(canonicalId)) {
        await db.delete(
          'daily_task_logs',
          where: 'id = ?',
          whereArgs: [oldId],
        );
      } else {
        claimedTaskDates.add(canonicalId);
        await db.update(
          'daily_task_logs',
          {'id': canonicalId, 'target_date': fixedDate},
          where: 'id = ?',
          whereArgs: [oldId],
        );
      }
    }

    final spRows = await db.query(
      'special_days',
      columns: [
        'id',
        'calendar_type',
        'origin_year',
        'origin_month',
        'origin_day',
        'is_leap_month',
      ],
    );
    for (final r in spRows) {
      final calType = r['calendar_type'] as String;
      final originYear = r['origin_year'] as int?;
      final rawMonth = r['origin_month'] as int;
      final fixedMonth = rawMonth.clamp(1, 12);
      final originDay = r['origin_day'] as int;
      final isLeap = (r['is_leap_month'] as int?) ?? 0;

      if (calType == 'solar') {
        final checkYear = originYear ?? 2024;
        final maxDay = DateTime.utc(checkYear, fixedMonth + 1, 0).day;
        final fixedDay = originDay.clamp(1, maxDay);
        if (fixedMonth != rawMonth || fixedDay != originDay || isLeap != 0) {
          await db.update(
            'special_days',
            {
              'origin_month': fixedMonth,
              'origin_day': fixedDay,
              'is_leap_month': 0,
            },
            where: 'id = ?',
            whereArgs: [r['id']],
          );
        }
      } else {
        final fixedDay = originDay.clamp(1, 30);
        if (fixedMonth != rawMonth || fixedDay != originDay) {
          await db.update(
            'special_days',
            {'origin_month': fixedMonth, 'origin_day': fixedDay},
            where: 'id = ?',
            whereArgs: [r['id']],
          );
        }
      }
    }
  }

  bool get isOpen => _db.isOpen;

  Future<void> close() => _db.close();

  static String deterministicLogId(String taskId, String targetDate) =>
      '$taskId:$targetDate';

  Future<int> _nextLocalRev(DatabaseExecutor ex, String table, String id) async {
    final rows = await ex.query(
      table,
      columns: ['local_rev'],
      where: 'id = ?',
      whereArgs: [id],
      limit: 1,
    );
    if (rows.isEmpty) return 1;
    return ((rows.first['local_rev'] as int?) ?? 0) + 1;
  }

  // ==================== Daily Tasks ====================

  Future<List<DailyTask>> listDailyTasks({bool includeDeleted = false}) async {
    final rows = await _db.query(
      'daily_tasks',
      where: includeDeleted ? null : 'deleted_at IS NULL AND is_archived = 0',
      orderBy:
          "due_date ASC, CASE WHEN reminder_time IS NULL OR reminder_time = '' THEN 1 ELSE 0 END ASC, reminder_time ASC, sort_order ASC, created_at ASC",
    );
    return rows.map(DailyTask.fromDbRow).toList();
  }

  Future<Set<String>> listCompletedTodayTaskIds(String today) async {
    final rows = await _db.query(
      'daily_task_logs',
      columns: ['task_id'],
      where: 'target_date = ? AND deleted_at IS NULL',
      whereArgs: [today],
    );
    return rows.map((r) => r['task_id'] as String).toSet();
  }

  Future<void> upsertDailyTask(DailyTask task) async {
    await _db.transaction((txn) async {
      final rev = await _nextLocalRev(txn, 'daily_tasks', task.id);
      await txn.insert(
        'daily_tasks',
        {...task.toDbRow(), 'is_dirty': 1, 'local_rev': rev},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    });
  }

  /// 原子事务：在同一 SQLite 事务内读取父任务与目标日期已有日志（含墓碑）版本、
  /// 计算严格递增版本号，再同步推进每日任务到期游标并写入确定性 ID 的打卡日志，
  /// 彻底消除与并发 `commitSyncResult` 交错时的版本倒退窗口。
  Future<void> completeDailyTaskTxn(DailyTask updatedTask, DailyTaskLog log) async {
    final canonicalId = deterministicLogId(log.taskId, log.targetDate);
    await _db.transaction((txn) async {
      final existingTask = await txn.query(
        'daily_tasks',
        columns: ['updated_at', 'local_rev'],
        where: 'id = ?',
        whereArgs: [updatedTask.id],
        limit: 1,
      );
      final existingLog = await txn.query(
        'daily_task_logs',
        columns: ['id', 'updated_at', 'local_rev'],
        where: 'task_id = ? AND target_date = ?',
        whereArgs: [log.taskId, log.targetDate],
        limit: 1,
      );

      var effectiveVersion = math.max(updatedTask.updatedAt, log.updatedAt);
      if (existingTask.isNotEmpty) {
        final curTaskTs = (existingTask.first['updated_at'] as int?) ?? 0;
        if (effectiveVersion <= curTaskTs) {
          effectiveVersion = curTaskTs + 1;
        }
      }
      if (existingLog.isNotEmpty) {
        final curLogTs = (existingLog.first['updated_at'] as int?) ?? 0;
        if (effectiveVersion <= curLogTs) {
          effectiveVersion = curLogTs + 1;
        }
      }

      final taskRev = existingTask.isEmpty
          ? 1
          : ((existingTask.first['local_rev'] as int?) ?? 0) + 1;
      await txn.insert(
        'daily_tasks',
        {
          ...updatedTask.copyWith(updatedAt: effectiveVersion).toDbRow(),
          'is_dirty': 1,
          'local_rev': taskRev,
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );

      if (existingLog.isEmpty) {
        await txn.insert(
          'daily_task_logs',
          {
            ...log.toDbRow(),
            'id': canonicalId,
            'updated_at': effectiveVersion,
            'is_dirty': 1,
            'local_rev': 1,
          },
          conflictAlgorithm: ConflictAlgorithm.replace,
        );
      } else {
        final nextRev = ((existingLog.first['local_rev'] as int?) ?? 0) + 1;
        await txn.update(
          'daily_task_logs',
          {
            'completed_at': log.completedAt,
            'updated_at': effectiveVersion,
            'deleted_at': null,
            'is_dirty': 1,
            'local_rev': nextRev,
          },
          where: 'id = ?',
          whereArgs: [existingLog.first['id']],
        );
      }
    });
  }

  /// 原子事务：在同一 SQLite 事务内读取父任务与目标日志版本并严格递增版本号，回退游标并软删除打卡日志
  Future<void> uncompleteDailyTaskTxn(
    DailyTask restoredTask,
    String revertedTargetDate,
    int nowMs,
  ) async {
    await _db.transaction((txn) async {
      final existingTask = await txn.query(
        'daily_tasks',
        columns: ['updated_at', 'local_rev'],
        where: 'id = ?',
        whereArgs: [restoredTask.id],
        limit: 1,
      );
      final existingLog = await txn.query(
        'daily_task_logs',
        columns: ['id', 'updated_at', 'local_rev'],
        where: 'task_id = ? AND target_date = ? AND deleted_at IS NULL',
        whereArgs: [restoredTask.id, revertedTargetDate],
        limit: 1,
      );

      var effectiveVersion = math.max(restoredTask.updatedAt, nowMs);
      if (existingTask.isNotEmpty) {
        final curTaskTs = (existingTask.first['updated_at'] as int?) ?? 0;
        if (effectiveVersion <= curTaskTs) {
          effectiveVersion = curTaskTs + 1;
        }
      }
      if (existingLog.isNotEmpty) {
        final curLogTs = (existingLog.first['updated_at'] as int?) ?? 0;
        if (effectiveVersion <= curLogTs) {
          effectiveVersion = curLogTs + 1;
        }
      }

      final taskRev = existingTask.isEmpty
          ? 1
          : ((existingTask.first['local_rev'] as int?) ?? 0) + 1;
      await txn.insert(
        'daily_tasks',
        {
          ...restoredTask.copyWith(updatedAt: effectiveVersion).toDbRow(),
          'is_dirty': 1,
          'local_rev': taskRev,
        },
        conflictAlgorithm: ConflictAlgorithm.replace,
      );

      if (existingLog.isNotEmpty) {
        final nextRev = ((existingLog.first['local_rev'] as int?) ?? 0) + 1;
        await txn.update(
          'daily_task_logs',
          {
            'deleted_at': effectiveVersion,
            'updated_at': effectiveVersion,
            'is_dirty': 1,
            'local_rev': nextRev,
          },
          where: 'id = ?',
          whereArgs: [existingLog.first['id']],
        );
      }
    });
  }

  Future<DailyTaskLog?> getLatestDailyTaskLog(String taskId) async {
    final rows = await _db.query(
      'daily_task_logs',
      where: 'task_id = ? AND deleted_at IS NULL',
      whereArgs: [taskId],
      orderBy: 'completed_at DESC, updated_at DESC, target_date DESC',
      limit: 1,
    );
    return rows.isEmpty ? null : DailyTaskLog.fromDbRow(rows.first);
  }

  /// 查询指定任务与目标日期已有日志的最新版本（含软删除墓碑），防止重新打卡版本倒退
  Future<int?> getDailyTaskLogUpdatedAt(String taskId, String targetDate) async {
    final rows = await _db.query(
      'daily_task_logs',
      columns: ['updated_at'],
      where: 'task_id = ? AND target_date = ?',
      whereArgs: [taskId, targetDate],
      limit: 1,
    );
    return rows.isEmpty ? null : rows.first['updated_at'] as int?;
  }

  // ==================== Todos ====================

  Future<List<TodoItem>> listTodos({bool includeDeleted = false}) async {
    final rows = await _db.query(
      'todos',
      where: includeDeleted ? null : 'deleted_at IS NULL',
      orderBy:
          "CASE WHEN due_date IS NULL OR due_date = '' THEN 1 ELSE 0 END ASC, due_date ASC, CASE WHEN due_time IS NULL OR due_time = '' THEN 1 ELSE 0 END ASC, due_time ASC, created_at ASC",
    );
    return rows.map(TodoItem.fromDbRow).toList();
  }

  Future<void> upsertTodo(TodoItem todo) async {
    await _db.transaction((txn) async {
      final rev = await _nextLocalRev(txn, 'todos', todo.id);
      await txn.insert(
        'todos',
        {...todo.toDbRow(), 'is_dirty': 1, 'local_rev': rev},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    });
  }

  // ==================== Special Days ====================

  Future<List<SpecialDay>> listSpecialDays({bool includeDeleted = false}) async {
    final rows = await _db.query(
      'special_days',
      where: includeDeleted ? null : 'deleted_at IS NULL',
      orderBy: 'created_at ASC',
    );
    return rows.map(SpecialDay.fromDbRow).toList();
  }

  Future<void> upsertSpecialDay(SpecialDay item) async {
    await _db.transaction((txn) async {
      final rev = await _nextLocalRev(txn, 'special_days', item.id);
      await txn.insert(
        'special_days',
        {...item.toDbRow(), 'is_dirty': 1, 'local_rev': rev},
        conflictAlgorithm: ConflictAlgorithm.replace,
      );
    });
  }

  // ==================== Holiday Overrides ====================

  Future<Map<int, HolidayYearSchedule>> getHolidayOverrides() async {
    final rows = await _db.query('holiday_overrides');
    final map = <int, HolidayYearSchedule>{};
    for (final row in rows) {
      try {
        final json =
            jsonDecode(row['payload_json'] as String) as Map<String, dynamic>;
        final schedule = HolidayYearSchedule.fromJson(json);
        map[schedule.year] = schedule;
      } catch (_) {}
    }
    return map;
  }

  Future<void> saveHolidayOverride(int year, String payloadJson) async {
    await _db.insert(
      'holiday_overrides',
      {
        'year': year,
        'payload_json': payloadJson,
        'updated_at': DateTime.now().millisecondsSinceEpoch,
      },
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  // ==================== Persistent Unique Notification IDs ====================

  /// 为每条提醒稳定分配持久化、永不碰撞的唯一整型 ID（从 1000 起自增，无人工上限，始终避开已占 ID 与测试通知 999001）
  Future<Map<String, int>> getOrAssignNotificationIds(List<String> keys) async {
    if (keys.isEmpty) return {};
    return _db.transaction((txn) async {
      final result = <String, int>{};
      final existingRows = await txn.query('notification_ids');
      var maxId = 999;
      final existingMap = <String, int>{};
      final usedIds = <int>{999001};
      for (final row in existingRows) {
        final k = row['stable_key'] as String;
        final id = row['notif_id'] as int;
        existingMap[k] = id;
        usedIds.add(id);
        if (id > maxId && id < 2147483000) maxId = id;
      }

      for (final key in keys) {
        final existing = existingMap[key];
        if (existing != null) {
          result[key] = existing;
        } else {
          do {
            maxId++;
          } while (usedIds.contains(maxId));
          await txn.insert(
            'notification_ids',
            {'stable_key': key, 'notif_id': maxId},
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
          existingMap[key] = maxId;
          usedIds.add(maxId);
          result[key] = maxId;
        }
      }
      return result;
    });
  }

  // ==================== Decoupled Dirty Queue & Atomic Merge ====================

  /// 将全部本地记录标记为 dirty（供首次换服或显式全量重同步推送使用）
  Future<void> markAllDirty() async {
    await _db.transaction((txn) async {
      for (final table in const [
        'daily_tasks',
        'daily_task_logs',
        'todos',
        'special_days',
      ]) {
        await txn.rawUpdate(
          'UPDATE $table SET is_dirty = 1, local_rev = local_rev + 1',
        );
      }
    });
  }

  /// 分页收集本地 is_dirty = 1 的待推送记录（默认每次最多 35 条，确保单次 Cloudflare D1 请求远低于 50 次查询限制），
  /// 并记录全量脏记录在请求前的 local_rev 快照与配置代数，精确区分「后续页未发送旧脏记录」与「请求期间在途新编辑」。
  Future<DirtySyncBatch> collectDirtyChanges({int limit = 35}) async {
    _lastCollectedConfigEpoch = configEpochReader();

    Future<Map<String, int>> snapshotAllDirtyRevs(String table) async {
      final rows = await _db.query(
        table,
        columns: ['id', 'local_rev'],
        where: 'is_dirty = 1',
      );
      return {
        for (final r in rows) r['id'] as String: (r['local_rev'] as int?) ?? 0,
      };
    }

    _preSyncDirtyRevs = {
      'daily_tasks': await snapshotAllDirtyRevs('daily_tasks'),
      'daily_task_logs': await snapshotAllDirtyRevs('daily_task_logs'),
      'todos': await snapshotAllDirtyRevs('todos'),
      'special_days': await snapshotAllDirtyRevs('special_days'),
    };

    var remaining = limit;
    Future<List<Map<String, Object?>>> takeDirty(String table) async {
      if (remaining <= 0) return const [];
      final rows = await _db.query(
        table,
        where: 'is_dirty = 1',
        orderBy: 'updated_at ASC',
        limit: remaining,
      );
      remaining -= rows.length;
      return rows;
    }

    final dailyRows = await takeDirty('daily_tasks');
    final logRows = await takeDirty('daily_task_logs');
    final todoRows = await takeDirty('todos');
    final specialRows = await takeDirty('special_days');

    Map<String, int> revsOf(List<Map<String, Object?>> rows) => {
          for (final r in rows) r['id'] as String: (r['local_rev'] as int?) ?? 0,
        };

    final totalCount =
        dailyRows.length + logRows.length + todoRows.length + specialRows.length;

    return DirtySyncBatch(
      payload: {
        'dailyTasks':
            dailyRows.map((r) => DailyTask.fromDbRow(r).toSyncJson()).toList(),
        'dailyTaskLogs':
            logRows.map((r) => DailyTaskLog.fromDbRow(r).toSyncJson()).toList(),
        'todos': todoRows.map((r) => TodoItem.fromDbRow(r).toSyncJson()).toList(),
        'specialDays': specialRows
            .map((r) => SpecialDay.fromDbRow(r).toSyncJson())
            .toList(),
      },
      sentRevs: {
        'daily_tasks': revsOf(dailyRows),
        'daily_task_logs': revsOf(logRows),
        'todos': revsOf(todoRows),
        'special_days': revsOf(specialRows),
      },
      totalCount: totalCount,
    );
  }

  bool _shouldRemoteWin({
    required int localUpdatedAt,
    required int? localDeletedAt,
    required bool localStillDirty,
    required int remoteUpdatedAt,
    required int? remoteDeletedAt,
  }) {
    if (remoteUpdatedAt > localUpdatedAt) return true;
    if (remoteUpdatedAt < localUpdatedAt) return false;
    if (remoteDeletedAt != null && localDeletedAt == null) return true;
    if (localDeletedAt != null && remoteDeletedAt == null) return false;
    return !localStillDirty;
  }

  /// 精确判断某记录是否在本次同步请求在途期间被用户新创建或新编辑过：
  /// - 若属于本页已发送记录：仅当 curRev != sentRev 才是在途编辑；
  /// - 若属于后续页待发送记录（preRev != null && preRev == curRev）：属于旧脏记录而非在途编辑，必须按正常 LWW 处理，严禁复活远端删除墓碑！
  bool _wasEditedInFlight(
    String table,
    String id,
    Map<String, Object?> row,
    Map<String, Map<String, int>> sentRevs,
  ) {
    final isDirty = ((row['is_dirty'] as int?) ?? 0) != 0;
    if (!isDirty) return false;
    final curRev = (row['local_rev'] as int?) ?? 0;

    final sentRev = sentRevs[table]?[id];
    if (sentRev != null) {
      return curRev != sentRev;
    }

    final preRev = _preSyncDirtyRevs?[table]?[id];
    if (preRev != null && preRev == curRev) {
      return false;
    }
    return true;
  }

  /// 原子提交同步结果：
  /// 1. 事务入口校验配置代数：若提交瞬间已切换服务器则直接放弃写入（零污染）；
  /// 2. 仅对 local_rev == sentRev 的记录清除 is_dirty；
  /// 3. 真正发生在途新编辑的记录绝不被远端覆盖；后续页未发送旧脏记录按正常 LWW 与远端权威/墓碑收敛；
  /// 4. 远端权威每日任务胜出时自动清理本地与之矛盾的被拒旧打卡日志，确保双端一致。
  Future<int> commitSyncResult({
    required Map<String, Map<String, int>> sentRevs,
    required Map<String, dynamic> serverChanges,
  }) async {
    var appliedRemoteCount = 0;
    await _db.transaction((txn) async {
      // 事务内原子核验配置代数，彻底封堵回包检查之后、DB 提交之前的换服竞态窗口
      if (_lastCollectedConfigEpoch != null &&
          _lastCollectedConfigEpoch != configEpochReader()) {
        return;
      }

      // Step 1: 仅清除未在请求期间再次变更的 dirty 标记
      for (final entry in sentRevs.entries) {
        final table = entry.key;
        for (final rowEntry in entry.value.entries) {
          await txn.update(
            table,
            {'is_dirty': 0},
            where: 'id = ? AND local_rev = ?',
            whereArgs: [rowEntry.key, rowEntry.value],
          );
        }
      }

      final echoedLogIds = <String>{
        for (final raw
            in ((serverChanges['dailyTaskLogs'] as List<dynamic>?) ?? const []))
          deterministicLogId(
            (raw as Map)['taskId'] as String,
            raw['targetDate'] as String,
          ),
      };

      // 仅清理本次同步前原本为未确认本地脏记录、未被服务端回显认可、且非在途新编辑的被拒打卡日志；
      // 绝不误删此前已由服务端确认的历史打卡记录（确保增量同步与全量同步严格一致）。
      Future<void> pruneStaleLogsForTask(DailyTask item) async {
        final preDirtyLogs = _preSyncDirtyRevs?['daily_task_logs'];
        final sentLogs = sentRevs['daily_task_logs'];
        if ((preDirtyLogs == null || preDirtyLogs.isEmpty) &&
            (sentLogs == null || sentLogs.isEmpty)) {
          return;
        }
        final candidates = await txn.query(
          'daily_task_logs',
          columns: ['id', 'is_dirty', 'local_rev'],
          where:
              'task_id = ? AND deleted_at IS NULL AND target_date >= ? AND updated_at <= ?',
          whereArgs: [item.id, item.dueDate, item.updatedAt],
        );
        for (final logRow in candidates) {
          final logId = logRow['id'] as String;
          final wasUnconfirmedDirty =
              (preDirtyLogs?.containsKey(logId) ?? false) ||
              (sentLogs?.containsKey(logId) ?? false);
          if (!wasUnconfirmedDirty) continue;
          if (echoedLogIds.contains(logId)) continue;
          if (_wasEditedInFlight('daily_task_logs', logId, logRow, sentRevs)) {
            continue;
          }
          await txn.delete(
            'daily_task_logs',
            where: 'id = ?',
            whereArgs: [logId],
          );
        }
      }

      // Step 2: 合并 dailyTasks
      for (final raw in ((serverChanges['dailyTasks'] as List<dynamic>?) ?? const [])) {
        final rawMap = Map<String, dynamic>.from(raw as Map);
        final remoteHasRepeatFields = rawMap.containsKey('repeatType');
        final item = DailyTask.fromSyncJson(rawMap);
        final cur = await txn.query(
          'daily_tasks',
          columns: [
            'updated_at',
            'deleted_at',
            'is_dirty',
            'local_rev',
            'repeat_type',
            'repeat_weekdays_json',
            'repeat_month_day',
          ],
          where: 'id = ?',
          whereArgs: [item.id],
          limit: 1,
        );
        if (cur.isEmpty) {
          await txn.insert(
            'daily_tasks',
            {...item.toDbRow(), 'is_dirty': 0, 'local_rev': 0},
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
          await pruneStaleLogsForTask(item);
          appliedRemoteCount++;
        } else {
          final row = cur.first;
          final localUpdated = row['updated_at'] as int;
          if (_wasEditedInFlight('daily_tasks', item.id, row, sentRevs)) {
            if (item.updatedAt >= localUpdated) {
              await txn.update(
                'daily_tasks',
                {'updated_at': item.updatedAt + 1, 'is_dirty': 1},
                where: 'id = ?',
                whereArgs: [item.id],
              );
            }
            continue;
          }
          final win = _shouldRemoteWin(
            localUpdatedAt: localUpdated,
            localDeletedAt: row['deleted_at'] as int?,
            localStillDirty: ((row['is_dirty'] as int?) ?? 0) != 0,
            remoteUpdatedAt: item.updatedAt,
            remoteDeletedAt: item.deletedAt,
          );
          if (win) {
            final effectiveRow = Map<String, Object?>.from(item.toDbRow());
            if (!remoteHasRepeatFields) {
              effectiveRow['repeat_type'] = row['repeat_type'];
              effectiveRow['repeat_weekdays_json'] = row['repeat_weekdays_json'];
              effectiveRow['repeat_month_day'] = row['repeat_month_day'];
            }
            await txn.insert(
              'daily_tasks',
              {
                ...effectiveRow,
                'is_dirty': 0,
                'local_rev': (row['local_rev'] as int?) ?? 0,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
            await pruneStaleLogsForTask(item);
            appliedRemoteCount++;
          }
        }
      }

      // Step 3: 合并 dailyTaskLogs（以 task_id + target_date 规范化）
      for (final raw in ((serverChanges['dailyTaskLogs'] as List<dynamic>?) ?? const [])) {
        final log =
            DailyTaskLog.fromSyncJson(Map<String, dynamic>.from(raw as Map));
        final canonicalId = deterministicLogId(log.taskId, log.targetDate);
        final cur = await txn.query(
          'daily_task_logs',
          columns: ['id', 'updated_at', 'deleted_at', 'is_dirty', 'local_rev'],
          where: 'id = ? OR (task_id = ? AND target_date = ?)',
          whereArgs: [log.id, log.taskId, log.targetDate],
          limit: 1,
        );
        if (cur.isEmpty) {
          await txn.insert(
            'daily_task_logs',
            {...log.toDbRow(), 'id': canonicalId, 'is_dirty': 0, 'local_rev': 0},
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
          appliedRemoteCount++;
        } else {
          final row = cur.first;
          final rowId = row['id'] as String;
          final localUpdated = row['updated_at'] as int;
          if (_wasEditedInFlight('daily_task_logs', rowId, row, sentRevs)) {
            if (log.updatedAt >= localUpdated) {
              await txn.update(
                'daily_task_logs',
                {'updated_at': log.updatedAt + 1, 'is_dirty': 1},
                where: 'id = ?',
                whereArgs: [rowId],
              );
            }
            continue;
          }
          final win = _shouldRemoteWin(
            localUpdatedAt: localUpdated,
            localDeletedAt: row['deleted_at'] as int?,
            localStillDirty: ((row['is_dirty'] as int?) ?? 0) != 0,
            remoteUpdatedAt: log.updatedAt,
            remoteDeletedAt: log.deletedAt,
          );
          if (win) {
            await txn.update(
              'daily_task_logs',
              {
                'completed_at': log.completedAt,
                'updated_at': log.updatedAt,
                'deleted_at': log.deletedAt,
                'is_dirty': 0,
              },
              where: 'id = ?',
              whereArgs: [rowId],
            );
            appliedRemoteCount++;
          }
        }
      }

      // Step 4: 合并 todos
      for (final raw in ((serverChanges['todos'] as List<dynamic>?) ?? const [])) {
        final todo = TodoItem.fromSyncJson(Map<String, dynamic>.from(raw as Map));
        final cur = await txn.query(
          'todos',
          columns: ['updated_at', 'deleted_at', 'is_dirty', 'local_rev'],
          where: 'id = ?',
          whereArgs: [todo.id],
          limit: 1,
        );
        if (cur.isEmpty) {
          await txn.insert(
            'todos',
            {...todo.toDbRow(), 'is_dirty': 0, 'local_rev': 0},
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
          appliedRemoteCount++;
        } else {
          final row = cur.first;
          final localUpdated = row['updated_at'] as int;
          if (_wasEditedInFlight('todos', todo.id, row, sentRevs)) {
            if (todo.updatedAt >= localUpdated) {
              await txn.update(
                'todos',
                {'updated_at': todo.updatedAt + 1, 'is_dirty': 1},
                where: 'id = ?',
                whereArgs: [todo.id],
              );
            }
            continue;
          }
          final win = _shouldRemoteWin(
            localUpdatedAt: localUpdated,
            localDeletedAt: row['deleted_at'] as int?,
            localStillDirty: ((row['is_dirty'] as int?) ?? 0) != 0,
            remoteUpdatedAt: todo.updatedAt,
            remoteDeletedAt: todo.deletedAt,
          );
          if (win) {
            await txn.insert(
              'todos',
              {
                ...todo.toDbRow(),
                'is_dirty': 0,
                'local_rev': (row['local_rev'] as int?) ?? 0,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
            appliedRemoteCount++;
          }
        }
      }

      // Step 5: 合并 specialDays
      for (final raw in ((serverChanges['specialDays'] as List<dynamic>?) ?? const [])) {
        final sp = SpecialDay.fromSyncJson(Map<String, dynamic>.from(raw as Map));
        final cur = await txn.query(
          'special_days',
          columns: ['updated_at', 'deleted_at', 'is_dirty', 'local_rev'],
          where: 'id = ?',
          whereArgs: [sp.id],
          limit: 1,
        );
        if (cur.isEmpty) {
          await txn.insert(
            'special_days',
            {...sp.toDbRow(), 'is_dirty': 0, 'local_rev': 0},
            conflictAlgorithm: ConflictAlgorithm.replace,
          );
          appliedRemoteCount++;
        } else {
          final row = cur.first;
          final localUpdated = row['updated_at'] as int;
          if (_wasEditedInFlight('special_days', sp.id, row, sentRevs)) {
            if (sp.updatedAt >= localUpdated) {
              await txn.update(
                'special_days',
                {'updated_at': sp.updatedAt + 1, 'is_dirty': 1},
                where: 'id = ?',
                whereArgs: [sp.id],
              );
            }
            continue;
          }
          final win = _shouldRemoteWin(
            localUpdatedAt: localUpdated,
            localDeletedAt: row['deleted_at'] as int?,
            localStillDirty: ((row['is_dirty'] as int?) ?? 0) != 0,
            remoteUpdatedAt: sp.updatedAt,
            remoteDeletedAt: sp.deletedAt,
          );
          if (win) {
            await txn.insert(
              'special_days',
              {
                ...sp.toDbRow(),
                'is_dirty': 0,
                'local_rev': (row['local_rev'] as int?) ?? 0,
              },
              conflictAlgorithm: ConflictAlgorithm.replace,
            );
            appliedRemoteCount++;
          }
        }
      }
    });
    return appliedRemoteCount;
  }

  Future<bool> hasDirtyChanges() async {
    for (final table in const [
      'daily_tasks',
      'daily_task_logs',
      'todos',
      'special_days',
    ]) {
      final rows = await _db.query(
        table,
        columns: ['id'],
        where: 'is_dirty = 1',
        limit: 1,
      );
      if (rows.isNotEmpty) return true;
    }
    return false;
  }
}
