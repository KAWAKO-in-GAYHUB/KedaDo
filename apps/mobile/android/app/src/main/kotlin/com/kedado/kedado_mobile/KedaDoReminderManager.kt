package com.kedado.kedado_mobile

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class NativeReminderAlarm(
    val id: Int,
    val stableKey: String,
    val title: String,
    val body: String,
    val triggerMs: Long,
    val eventDate: String,
    val sourceType: String,
    val sourceId: String,
    val itemTitle: String,
    val baseTime: String,
    val isSnooze: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("stableKey", stableKey)
        put("title", title)
        put("body", body)
        put("triggerMs", triggerMs)
        put("eventDate", eventDate)
        put("sourceType", sourceType)
        put("sourceId", sourceId)
        put("itemTitle", itemTitle)
        put("baseTime", baseTime)
        put("isSnooze", isSnooze)
    }

    companion object {
        fun fromJson(obj: JSONObject): NativeReminderAlarm = NativeReminderAlarm(
            id = obj.optInt("id", 0),
            stableKey = obj.optString("stableKey", ""),
            title = obj.optString("title", "刻答清单提醒"),
            body = obj.optString("body", ""),
            triggerMs = obj.optLong("triggerMs", 0L),
            eventDate = obj.optString("eventDate", ""),
            sourceType = obj.optString("sourceType", ""),
            sourceId = obj.optString("sourceId", ""),
            itemTitle = obj.optString("itemTitle", ""),
            baseTime = obj.optString("baseTime", ""),
            isSnooze = obj.optBoolean("isSnooze", false),
        )
    }
}

object KedaDoReminderManager {
    const val CHANNEL_ID = "kedado_reminders_high"
    const val CHANNEL_NAME = "刻答清单提醒"
    const val CHANNEL_DESC = "每日清单、待办事项、生日与纪念日定时提醒"

    const val ACTION_FIRE_ALARM = "com.kedado.kedado_mobile.ACTION_FIRE_REMINDER"

    const val EXTRA_NOTIF_ID = "notif_id"
    const val EXTRA_STABLE_KEY = "stable_key"
    const val EXTRA_TITLE = "notif_title"
    const val EXTRA_BODY = "notif_body"
    const val EXTRA_EVENT_DATE = "event_date"
    const val EXTRA_SOURCE_TYPE = "source_type"
    const val EXTRA_SOURCE_ID = "source_id"
    const val EXTRA_ITEM_TITLE = "item_title"
    const val EXTRA_BASE_TIME = "base_time"
    const val EXTRA_IS_SNOOZE = "is_snooze"

