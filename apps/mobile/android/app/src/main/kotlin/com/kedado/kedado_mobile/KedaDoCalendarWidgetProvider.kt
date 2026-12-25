package com.kedado.kedado_mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import es.antonborri.home_widget.HomeWidgetLaunchIntent
import es.antonborri.home_widget.HomeWidgetPlugin
import es.antonborri.home_widget.HomeWidgetProvider
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * 刻答清单（KedaDo）Android 桌面月视图日历小组件。
 * - 使用绝对年月 "YYYY-MM" 索引预缓存的 10 个月月历快照，跨月后默认月与「今」永远指向系统真实当前月；
 * - 渲染期根据设备当前系统日期实时计算 isToday 高亮，不依赖旧缓存里的静态布尔值；
 * - 显式处理跨天/时间变更/开机广播并注册次日 00:00:05 午夜自动刷新闹钟，确保不开 App 也能跨天换蓝圈；
 * - 支持点击 ‹ › 今 原地瞬时切月，点击任意日期格或 + 按钮通过 Deep Link 直达 App。
 */
class KedaDoCalendarWidgetProvider : HomeWidgetProvider() {

    companion object {
        const val ACTION_PREV_MONTH = "com.kedado.kedado_mobile.WIDGET_PREV_MONTH"
        const val ACTION_NEXT_MONTH = "com.kedado.kedado_mobile.WIDGET_NEXT_MONTH"
        const val ACTION_TODAY_MONTH = "com.kedado.kedado_mobile.WIDGET_TODAY_MONTH"
        const val ACTION_MIDNIGHT_REFRESH = "com.kedado.kedado_mobile.WIDGET_MIDNIGHT_REFRESH"

        private const val KEY_DISPLAY_YM_PREFIX = "kedado_widget_display_ym_"
        private const val KEY_MONTHS_BY_YM = "kedado_calendar_months_by_ym_json"
        private const val KEY_FALLBACK_MONTH = "kedado_calendar_month_json"
    }

