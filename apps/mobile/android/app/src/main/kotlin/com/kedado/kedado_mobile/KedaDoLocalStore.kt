package com.kedado.kedado_mobile

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import es.antonborri.home_widget.HomeWidgetPlugin
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import kotlin.math.max

data class NativeTodayItem(
    val kind: String, // "dailyTasks" | "todos"
    val id: String,
    val title: String,
    val done: Boolean,
    val label: String,
    val isOverdue: Boolean,
    val sortDate: String,
    val sortTime: String,
    val sortOrder: Int,
    val createdAt: Long,
)

data class NativeCompletionOutcome(
    val changed: Boolean,
    val message: String,
    val isCompleted: Boolean = false,
    val completedTargetDate: String? = null,
    val shouldCancelNotif: Boolean = true,
)

/**
 * 原生 SQLite 本地读写引擎：
 * - 与 Flutter LocalDb 共享同一份 kedado_local.db 与字段/脏队列约定（is_dirty=1, local_rev+1, updated_at 严格递增）；
 * - 统一配置 busy_timeout=3000ms、非排他写事务（beginTransactionNonExclusive）与完整异常兜底；
 * - 供 Android「今日待办」小组件点击勾选与通知弹窗「完成」动作直接执行，无需拉起 Flutter 主界面；
 * - 完整兼容每日任务重复规则（daily / workday / weekly / monthly）与法定节假日调休表。
 */
object KedaDoLocalStore {
    const val KEY_HOLIDAY_BADGES = "kedado_holiday_badges_json"
    const val KEY_TODAY_SNAPSHOT_FALLBACK = "kedado_today_items_json"

    private const val KEY_CALENDAR_MONTHS_BY_YM = "kedado_calendar_months_by_ym_json"
    private const val KEY_CALENDAR_FALLBACK_MONTH = "kedado_calendar_month_json"
    private const val FLUTTER_PREFS = "FlutterSharedPreferences"
    private const val KEY_FLUTTER_ROLLOVER_HOUR = "flutter.kedado_day_rollover_hour"
    private const val NO_DATE = "9999-99-99"
    private const val NO_TIME = "99:99"

    private val WEEKDAY_LABELS = arrayOf("", "一", "二", "三", "四", "五", "六", "日")

    private fun resolveDbFile(context: Context): File? {
        val primary = context.getDatabasePath("kedado_local.db")
        if (primary != null && primary.exists()) return primary
        val fallback = File(context.filesDir.parentFile, "databases/kedado_local.db")
        return if (fallback.exists()) fallback else null
    }

    private fun openDb(dbFile: File, readOnly: Boolean): SQLiteDatabase {
        val flags = if (readOnly) SQLiteDatabase.OPEN_READONLY else SQLiteDatabase.OPEN_READWRITE
        return SQLiteDatabase.openDatabase(dbFile.path, null, flags).apply {
            try {
                rawQuery("PRAGMA busy_timeout = 3000;", null).use { it.moveToFirst() }
            } catch (_: Exception) {
            }
        }
    }

    fun readDayRolloverHour(context: Context): Int {
        return try {
            val prefs = context.getSharedPreferences(FLUTTER_PREFS, Context.MODE_PRIVATE)
            val raw = prefs.all[KEY_FLUTTER_ROLLOVER_HOUR]
            ((raw as? Number)?.toInt() ?: 0).coerceIn(0, 23)
        } catch (_: Exception) {
            0
        }
    }