    private const val PREFS_NAME = "kedado_native_reminders"
    private const val KEY_ALARMS = "scheduled_alarms_v1"
    private const val KEY_SNOOZED = "snoozed_alarms_v1"
    private const val KEY_RECENTLY_CANCELLED = "recently_cancelled_alarms_v1"
    private const val KEY_SNOOZE_SEQ = "snooze_id_seq"
    private const val SNOOZE_ID_BASE = 2_000_000
    private const val SNOOZE_ID_MOD = 100_000
    private const val STALE_PRUNE_MS = 86_400_000L

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = CHANNEL_DESC
                enableVibration(true)
            }
            nm.createNotificationChannel(channel)
        }
    }

    fun scheduleAlarm(context: Context, alarm: NativeReminderAlarm): Boolean {
        ensureChannel(context)
        val storeKey = if (alarm.isSnooze) KEY_SNOOZED else KEY_ALARMS
        val nowMs = System.currentTimeMillis()
        synchronized(this) {
            val map = loadMap(context, storeKey)
            pruneExpiredEntries(map, nowMs - STALE_PRUNE_MS)
            map.put(alarm.id.toString(), alarm.toJson())
            saveMap(context, storeKey, map)
        }
        return registerWithAlarmManager(context, alarm)
    }

    fun cancelAlarm(context: Context, id: Int) {
        cancelWithAlarmManager(context, id)
        synchronized(this) {
            val regular = loadMap(context, KEY_ALARMS)
            if (regular.has(id.toString())) {
                regular.remove(id.toString())
                saveMap(context, KEY_ALARMS, regular)
            }
            val snoozed = loadMap(context, KEY_SNOOZED)
            if (snoozed.has(id.toString())) {
                snoozed.remove(id.toString())
                saveMap(context, KEY_SNOOZED, snoozed)
            }
        }
    }

    /**
     * 核对系统 AlarmManager 实际挂起状态（PendingIntent.FLAG_NO_CREATE != null），
     * 避免系统强杀或权限切换清空调度队列后因缓存假阳性漏补注册。
     */
    fun getPendingRegularAlarmIds(context: Context): List<Int> {
        val nowMs = System.currentTimeMillis()
        val result = mutableListOf<Int>()
        synchronized(this) {
            val map = loadMap(context, KEY_ALARMS)
            val keys = map.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val obj = map.optJSONObject(k) ?: continue
                val triggerMs = obj.optLong("triggerMs", 0L)
                val id = obj.optInt("id", 0)
                if (id > 0 && triggerMs > nowMs && isAlarmPendingInSystem(context, id)) {
                    result.add(id)
                }
            }
        }
        return result
    }

    private fun isAlarmPendingInSystem(context: Context, id: Int): Boolean {
        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            action = ACTION_FIRE_ALARM
        }
        val pi = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        return pi != null
    }

    fun scheduleSnooze(
        context: Context,
        sourceType: String,
        sourceId: String,
        itemTitle: String,
        eventDate: String,
        baseTime: String,
        notifTitle: String,
        triggerAtMs: Long,
    ): Int {
        val nextId = synchronized(this) {
            val sp = prefs(context)
            val seq = (sp.getInt(KEY_SNOOZE_SEQ, 0) + 1) % SNOOZE_ID_MOD
            sp.edit().putInt(KEY_SNOOZE_SEQ, seq).apply()
            SNOOZE_ID_BASE + seq
        }
        val formattedTarget = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault())
            .format(Date(triggerAtMs))
        val title = notifTitle.ifBlank {
            if (sourceType == "daily_task") "每日清单 · $itemTitle" else "待办提醒 · $itemTitle"
        }
        val body = "稍后提醒（推迟至 $formattedTarget）"
        val alarm = NativeReminderAlarm(
            id = nextId,
            stableKey = "snooze:$sourceType:$sourceId:$nextId",
            title = title,
            body = body,
            triggerMs = triggerAtMs,
            eventDate = eventDate,
            sourceType = sourceType,
            sourceId = sourceId,
            itemTitle = itemTitle,
            baseTime = baseTime,
            isSnooze = true,
        )
        scheduleAlarm(context, alarm)
        return nextId
    }

    fun cancelNotification(context: Context, notifId: Int) {
        if (notifId <= 0) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.cancel(notifId)
    }

    /**
     * 当任务通过桌面小组件、通知弹窗或主 App 完成/删除时：
     * 1. 取消关联的未触发常规闹钟与所有推迟闹钟；
     * 2. 扫描状态栏活跃通知，清除该任务所有已弹出残留通知（含已触发的稍后提醒通知）；
     * 3. 若来自小组件勾选（backupForUndo=true），暂存未来常规闹钟以支持离线即时撤销恢复。
     */
    fun cancelAlarmsForCompletedItem(
        context: Context,
        sourceType: String,
        sourceId: String,
        completedTargetDate: String?,
        backupForUndo: Boolean = false,
    ) {
        if (sourceId.isBlank()) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        val toCancel = mutableListOf<Int>()
        val nowMs = System.currentTimeMillis()

        synchronized(this) {
            val snoozed = loadMap(context, KEY_SNOOZED)
            val snoozeRemove = mutableListOf<String>()
            val sKeys = snoozed.keys()
            while (sKeys.hasNext()) {
                val k = sKeys.next()
                val obj = snoozed.optJSONObject(k) ?: continue
                if (obj.optString("sourceType") == sourceType &&
                    obj.optString("sourceId") == sourceId
                ) {
                    toCancel.add(obj.optInt("id", 0))
                    snoozeRemove.add(k)
                }
            }
            for (k in snoozeRemove) snoozed.remove(k)
            if (snoozeRemove.isNotEmpty()) saveMap(context, KEY_SNOOZED, snoozed)

            val regular = loadMap(context, KEY_ALARMS)
            val backup = if (backupForUndo) loadMap(context, KEY_RECENTLY_CANCELLED) else null
            if (backup != null) pruneExpiredEntries(backup, nowMs)

            val regularRemove = mutableListOf<String>()
            val rKeys = regular.keys()
            while (rKeys.hasNext()) {
                val k = rKeys.next()
                val obj = regular.optJSONObject(k) ?: continue
                if (obj.optString("sourceType") != sourceType ||
                    obj.optString("sourceId") != sourceId
                ) {
                    continue
                }
                val match = if (sourceType == "todo") {
                    true
                } else if (completedTargetDate.isNullOrBlank()) {
                    true
                } else {
                    val evtDate = obj.optString("eventDate", "")
                    evtDate.isNotBlank() && evtDate <= completedTargetDate
                }
                if (match) {
                    toCancel.add(obj.optInt("id", 0))
                    regularRemove.add(k)
                    if (backup != null && obj.optLong("triggerMs", 0L) > nowMs) {
                        backup.put(k, obj)
                    }
                }
            }
            for (k in regularRemove) regular.remove(k)
            if (regularRemove.isNotEmpty()) saveMap(context, KEY_ALARMS, regular)
            if (backup != null && regularRemove.isNotEmpty()) {
                saveMap(context, KEY_RECENTLY_CANCELLED, backup)
            }
        }

        for (id in toCancel) {
            if (id > 0) {
                cancelWithAlarmManager(context, id)
                nm?.cancel(id)
            }
        }

        // 清除状态栏中同一任务的所有活跃通知（含已触发后移出 KEY_SNOOZED 的稍后提醒通知）
        try {
            val active = nm?.activeNotifications ?: emptyArray()
            for (sbn in active) {
                val extras = sbn.notification.extras ?: continue
                if (extras.getString(EXTRA_SOURCE_TYPE) == sourceType &&
                    extras.getString(EXTRA_SOURCE_ID) == sourceId
                ) {
                    nm?.cancel(sbn.tag, sbn.id)
                }
            }
        } catch (_: Exception) {
        }
    }

    /**
     * 用户在小组件误勾选后立即取消勾选（App 未存活场景），恢复被取消的未来常规闹钟。
     */
    fun restoreCancelledAlarmsForItem(
        context: Context,
        sourceType: String,
        sourceId: String,
    ) {
        if (sourceId.isBlank()) return
        val nowMs = System.currentTimeMillis()
        val toRestore = mutableListOf<NativeReminderAlarm>()

        synchronized(this) {
            val backup = loadMap(context, KEY_RECENTLY_CANCELLED)
            val regular = loadMap(context, KEY_ALARMS)
            val removeKeys = mutableListOf<String>()
            val keys = backup.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val obj = backup.optJSONObject(k) ?: continue
                if (obj.optString("sourceType") == sourceType &&
                    obj.optString("sourceId") == sourceId
                ) {
                    val alarm = NativeReminderAlarm.fromJson(obj)
                    if (alarm.triggerMs > nowMs) {
                        toRestore.add(alarm)
                        regular.put(k, obj)
                    }
                    removeKeys.add(k)
                }
            }
            for (k in removeKeys) backup.remove(k)
            if (removeKeys.isNotEmpty()) {
                saveMap(context, KEY_RECENTLY_CANCELLED, backup)
                saveMap(context, KEY_ALARMS, regular)
            }
        }

        for (alarm in toRestore) {
            registerWithAlarmManager(context, alarm)
        }
    }

    fun handleAlarmFired(context: Context, intent: Intent) {
        val notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0)
        if (notifId <= 0) return

        val alarm = extractAlarmFromIntentOrStore(context, intent, notifId) ?: return
        val nowMs = System.currentTimeMillis()

        synchronized(this) {
            if (alarm.isSnooze) {
                val snoozed = loadMap(context, KEY_SNOOZED)
                if (snoozed.has(notifId.toString())) {
                    snoozed.remove(notifId.toString())
                    saveMap(context, KEY_SNOOZED, snoozed)
                }
            } else {
                val regular = loadMap(context, KEY_ALARMS)
                if (pruneExpiredEntries(regular, nowMs - STALE_PRUNE_MS)) {
                    saveMap(context, KEY_ALARMS, regular)
                }
            }
        }

        if (!KedaDoLocalStore.isReminderTargetStillPending(
                context,
                alarm.sourceType,
                alarm.sourceId,
                alarm.eventDate,
            )
        ) {
            return
        }

        showReminderNotification(context, alarm)
    }

    fun restoreAllAlarms(context: Context) {
        val nowMs = System.currentTimeMillis()
        val regularList = mutableListOf<NativeReminderAlarm>()
        val snoozeList = mutableListOf<NativeReminderAlarm>()

        synchronized(this) {
            val regular = loadMap(context, KEY_ALARMS)
            val expiredRegular = mutableListOf<String>()
            val rKeys = regular.keys()
            while (rKeys.hasNext()) {
                val k = rKeys.next()
                val obj = regular.optJSONObject(k) ?: continue
                val alarm = NativeReminderAlarm.fromJson(obj)
                if (alarm.triggerMs > nowMs) {
                    regularList.add(alarm)
                } else if (nowMs - alarm.triggerMs > 300_000L) {
                    expiredRegular.add(k)
                }
            }
            for (k in expiredRegular) regular.remove(k)
            if (expiredRegular.isNotEmpty()) saveMap(context, KEY_ALARMS, regular)

            val snoozed = loadMap(context, KEY_SNOOZED)
            val expiredSnoozed = mutableListOf<String>()
            val sKeys = snoozed.keys()
            while (sKeys.hasNext()) {
                val k = sKeys.next()
                val obj = snoozed.optJSONObject(k) ?: continue
                val alarm = NativeReminderAlarm.fromJson(obj)
                if (alarm.triggerMs > nowMs) {
                    snoozeList.add(alarm)
                } else {
                    expiredSnoozed.add(k)
                }
            }
            for (k in expiredSnoozed) snoozed.remove(k)
            if (expiredSnoozed.isNotEmpty()) saveMap(context, KEY_SNOOZED, snoozed)
        }

        for (alarm in regularList) registerWithAlarmManager(context, alarm)
        for (alarm in snoozeList) registerWithAlarmManager(context, alarm)
    }

    fun showReminderNotification(context: Context, alarm: NativeReminderAlarm) {
        ensureChannel(context)
        val isActionable = (alarm.sourceType == "daily_task" || alarm.sourceType == "todo") &&
            alarm.sourceId.isNotBlank()

        val contentPendingIntent = if (isActionable) {
            val popupIntent = Intent(context, ReminderActionActivity::class.java).apply {
                putExtra(EXTRA_NOTIF_ID, alarm.id)
                putExtra(EXTRA_STABLE_KEY, alarm.stableKey)
                putExtra(EXTRA_TITLE, alarm.title)
                putExtra(EXTRA_BODY, alarm.body)
                putExtra(EXTRA_EVENT_DATE, alarm.eventDate)
                putExtra(EXTRA_SOURCE_TYPE, alarm.sourceType)
                putExtra(EXTRA_SOURCE_ID, alarm.sourceId)
                putExtra(EXTRA_ITEM_TITLE, alarm.itemTitle.ifBlank { alarm.title })
                putExtra(EXTRA_BASE_TIME, alarm.baseTime)
                addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP or
                        Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS,
                )
            }
            PendingIntent.getActivity(
                context,
                alarm.id,
                popupIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            val appIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            PendingIntent.getActivity(
                context,
                alarm.id,
                appIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        val metadata = Bundle().apply {
            putString(EXTRA_SOURCE_TYPE, alarm.sourceType)
            putString(EXTRA_SOURCE_ID, alarm.sourceId)
            putString(EXTRA_EVENT_DATE, alarm.eventDate)
        }

        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_kedado)
            .setContentTitle(alarm.title)
            .setContentText(alarm.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(alarm.body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(!isActionable)
            .addExtras(metadata)
            .setContentIntent(contentPendingIntent)
            .build()

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.notify(alarm.id, notification)
    }

    private fun pruneExpiredEntries(map: JSONObject, cutoffMs: Long): Boolean {
        val expired = mutableListOf<String>()
        val keys = map.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val obj = map.optJSONObject(k)
            val triggerMs = obj?.optLong("triggerMs", 0L) ?: 0L
            if (triggerMs <= cutoffMs) expired.add(k)
        }
        for (k in expired) map.remove(k)
        return expired.isNotEmpty()
    }

    private fun extractAlarmFromIntentOrStore(
        context: Context,
        intent: Intent,
        notifId: Int,
    ): NativeReminderAlarm? {
        val title = intent.getStringExtra(EXTRA_TITLE)
        if (!title.isNullOrBlank()) {
            return NativeReminderAlarm(
                id = notifId,
                stableKey = intent.getStringExtra(EXTRA_STABLE_KEY) ?: "",
                title = title,
                body = intent.getStringExtra(EXTRA_BODY) ?: "",
                triggerMs = System.currentTimeMillis(),
                eventDate = intent.getStringExtra(EXTRA_EVENT_DATE) ?: "",
                sourceType = intent.getStringExtra(EXTRA_SOURCE_TYPE) ?: "",
                sourceId = intent.getStringExtra(EXTRA_SOURCE_ID) ?: "",
                itemTitle = intent.getStringExtra(EXTRA_ITEM_TITLE) ?: "",
                baseTime = intent.getStringExtra(EXTRA_BASE_TIME) ?: "",
                isSnooze = intent.getBooleanExtra(EXTRA_IS_SNOOZE, false),
            )
        }
        synchronized(this) {
            val sObj = loadMap(context, KEY_SNOOZED).optJSONObject(notifId.toString())
            if (sObj != null) return NativeReminderAlarm.fromJson(sObj)
            val rObj = loadMap(context, KEY_ALARMS).optJSONObject(notifId.toString())
            if (rObj != null) return NativeReminderAlarm.fromJson(rObj)
        }
        return null
    }

    private fun registerWithAlarmManager(context: Context, alarm: NativeReminderAlarm): Boolean {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
        val pi = buildAlarmPendingIntent(context, alarm)
        val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            am.canScheduleExactAlarms()
        } else {
            true
        }

        return if (canExact) {
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.triggerMs, pi)
                true
            } catch (_: SecurityException) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.triggerMs, pi)
                false
            }
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, alarm.triggerMs, pi)
            false
        }
    }

    private fun cancelWithAlarmManager(context: Context, id: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            action = ACTION_FIRE_ALARM
        }
        val pi = PendingIntent.getBroadcast(
            context,
            id,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        if (pi != null) {
            am.cancel(pi)
            pi.cancel()
        }
    }

    private fun buildAlarmPendingIntent(context: Context, alarm: NativeReminderAlarm): PendingIntent {
        val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
            action = ACTION_FIRE_ALARM
            putExtra(EXTRA_NOTIF_ID, alarm.id)
            putExtra(EXTRA_STABLE_KEY, alarm.stableKey)
            putExtra(EXTRA_TITLE, alarm.title)
            putExtra(EXTRA_BODY, alarm.body)
            putExtra(EXTRA_EVENT_DATE, alarm.eventDate)
            putExtra(EXTRA_SOURCE_TYPE, alarm.sourceType)
            putExtra(EXTRA_SOURCE_ID, alarm.sourceId)
            putExtra(EXTRA_ITEM_TITLE, alarm.itemTitle)
            putExtra(EXTRA_BASE_TIME, alarm.baseTime)
            putExtra(EXTRA_IS_SNOOZE, alarm.isSnooze)
        }
        return PendingIntent.getBroadcast(
            context,
            alarm.id,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun loadMap(context: Context, key: String): JSONObject {
        val raw = prefs(context).getString(key, null)
        if (raw.isNullOrBlank()) return JSONObject()
        return try {
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun saveMap(context: Context, key: String, map: JSONObject) {
        prefs(context).edit().putString(key, map.toString()).apply()
    }
}