    private fun displayYmKey(widgetId: Int): String = "$KEY_DISPLAY_YM_PREFIX$widgetId"

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            val pi = buildSelfBroadcastIntent(context, ACTION_MIDNIGHT_REFRESH, 7099)
            alarmManager?.cancel(pi)
        } catch (_: Exception) {
        }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        super.onDeleted(context, appWidgetIds)
        val prefs = HomeWidgetPlugin.getData(context)
        val editor = prefs.edit()
        for (id in appWidgetIds) {
            editor.remove(displayYmKey(id))
        }
        editor.apply()
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        val prefs = HomeWidgetPlugin.getData(context)

        when (action) {
            ACTION_PREV_MONTH, ACTION_NEXT_MONTH, ACTION_TODAY_MONTH -> {
                val monthsMap = loadMonthsMap(prefs)
                val currentSystemYm = formatYearMonth(Calendar.getInstance())
                val widgetId = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID,
                )
                val manager = AppWidgetManager.getInstance(context)
                val targetIds = if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    intArrayOf(widgetId)
                } else {
                    manager.getAppWidgetIds(
                        ComponentName(context, KedaDoCalendarWidgetProvider::class.java),
                    )
                }

                for (id in targetIds) {
                    val key = displayYmKey(id)
                    val activeYm = prefs.getString(key, null)
                        ?.takeIf { it.isNotBlank() }
                        ?: currentSystemYm
                    val targetYm = when (action) {
                        ACTION_PREV_MONTH -> shiftYearMonth(activeYm, -1)
                        ACTION_NEXT_MONTH -> shiftYearMonth(activeYm, 1)
                        else -> currentSystemYm
                    }

                    if (action == ACTION_TODAY_MONTH || targetYm == currentSystemYm) {
                        // 回到当月时移除固定键，确保跨月后自动跟随系统新月份
                        prefs.edit().remove(key).apply()
                    } else if (monthsMap != null && monthsMap.has(targetYm)) {
                        prefs.edit().putString(key, targetYm).apply()
                    }
                }

                if (targetIds.isNotEmpty()) {
                    onUpdate(context, manager, targetIds, prefs)
                }
                return
            }

            Intent.ACTION_DATE_CHANGED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_BOOT_COMPLETED,
            ACTION_MIDNIGHT_REFRESH -> {
                scheduleNextMidnightRefresh(context)
                triggerRefreshAll(context, prefs)
                return
            }
        }
        super.onReceive(context, intent)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
        widgetData: SharedPreferences,
    ) {
        scheduleNextMidnightRefresh(context)

        val todayDateStr = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        val currentSystemYm = todayDateStr.substring(0, 7)

        for (widgetId in appWidgetIds) {
            val displayYm = widgetData.getString(displayYmKey(widgetId), null)
                ?.takeIf { it.isNotBlank() }
                ?: currentSystemYm
            val payload = resolveMonthPayload(widgetData, displayYm, currentSystemYm)

            val views = RemoteViews(context.packageName, R.layout.widget_calendar_month)
            bindHeaderIntents(context, views, widgetId)

            if (payload == null) {
                views.setTextViewText(R.id.widget_title, "刻答日历")
                views.setViewVisibility(R.id.widget_empty_hint, View.VISIBLE)
                views.setViewVisibility(R.id.widget_grid_container, View.GONE)
                val openIntent = HomeWidgetLaunchIntent.getActivity(
                    context,
                    MainActivity::class.java,
                    Uri.parse("kedado://open"),
                )
                views.setOnClickPendingIntent(R.id.widget_empty_hint, openIntent)
            } else {
                try {
                    renderCalendar(context, views, payload, todayDateStr)
                    views.setViewVisibility(R.id.widget_empty_hint, View.GONE)
                    views.setViewVisibility(R.id.widget_grid_container, View.VISIBLE)
                } catch (_: Exception) {
                    views.setViewVisibility(R.id.widget_empty_hint, View.VISIBLE)
                    views.setViewVisibility(R.id.widget_grid_container, View.GONE)
                }
            }
            appWidgetManager.updateAppWidget(widgetId, views)
        }
    }

    private fun triggerRefreshAll(context: Context, prefs: SharedPreferences) {
        val manager = AppWidgetManager.getInstance(context)
        val ids = manager.getAppWidgetIds(
            ComponentName(context, KedaDoCalendarWidgetProvider::class.java),
        )
        if (ids.isNotEmpty()) {
            onUpdate(context, manager, ids, prefs)
        }
    }

    /** 注册次日 00:00:05 午夜刷新闹钟，突破 Android 8+ 隐式 DATE_CHANGED 静态广播限制 */
    private fun scheduleNextMidnightRefresh(context: Context) {
        try {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(
                ComponentName(context, KedaDoCalendarWidgetProvider::class.java),
            )
            if (ids.isEmpty()) return

            val nextMidnight = Calendar.getInstance().apply {
                add(Calendar.DAY_OF_YEAR, 1)
                set(Calendar.HOUR_OF_DAY, 0)
                set(Calendar.MINUTE, 0)
                set(Calendar.SECOND, 5)
                set(Calendar.MILLISECOND, 0)
            }
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return
            val pi = buildSelfBroadcastIntent(context, ACTION_MIDNIGHT_REFRESH, 7099)
            alarmManager.setAndAllowWhileIdle(
                AlarmManager.RTC,
                nextMidnight.timeInMillis,
                pi,
            )
        } catch (_: Exception) {
            // 忽略异常防止影响小组件正常渲染
        }
    }

    private fun loadMonthsMap(prefs: SharedPreferences): JSONObject? {
        val mapRaw = prefs.getString(KEY_MONTHS_BY_YM, null)
        if (mapRaw.isNullOrBlank()) return null
        return try {
            JSONObject(mapRaw)
        } catch (_: Exception) {
            null
        }
    }

    private fun resolveMonthPayload(
        prefs: SharedPreferences,
        displayYm: String,
        currentSystemYm: String,
    ): JSONObject? {
        val mapObj = loadMonthsMap(prefs)
        if (mapObj != null) {
            val chosen = mapObj.optJSONObject(displayYm)
                ?: mapObj.optJSONObject(currentSystemYm)
            if (chosen != null) return chosen
            // 缓存已过期（不含目标月也不含当前月），返回 null 展示明确空态引导点开 App 刷新
            return null
        }
        val fallbackRaw = prefs.getString(KEY_FALLBACK_MONTH, null)
        if (!fallbackRaw.isNullOrBlank()) {
            return try {
                val obj = JSONObject(fallbackRaw)
                val ym = String.format(
                    Locale.US,
                    "%04d-%02d",
                    obj.optInt("year", 0),
                    obj.optInt("month", 0),
                )
                if (ym == displayYm || ym == currentSystemYm) obj else null
            } catch (_: Exception) {
                null
            }
        }
        return null
    }

    private fun formatYearMonth(cal: Calendar): String {
        val y = cal.get(Calendar.YEAR)
        val m = cal.get(Calendar.MONTH) + 1
        return String.format(Locale.US, "%04d-%02d", y, m)
    }

    private fun shiftYearMonth(ym: String, deltaMonths: Int): String {
        val parts = ym.split("-")
        if (parts.size != 2) return formatYearMonth(Calendar.getInstance())
        val cal = Calendar.getInstance().apply {
            set(Calendar.YEAR, parts[0].toIntOrNull() ?: get(Calendar.YEAR))
            set(Calendar.MONTH, (parts[1].toIntOrNull() ?: 1) - 1)
            set(Calendar.DAY_OF_MONTH, 1)
            add(Calendar.MONTH, deltaMonths)
        }
        return formatYearMonth(cal)
    }

    private fun buildSelfBroadcastIntent(
        context: Context,
        action: String,
        requestCode: Int,
        widgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID,
    ): PendingIntent {
        val intent = Intent(context, KedaDoCalendarWidgetProvider::class.java).apply {
            this.action = action
            if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
            }
        }
        return PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun bindHeaderIntents(context: Context, views: RemoteViews, widgetId: Int) {
        val baseCode = 7100 + (widgetId and 0x0FFF) * 4
        views.setOnClickPendingIntent(
            R.id.widget_btn_prev,
            buildSelfBroadcastIntent(context, ACTION_PREV_MONTH, baseCode, widgetId),
        )
        views.setOnClickPendingIntent(
            R.id.widget_btn_today,
            buildSelfBroadcastIntent(context, ACTION_TODAY_MONTH, baseCode + 1, widgetId),
        )
        views.setOnClickPendingIntent(
            R.id.widget_btn_next,
            buildSelfBroadcastIntent(context, ACTION_NEXT_MONTH, baseCode + 2, widgetId),
        )

        val addIntent = HomeWidgetLaunchIntent.getActivity(
            context,
            MainActivity::class.java,
            Uri.parse("kedado://quick-add"),
        )
        views.setOnClickPendingIntent(R.id.widget_btn_add, addIntent)
    }

    private fun renderCalendar(
        context: Context,
        rootViews: RemoteViews,
        payload: JSONObject,
        todayDateStr: String,
    ) {
        val title = payload.optString("title", "刻答日历")
        rootViews.setTextViewText(R.id.widget_title, title)

        val colors = payload.optJSONObject("colors")
        val textPrimary = parseColor(colors, "textPrimary", "#181C24")
        val textSecondary = parseColor(colors, "textSecondary", "#566074")
        val textMuted = parseColor(colors, "textMuted", "#7D879A")
        val accent = parseColor(colors, "accent", "#2563EB")
        val todoColor = parseColor(colors, "todoColor", "#2563EB")
        val birthdayColor = parseColor(colors, "birthdayColor", "#DB2777")
        val anniversaryColor = parseColor(colors, "anniversaryColor", "#7C3AED")
        val cumulativeColor = parseColor(colors, "cumulativeColor", "#D97706")
        val holidayOffColor = parseColor(colors, "holidayOffColor", "#16A34A")
        val holidayWorkColor = parseColor(colors, "holidayWorkColor", "#EA580C")
        val festivalColor = parseColor(colors, "festivalColor", "#DC2626")

        val rowIds = intArrayOf(
            R.id.widget_row_0,
            R.id.widget_row_1,
            R.id.widget_row_2,
            R.id.widget_row_3,
            R.id.widget_row_4,
            R.id.widget_row_5,
        )

        val cells = payload.optJSONArray("cells") ?: JSONArray()
        for (rowIdx in 0 until 6) {
            val rowId = rowIds[rowIdx]
            rootViews.removeAllViews(rowId)

            for (colIdx in 0 until 7) {
                val cellIndex = rowIdx * 7 + colIdx
                if (cellIndex >= cells.length()) continue

                val cellObj = cells.getJSONObject(cellIndex)
                val dateStr = cellObj.optString("date", "")
                val dayNum = cellObj.optInt("day", 1)
                val inCurrentMonth = cellObj.optBoolean("inCurrentMonth", true)
                // 实时按设备当前日期判定 isToday，跨天不开 App 也能精准挪动今日高亮蓝圈
                val isToday = dateStr == todayDateStr
                val isWeekend = cellObj.optBoolean("isWeekend", false)
                val badge = if (cellObj.isNull("badge")) null else cellObj.optString("badge")
                val subLabel = cellObj.optString("subLabel", "")
                val subLabelType = cellObj.optString("subLabelType", "lunar")
                val reminders = cellObj.optJSONArray("reminders") ?: JSONArray()

                val cellView = RemoteViews(context.packageName, R.layout.widget_calendar_cell)
                cellView.setTextViewText(R.id.cell_day, dayNum.toString())

                if (isToday) {
                    cellView.setInt(R.id.cell_day, "setBackgroundResource", R.drawable.widget_today_bg)
                    cellView.setTextColor(R.id.cell_day, Color.WHITE)
                } else {
                    cellView.setInt(R.id.cell_day, "setBackgroundResource", 0)
                    val dayColor = when {
                        !inCurrentMonth -> withAlpha(textMuted, 150)
                        isWeekend -> textSecondary
                        else -> textPrimary
                    }
                    cellView.setTextColor(R.id.cell_day, dayColor)
                }

                // 中国大陆法定节假日「休/班」角标
                if (badge == "off" || badge == "work") {
                    cellView.setViewVisibility(R.id.cell_badge, View.VISIBLE)
                    cellView.setTextViewText(R.id.cell_badge, if (badge == "off") "休" else "班")
                    val badgeColor = if (badge == "off") holidayOffColor else holidayWorkColor
                    cellView.setTextColor(
                        R.id.cell_badge,
                        if (inCurrentMonth) badgeColor else withAlpha(badgeColor, 150),
                    )
                } else {
                    cellView.setViewVisibility(R.id.cell_badge, View.GONE)
                }

                // 副标签：节日 > 节气 > 农历（消费主题导出配色 Token）
                cellView.setTextViewText(R.id.cell_sub, subLabel)
                val rawSubColor = when (subLabelType) {
                    "festival" -> festivalColor
                    "solar_term" -> accent
                    else -> textMuted
                }
                cellView.setTextColor(
                    R.id.cell_sub,
                    if (inCurrentMonth) rawSubColor else withAlpha(rawSubColor, 145),
                )

                // 非每日提醒标签（最多展示 1 条文字 + 超出显示 +N）
                if (reminders.length() > 0) {
                    val first = reminders.getJSONObject(0)
                    val rTitle = first.optString("title", "")
                    val rKind = first.optString("kind", "todo")
                    val rColor = when (rKind) {
                        "birthday" -> birthdayColor
                        "anniversary_countdown" -> anniversaryColor
                        "anniversary_cumulative" -> cumulativeColor
                        else -> todoColor
                    }
                    cellView.setViewVisibility(R.id.cell_reminder_1, View.VISIBLE)
                    cellView.setTextViewText(R.id.cell_reminder_1, rTitle)
                    cellView.setTextColor(R.id.cell_reminder_1, rColor)

                    if (reminders.length() > 1) {
                        cellView.setViewVisibility(R.id.cell_reminder_more, View.VISIBLE)
                        cellView.setTextViewText(
                            R.id.cell_reminder_more,
                            "+${reminders.length() - 1}",
                        )
                    } else {
                        cellView.setViewVisibility(R.id.cell_reminder_more, View.GONE)
                    }
                } else {
                    cellView.setViewVisibility(R.id.cell_reminder_1, View.GONE)
                    cellView.setViewVisibility(R.id.cell_reminder_more, View.GONE)
                }

                // 点击日期格直达 App 当日详情
                val cellIntent = HomeWidgetLaunchIntent.getActivity(
                    context,
                    MainActivity::class.java,
                    Uri.parse("kedado://day?date=$dateStr"),
                )
                cellView.setOnClickPendingIntent(R.id.cell_root, cellIntent)

                rootViews.addView(rowId, cellView)
            }
        }
    }

    private fun parseColor(colors: JSONObject?, key: String, fallback: String): Int {
        val raw = colors?.optString(key, fallback) ?: fallback
        return try {
            Color.parseColor(raw)
        } catch (_: Exception) {
            Color.parseColor(fallback)
        }
    }

    private fun withAlpha(color: Int, alpha: Int): Int {
        return Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color))
    }
}