    fun logicalToday(context: Context, nowMs: Long = System.currentTimeMillis()): String {
        val rolloverHour = readDayRolloverHour(context)
        val cal = Calendar.getInstance()
        cal.timeInMillis = nowMs - rolloverHour * 3600_000L
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH),
        )
    }

    fun loadTodayItems(context: Context): Pair<String, List<NativeTodayItem>> {
        val today = logicalToday(context)
        val dbFile = resolveDbFile(context) ?: return today to loadFallbackSnapshot(context, today)

        return try {
            openDb(dbFile, readOnly = true).use { database ->
                val completedTodayIds = mutableSetOf<String>()
                database.rawQuery(
                    "SELECT task_id FROM daily_task_logs WHERE target_date = ? AND deleted_at IS NULL",
                    arrayOf(today),
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        completedTodayIds.add(cursor.getString(0))
                    }
                }

                val items = mutableListOf<NativeTodayItem>()

                // 1. 每日清单（已逾期 + 今日待完成 + 今日已完成）
                database.rawQuery(
                    """
                    SELECT id, title, due_date, repeat_type, repeat_weekdays_json, repeat_month_day,
                           reminder_time, sort_order, created_at
                    FROM daily_tasks
                    WHERE deleted_at IS NULL AND is_archived = 0
                    """.trimIndent(),
                    null,
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        val id = cursor.getString(0)
                        val title = cursor.getString(1)
                        val rawDueDate = cursor.getString(2)
                        val dueDate = if (isValidDateStr(rawDueDate)) rawDueDate else today
                        val repeatType = cursor.getString(3) ?: "daily"
                        val repeatWeekdays = parseIntArray(cursor.getString(4))
                        val repeatMonthDay = if (cursor.isNull(5)) null else cursor.getInt(5)
                        val reminderTime = cursor.getString(6)?.takeIf { it.isNotBlank() }
                        val sortOrder = cursor.getInt(7)
                        val createdAt = cursor.getLong(8)

                        val delta = diffDays(today, dueDate)
                        val doneToday = delta < 0 && completedTodayIds.contains(id)
                        if (delta < 0 && !doneToday) {
                            continue
                        }

                        val isOverdue = delta > 0
                        val repeatLabel = formatRepeatRule(repeatType, repeatWeekdays, repeatMonthDay)
                        val label = when {
                            isOverdue && reminderTime != null -> "逾期 ${delta} 天 · $reminderTime"
                            isOverdue -> "逾期 ${delta} 天"
                            reminderTime != null -> reminderTime
                            else -> repeatLabel
                        }

                        items.add(
                            NativeTodayItem(
                                kind = "dailyTasks",
                                id = id,
                                title = title,
                                done = doneToday,
                                label = label,
                                isOverdue = isOverdue,
                                sortDate = if (doneToday) today else dueDate,
                                sortTime = reminderTime ?: NO_TIME,
                                sortOrder = sortOrder,
                                createdAt = createdAt,
                            ),
                        )
                    }
                }

                // 2. 待办事项（今日到期且允许在桌面小组件展示，与桌面端「今日清单」一致）
                database.rawQuery(
                    """
                    SELECT id, title, due_date, due_time, status, created_at
                    FROM todos
                    WHERE deleted_at IS NULL AND due_date = ? AND show_on_widget = 1
                    """.trimIndent(),
                    arrayOf(today),
                ).use { cursor ->
                    while (cursor.moveToNext()) {
                        val id = cursor.getString(0)
                        val title = cursor.getString(1)
                        val dueDate = cursor.getString(2) ?: NO_DATE
                        val dueTime = cursor.getString(3)?.takeIf { it.isNotBlank() }
                        val status = cursor.getString(4) ?: "pending"
                        val createdAt = cursor.getLong(5)
                        val isDone = status == "completed"

                        items.add(
                            NativeTodayItem(
                                kind = "todos",
                                id = id,
                                title = title,
                                done = isDone,
                                label = dueTime ?: "待办",
                                isOverdue = false,
                                sortDate = dueDate,
                                sortTime = dueTime ?: NO_TIME,
                                sortOrder = 0,
                                createdAt = createdAt,
                            ),
                        )
                    }
                }

                items.sortWith(
                    compareBy<NativeTodayItem>(
                        { if (it.done) 1 else 0 },
                        { it.sortDate },
                        { it.sortTime },
                        { it.sortOrder },
                        { it.createdAt },
                        { it.title },
                    ),
                )
                today to items
            }
        } catch (_: Exception) {
            today to loadFallbackSnapshot(context, today)
        }
    }

    /**
     * 小组件点击勾选：
     * - todos: 在 pending / completed 之间切换；
     * - dailyTasks: 逾期或今日未完成 -> 推进打卡；今日已完成 -> 撤销今日打卡。
     */
    fun toggleTodayItem(context: Context, kind: String, id: String): NativeCompletionOutcome {
        val dbFile = resolveDbFile(context)
            ?: return NativeCompletionOutcome(false, "请先打开刻答清单初始化数据")
        val today = logicalToday(context)

        return try {
            openDb(dbFile, readOnly = false).use { database ->
                if (kind == "todos") {
                    val outcome = toggleTodoTxn(database, id, forceCompleteOnly = false)
                    if (outcome.changed) {
                        syncTodoStatusToCalendarWidgetCache(context, id, outcome.isCompleted)
                    }
                    outcome
                } else {
                    val holidays = loadHolidayBadges(context, database)
                    toggleDailyTaskTxn(database, context, id, today, holidays, allowUndo = true)
                }
            }
        } catch (_: Exception) {
            NativeCompletionOutcome(false, "数据库繁忙，请稍后重试", shouldCancelNotif = false)
        }
    }

    /**
     * 通知弹窗点击「完成」：幂等完成（绝不把已完成项反向取消完成）。
     */
    fun completeItemFromReminder(
        context: Context,
        sourceType: String,
        sourceId: String,
    ): NativeCompletionOutcome {
        val dbFile = resolveDbFile(context)
            ?: return NativeCompletionOutcome(false, "请先打开刻答清单", shouldCancelNotif = false)
        val today = logicalToday(context)

        return try {
            openDb(dbFile, readOnly = false).use { database ->
                when (sourceType) {
                    "todo" -> {
                        val outcome = toggleTodoTxn(database, sourceId, forceCompleteOnly = true)
                        if (outcome.changed) {
                            syncTodoStatusToCalendarWidgetCache(context, sourceId, outcome.isCompleted)
                        }
                        outcome
                    }
                    "daily_task" -> {
                        val holidays = loadHolidayBadges(context, database)
                        toggleDailyTaskTxn(
                            database,
                            context,
                            sourceId,
                            today,
                            holidays,
                            allowUndo = false,
                        )
                    }
                    else -> NativeCompletionOutcome(false, "不支持的提醒类型", shouldCancelNotif = false)
                }
            }
        } catch (_: Exception) {
            NativeCompletionOutcome(false, "数据库繁忙，请稍后重试", shouldCancelNotif = false)
        }
    }

    /**
     * 提醒触发前核对目标是否仍需提醒，避免已完成/已删除任务弹出陈旧通知。
     */
    fun isReminderTargetStillPending(
        context: Context,
        sourceType: String,
        sourceId: String,
        eventDate: String,
    ): Boolean {
        if (sourceType != "todo" && sourceType != "daily_task") return true
        val dbFile = resolveDbFile(context) ?: return true
        return try {
            openDb(dbFile, readOnly = true).use { database ->
                if (sourceType == "todo") {
                    database.rawQuery(
                        "SELECT status FROM todos WHERE id = ? AND deleted_at IS NULL LIMIT 1",
                        arrayOf(sourceId),
                    ).use { c ->
                        if (!c.moveToFirst()) false else c.getString(0) != "completed"
                    }
                } else {
                    val today = logicalToday(context)
                    val checkDate = if (eventDate.isNotBlank() && eventDate > today) eventDate else today
                    database.rawQuery(
                        "SELECT due_date FROM daily_tasks WHERE id = ? AND deleted_at IS NULL AND is_archived = 0 LIMIT 1",
                        arrayOf(sourceId),
                    ).use { c ->
                        if (!c.moveToFirst()) {
                            false
                        } else {
                            val dueDate = c.getString(0) ?: ""
                            dueDate.isNotBlank() && dueDate <= checkDate
                        }
                    }
                }
            }
        } catch (_: Exception) {
            true
        }
    }

    private fun toggleTodoTxn(
        db: SQLiteDatabase,
        id: String,
        forceCompleteOnly: Boolean,
    ): NativeCompletionOutcome {
        db.beginTransactionNonExclusive()
        try {
            var title = ""
            var status = "pending"
            var oldUpdatedAt = 0L
            var oldLocalRev = 0
            var found = false

            db.rawQuery(
                "SELECT title, status, updated_at, local_rev FROM todos WHERE id = ? AND deleted_at IS NULL LIMIT 1",
                arrayOf(id),
            ).use { c ->
                if (c.moveToFirst()) {
                    found = true
                    title = c.getString(0)
                    status = c.getString(1) ?: "pending"
                    oldUpdatedAt = c.getLong(2)
                    oldLocalRev = c.getInt(3)
                }
            }

            if (!found) return NativeCompletionOutcome(false, "该待办已不存在", shouldCancelNotif = true)
            if (forceCompleteOnly && status == "completed") {
                return NativeCompletionOutcome(false, "「$title」已完成", isCompleted = true, shouldCancelNotif = true)
            }

            val realNow = System.currentTimeMillis()
            val versionNow = max(realNow, oldUpdatedAt + 1)
            val nextDone = status != "completed"
            val values = ContentValues().apply {
                put("status", if (nextDone) "completed" else "pending")
                if (nextDone) put("completed_at", realNow) else putNull("completed_at")
                put("updated_at", versionNow)
                put("is_dirty", 1)
                put("local_rev", oldLocalRev + 1)
            }
            db.update("todos", values, "id = ?", arrayOf(id))
            db.setTransactionSuccessful()
            return NativeCompletionOutcome(
                changed = true,
                message = if (nextDone) "已完成「$title」" else "已取消完成「$title」",
                isCompleted = nextDone,
                shouldCancelNotif = true,
            )
        } finally {
            db.endTransaction()
        }
    }

    private fun toggleDailyTaskTxn(
        db: SQLiteDatabase,
        context: Context,
        id: String,
        today: String,
        holidays: Map<String, String>,
        allowUndo: Boolean,
    ): NativeCompletionOutcome {
        db.beginTransactionNonExclusive()
        try {
            var found = false
            var title = ""
            var dueDate = today
            var repeatType = "daily"
            var repeatWeekdays: List<Int> = emptyList()
            var repeatMonthDay: Int? = null
            var oldUpdatedAt = 0L
            var oldLocalRev = 0

            db.rawQuery(
                """
                SELECT title, due_date, repeat_type, repeat_weekdays_json, repeat_month_day,
                       updated_at, local_rev
                FROM daily_tasks
                WHERE id = ? AND deleted_at IS NULL AND is_archived = 0
                LIMIT 1
                """.trimIndent(),
                arrayOf(id),
            ).use { c ->
                if (c.moveToFirst()) {
                    found = true
                    title = c.getString(0)
                    dueDate = c.getString(1) ?: today
                    repeatType = c.getString(2) ?: "daily"
                    repeatWeekdays = parseIntArray(c.getString(3))
                    repeatMonthDay = if (c.isNull(4)) null else c.getInt(4)
                    oldUpdatedAt = c.getLong(5)
                    oldLocalRev = c.getInt(6)
                }
            }

            if (!found) return NativeCompletionOutcome(false, "该每日任务已不存在", shouldCancelNotif = true)
            val delta = diffDays(today, dueDate)
            val realNow = System.currentTimeMillis()

            if (delta >= 0) {
                val completedTargetDate = dueDate
                val wasOverdue = delta > 0
                val todayMatches = matchesRule(repeatType, repeatWeekdays, repeatMonthDay, today, holidays)
                val nextDueDate = if (wasOverdue && todayMatches) {
                    today
                } else {
                    nextRepeatDate(today, repeatType, repeatWeekdays, repeatMonthDay, holidays)
                }

                val canonicalLogId = "$id:$completedTargetDate"
                var existingLogId: String? = null
                var existingLogUpdatedAt = 0L
                var existingLogRev = 0

                db.rawQuery(
                    "SELECT id, updated_at, local_rev FROM daily_task_logs WHERE task_id = ? AND target_date = ? LIMIT 1",
                    arrayOf(id, completedTargetDate),
                ).use { lc ->
                    if (lc.moveToFirst()) {
                        existingLogId = lc.getString(0)
                        existingLogUpdatedAt = lc.getLong(1)
                        existingLogRev = lc.getInt(2)
                    }
                }

                val effectiveVersion = max(realNow, max(oldUpdatedAt, existingLogUpdatedAt) + 1)

                val taskVals = ContentValues().apply {
                    put("due_date", nextDueDate)
                    put("updated_at", effectiveVersion)
                    put("is_dirty", 1)
                    put("local_rev", oldLocalRev + 1)
                }
                db.update("daily_tasks", taskVals, "id = ?", arrayOf(id))

                if (existingLogId == null) {
                    val logVals = ContentValues().apply {
                        put("id", canonicalLogId)
                        put("task_id", id)
                        put("target_date", completedTargetDate)
                        put("completed_at", realNow)
                        put("created_at", realNow)
                        put("updated_at", effectiveVersion)
                        putNull("deleted_at")
                        put("is_dirty", 1)
                        put("local_rev", 1)
                    }
                    db.insertWithOnConflict("daily_task_logs", null, logVals, SQLiteDatabase.CONFLICT_REPLACE)
                } else {
                    val logVals = ContentValues().apply {
                        put("completed_at", realNow)
                        put("updated_at", effectiveVersion)
                        putNull("deleted_at")
                        put("is_dirty", 1)
                        put("local_rev", existingLogRev + 1)
                    }
                    db.update("daily_task_logs", logVals, "id = ?", arrayOf(existingLogId))
                }

                db.setTransactionSuccessful()
                val msg = if (wasOverdue && todayMatches) {
                    "已补勾「$title」逾期项，已刷新为今日任务"
                } else {
                    "已完成「$title」"
                }
                return NativeCompletionOutcome(
                    changed = true,
                    message = msg,
                    isCompleted = true,
                    completedTargetDate = completedTargetDate,
                    shouldCancelNotif = true,
                )
            }

            // delta < 0：区分「今日已完成」还是「尚未到计划日期的提前提醒」
            var completedToday = false
            db.rawQuery(
                "SELECT 1 FROM daily_task_logs WHERE task_id = ? AND target_date = ? AND deleted_at IS NULL LIMIT 1",
                arrayOf(id, today),
            ).use { lc ->
                completedToday = lc.moveToFirst()
            }

            if (!allowUndo) {
                return if (completedToday) {
                    NativeCompletionOutcome(false, "「$title」今日已完成", isCompleted = true, shouldCancelNotif = true)
                } else {
                    NativeCompletionOutcome(
                        false,
                        "「$title」计划于 $dueDate 到期，暂不能提前打卡",
                        isCompleted = false,
                        shouldCancelNotif = false,
                    )
                }
            }

            // 尝试撤销今日打卡
            var logId: String? = null
            var logTargetDate: String? = null
            var logCompletedAt = 0L
            var logUpdatedAt = 0L
            var logRev = 0
            db.rawQuery(
                """
                SELECT id, target_date, completed_at, updated_at, local_rev
                FROM daily_task_logs
                WHERE task_id = ? AND deleted_at IS NULL
                ORDER BY completed_at DESC, updated_at DESC, target_date DESC
                LIMIT 1
                """.trimIndent(),
                arrayOf(id),
            ).use { lc ->
                if (lc.moveToFirst()) {
                    logId = lc.getString(0)
                    logTargetDate = lc.getString(1)
                    logCompletedAt = lc.getLong(2)
                    logUpdatedAt = lc.getLong(3)
                    logRev = lc.getInt(4)
                }
            }

            if (logId == null || logTargetDate == null) {
                return NativeCompletionOutcome(false, "当前状态不支持撤销", shouldCancelNotif = false)
            }
            val completedDay = logicalToday(context, logCompletedAt)
            if (completedDay != today) {
                return NativeCompletionOutcome(false, "仅支持撤销今日完成的操作", shouldCancelNotif = false)
            }
            val expectedNext = nextRepeatDate(today, repeatType, repeatWeekdays, repeatMonthDay, holidays)
            if (dueDate != expectedNext) {
                return NativeCompletionOutcome(false, "当前状态不支持撤销", shouldCancelNotif = false)
            }
            val revertedDate = if (logTargetDate == today) {
                today
            } else if (diffDays(today, logTargetDate!!) > 0 &&
                !matchesRule(repeatType, repeatWeekdays, repeatMonthDay, today, holidays)
            ) {
                logTargetDate!!
            } else {
                return NativeCompletionOutcome(false, "今日尚无打卡记录，无法撤销", shouldCancelNotif = false)
            }

            val effectiveVersion = max(realNow, max(oldUpdatedAt, logUpdatedAt) + 1)
            val taskVals = ContentValues().apply {
                put("due_date", revertedDate)
                put("updated_at", effectiveVersion)
                put("is_dirty", 1)
                put("local_rev", oldLocalRev + 1)
            }
            db.update("daily_tasks", taskVals, "id = ?", arrayOf(id))

            val logVals = ContentValues().apply {
                put("deleted_at", effectiveVersion)
                put("updated_at", effectiveVersion)
                put("is_dirty", 1)
                put("local_rev", logRev + 1)
            }
            db.update("daily_task_logs", logVals, "id = ?", arrayOf(logId))

            db.setTransactionSuccessful()
            return NativeCompletionOutcome(
                changed = true,
                message = "已撤销「$title」今日完成",
                isCompleted = false,
                shouldCancelNotif = false,
            )
        } finally {
            db.endTransaction()
        }
    }

    /**
     * 原生层修改待办完成状态后，同步更新月历小组件缓存中的对应待办 completed 与排序，
     * 确保 App 未启动时「刻答日历」与「刻答今日待办」保持联动一致。
     */
    private fun syncTodoStatusToCalendarWidgetCache(
        context: Context,
        todoId: String,
        completed: Boolean,
    ) {
        try {
            val prefs = HomeWidgetPlugin.getData(context)
            val editor = prefs.edit()
            var anyUpdated = false

            fun patchMonthObj(monthObj: JSONObject): Boolean {
                val cells = monthObj.optJSONArray("cells") ?: return false
                var touched = false
                for (i in 0 until cells.length()) {
                    val cell = cells.optJSONObject(i) ?: continue
                    val reminders = cell.optJSONArray("reminders") ?: continue
                    var cellTouched = false
                    val list = mutableListOf<JSONObject>()
                    for (j in 0 until reminders.length()) {
                        val r = reminders.optJSONObject(j) ?: continue
                        if (r.optString("kind") == "todo" && r.optString("id") == todoId) {
                            r.put("completed", completed)
                            cellTouched = true
                        }
                        list.add(r)
                    }
                    if (cellTouched) {
                        touched = true
                        // 仅对 todo 段保持未完成在前、时间升序，保留非 todo 项相对位置
                        val todos = list.filter { it.optString("kind") == "todo" }.sortedWith(
                            compareBy<JSONObject>(
                                { if (it.optBoolean("completed", false)) 1 else 0 },
                                { it.optString("time", "").ifBlank { NO_TIME } },
                            ),
                        )
                        val others = list.filter { it.optString("kind") != "todo" }
                        val nextArr = JSONArray()
                        for (t in todos) nextArr.put(t)
                        for (o in others) nextArr.put(o)
                        cell.put("reminders", nextArr)
                    }
                }
                return touched
            }

            val monthsRaw = prefs.getString(KEY_CALENDAR_MONTHS_BY_YM, null)
            if (!monthsRaw.isNullOrBlank()) {
                val mapObj = JSONObject(monthsRaw)
                var mapChanged = false
                val keys = mapObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val mObj = mapObj.optJSONObject(k) ?: continue
                    if (patchMonthObj(mObj)) mapChanged = true
                }
                if (mapChanged) {
                    editor.putString(KEY_CALENDAR_MONTHS_BY_YM, mapObj.toString())
                    anyUpdated = true
                }
            }

            val fallbackRaw = prefs.getString(KEY_CALENDAR_FALLBACK_MONTH, null)
            if (!fallbackRaw.isNullOrBlank()) {
                val mObj = JSONObject(fallbackRaw)
                if (patchMonthObj(mObj)) {
                    editor.putString(KEY_CALENDAR_FALLBACK_MONTH, mObj.toString())
                    anyUpdated = true
                }
            }

            if (anyUpdated) {
                editor.apply()
            }
        } catch (_: Exception) {
        }
    }

    private fun loadHolidayBadges(context: Context, db: SQLiteDatabase): Map<String, String> {
        val map = mutableMapOf<String, String>()
        try {
            val prefs = HomeWidgetPlugin.getData(context)
            val raw = prefs.getString(KEY_HOLIDAY_BADGES, null)
            if (!raw.isNullOrBlank()) {
                val obj = JSONObject(raw)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val v = obj.optString(k, "")
                    if (v == "off" || v == "work") map[k] = v
                }
            }
        } catch (_: Exception) {
        }

        try {
            db.rawQuery("SELECT payload_json FROM holiday_overrides", null).use { c ->
                while (c.moveToNext()) {
                    val payload = c.getString(0) ?: continue
                    val obj = JSONObject(payload)
                    val daysObj = obj.optJSONObject("days") ?: continue
                    val keys = daysObj.keys()
                    while (keys.hasNext()) {
                        val dateKey = keys.next()
                        val entry = daysObj.optJSONObject(dateKey) ?: continue
                        val type = entry.optString("type", "")
                        if (type == "off" || type == "work") {
                            map[dateKey] = type
                        }
                    }
                }
            }
        } catch (_: Exception) {
        }
        return map
    }

    private fun loadFallbackSnapshot(context: Context, expectedToday: String): List<NativeTodayItem> {
        return try {
            val prefs = HomeWidgetPlugin.getData(context)
            val raw = prefs.getString(KEY_TODAY_SNAPSHOT_FALLBACK, null) ?: return emptyList()
            val obj = JSONObject(raw)
            if (obj.optString("today", "") != expectedToday) return emptyList()
            val arr = obj.optJSONArray("items") ?: return emptyList()
            val list = mutableListOf<NativeTodayItem>()
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                list.add(
                    NativeTodayItem(
                        kind = item.optString("kind", "todos"),
                        id = item.optString("id", ""),
                        title = item.optString("title", ""),
                        done = item.optBoolean("done", false),
                        label = item.optString("label", ""),
                        isOverdue = item.optBoolean("isOverdue", false),
                        sortDate = item.optString("sortDate", NO_DATE),
                        sortTime = item.optString("sortTime", NO_TIME),
                        sortOrder = item.optInt("sortOrder", 0),
                        createdAt = item.optLong("createdAt", 0L),
                    ),
                )
            }
            list
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun matchesRule(
        repeatType: String,
        repeatWeekdays: List<Int>,
        repeatMonthDay: Int?,
        dateStr: String,
        holidays: Map<String, String>,
    ): Boolean {
        return when (repeatType) {
            "daily" -> true
            "workday" -> {
                val badge = holidays[dateStr]
                when (badge) {
                    "off" -> false
                    "work" -> true
                    else -> {
                        val wd = isoWeekday(dateStr)
                        wd in 1..5
                    }
                }
            }
            "weekly" -> {
                if (repeatWeekdays.isEmpty()) true else repeatWeekdays.contains(isoWeekday(dateStr))
            }
            "monthly" -> {
                if (repeatMonthDay == null) {
                    true
                } else {
                    val cal = parseDateUtc(dateStr)
                    val maxDay = cal.getActualMaximum(Calendar.DAY_OF_MONTH)
                    val effective = repeatMonthDay.coerceAtMost(maxDay)
                    cal.get(Calendar.DAY_OF_MONTH) == effective
                }
            }
            else -> true
        }
    }

    private fun nextRepeatDate(
        afterDate: String,
        repeatType: String,
        repeatWeekdays: List<Int>,
        repeatMonthDay: Int?,
        holidays: Map<String, String>,
    ): String {
        if (repeatType == "daily") return addDays(afterDate, 1)
        for (i in 1..400) {
            val candidate = addDays(afterDate, i)
            if (matchesRule(repeatType, repeatWeekdays, repeatMonthDay, candidate, holidays)) {
                return candidate
            }
        }
        return addDays(afterDate, 1)
    }

    private fun formatRepeatRule(
        repeatType: String,
        repeatWeekdays: List<Int>,
        repeatMonthDay: Int?,
    ): String {
        return when (repeatType) {
            "workday" -> "工作日"
            "weekly" -> {
                val days = repeatWeekdays.filter { it in 1..7 }.distinct().sorted()
                when {
                    days.isEmpty() -> "每周"
                    days.size == 7 -> "每日"
                    else -> "周" + days.joinToString("、") { WEEKDAY_LABELS[it] }
                }
            }
            "monthly" -> if (repeatMonthDay != null) "每月${repeatMonthDay}号" else "每月"
            else -> "每日"
        }
    }

    private fun parseIntArray(raw: String?): List<Int> {
        if (raw.isNullOrBlank()) return emptyList()
        return try {
            val arr = JSONArray(raw)
            val list = mutableListOf<Int>()
            for (i in 0 until arr.length()) {
                val v = arr.optInt(i, -1)
                if (v in 1..7) list.add(v)
            }
            list.distinct().sorted()
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun isValidDateStr(raw: String?): Boolean {
        if (raw == null || raw.length != 10) return false
        return try {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US).apply {
                isLenient = false
                timeZone = TimeZone.getTimeZone("UTC")
            }
            sdf.parse(raw) != null
        } catch (_: Exception) {
            false
        }
    }

    private fun parseDateUtc(dateStr: String): Calendar {
        val parts = dateStr.split("-")
        return Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(parts[0].toInt(), parts[1].toInt() - 1, parts[2].toInt())
        }
    }

    private fun addDays(dateStr: String, delta: Int): String {
        val cal = parseDateUtc(dateStr)
        cal.add(Calendar.DAY_OF_YEAR, delta)
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH),
        )
    }

    private fun diffDays(dateA: String, dateB: String): Int {
        val a = parseDateUtc(dateA).timeInMillis
        val b = parseDateUtc(dateB).timeInMillis
        return ((a - b) / 86_400_000L).toInt()
    }

    /** 1 = Monday .. 7 = Sunday */
    private fun isoWeekday(dateStr: String): Int {
        val dow = parseDateUtc(dateStr).get(Calendar.DAY_OF_WEEK)
        return if (dow == Calendar.SUNDAY) 7 else dow - 1
    }
}
