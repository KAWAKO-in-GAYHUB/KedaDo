package com.kedado.kedado_mobile

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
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
 * - 显式处理跨天/时间变更/开机广播并注册次日 00:00:05 午夜自动刷新闹钟，确保不开 App 也能跨天换圈；
 * - Android 12+ 使用 RemoteViews 原生昼夜双色 API（setColorInt / setColorStateList(notNight, night)），
 *   在「跟随系统」模式下即使 App 进程被系统回收、无任何广播下发，桌面小组件也能由系统按昼夜双色同步切换；
 * - Android 7-11 不支持 RemoteViews 文本昼夜双色 API，因此统一按当前实时 UI_MODE_NIGHT_MASK 同步锁定配套的底图与字色，
 *   彻底避免桌面复用缓存视图时底图切夜色而字色滞留浅色造成的不可读错配，并固定纯白文字配深蓝今日圆圈以保证对比度。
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
        private const val KEY_WIDGET_THEME = "kedado_widget_theme_json"

        fun refreshAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(
                ComponentName(context, KedaDoCalendarWidgetProvider::class.java),
            )
            if (ids.isEmpty()) return
            val intent = Intent(context, KedaDoCalendarWidgetProvider::class.java).apply {
                action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
            }
            context.sendBroadcast(intent)
        }
    }

    private data class WidgetColorSet(
        val isDark: Boolean,
        val bg: Int,
        val border: Int,
        val textPrimary: Int,
        val textSecondary: Int,
        val textMuted: Int,
        val accent: Int,
        val onAccent: Int,
        val accentSoft: Int,
        val pillBg: Int,
        val todoColor: Int,
        val birthdayColor: Int,
        val anniversaryColor: Int,
        val cumulativeColor: Int,
        val holidayOffColor: Int,
        val holidayWorkColor: Int,
        val festivalColor: Int,
    )

    private data class ResolvedWidgetPalette(
        val followSystem: Boolean,
        val day: WidgetColorSet,
        val night: WidgetColorSet,
        val active: WidgetColorSet,
    )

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

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        val prefs = HomeWidgetPlugin.getData(context)
        onUpdate(context, appWidgetManager, intArrayOf(appWidgetId), prefs)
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
            val palette = resolveWidgetPalette(context, widgetData, payload)

            val views = RemoteViews(context.packageName, R.layout.widget_calendar_month)
            bindHeaderIntents(context, views, widgetId)
            val openIntent = HomeWidgetLaunchIntent.getActivity(
                context,
                MainActivity::class.java,
                Uri.parse("kedado://open"),
            )
            views.setOnClickPendingIntent(R.id.widget_empty_hint, openIntent)

            if (payload == null) {
                views.setTextViewText(R.id.widget_title, "刻答日历")
                applyWidgetChrome(views, palette)
                views.setViewVisibility(R.id.widget_empty_hint, View.VISIBLE)
                views.setViewVisibility(R.id.widget_grid_container, View.GONE)
            } else {
                try {
                    renderCalendar(context, views, payload, palette, todayDateStr)
                    views.setViewVisibility(R.id.widget_empty_hint, View.GONE)
                    views.setViewVisibility(R.id.widget_grid_container, View.VISIBLE)
                } catch (_: Exception) {
                    applyWidgetChrome(views, palette)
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

    private fun isSystemNightMode(context: Context): Boolean {
        val uiMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    private fun parseColorSet(colors: JSONObject?, defaultDark: Boolean): WidgetColorSet {
        val isDark = if (colors != null && colors.has("isDark")) {
            colors.optString("isDark", "false") == "true"
        } else {
            defaultDark
        }
        val accent = parseColor(colors, "accent", if (isDark) "#60A5FA" else "#2563EB")
        return WidgetColorSet(
            isDark = isDark,
            bg = parseColor(colors, "bg", if (isDark) "#161B22" else "#FFFFFF"),
            border = parseColor(colors, "border", if (isDark) "#2B3442" else "#E5E8EF"),
            textPrimary = parseColor(colors, "textPrimary", if (isDark) "#F0F4F8" else "#181C24"),
            textSecondary = parseColor(colors, "textSecondary", if (isDark) "#A8B6C8" else "#525C70"),
            textMuted = parseColor(colors, "textMuted", if (isDark) "#909EB2" else "#5F6A7D"),
            accent = accent,
            onAccent = parseColor(colors, "onAccent", if (isDark) "#0B1A33" else "#FFFFFF"),
            accentSoft = parseColor(colors, "accentSoft", if (isDark) "#1A2A42" else "#EBF2FF"),
            pillBg = parseColor(colors, "pillBg", if (isDark) "#212833" else "#F0F2F6"),
            todoColor = parseColor(colors, "todoColor", accent.toHexRgb()),
            birthdayColor = parseColor(colors, "birthdayColor", if (isDark) "#F472B6" else "#BE185D"),
            anniversaryColor = parseColor(colors, "anniversaryColor", if (isDark) "#A78BFA" else "#6D28D9"),
            cumulativeColor = parseColor(colors, "cumulativeColor", if (isDark) "#FBBF24" else "#B45309"),
            holidayOffColor = parseColor(colors, "holidayOffColor", if (isDark) "#4ADE80" else "#15803D"),
            holidayWorkColor = parseColor(colors, "holidayWorkColor", if (isDark) "#FB923C" else "#C2410C"),
            festivalColor = parseColor(colors, "festivalColor", if (isDark) "#F87171" else "#C81E1E"),
        )
    }

    /**
     * 解析日/夜双色板与当前激活色板：
     * - 显式「浅色」或「深色」：day 与 night 均锁定同一套色板，不随系统夜间模式漂移；
     * - 「跟随系统」：day 使用浅色板、night 使用深色板；Android 12+ 直接写入原生昼夜双色 RemoteViews，
     *   即使 App 进程已被回收也能由系统桌面 0 延迟即时切换深浅色。
     */
    private fun resolveWidgetPalette(
        context: Context,
        prefs: SharedPreferences,
        payload: JSONObject?,
    ): ResolvedWidgetPalette {
        val themeRaw = prefs.getString(KEY_WIDGET_THEME, null)
        val themeObj = if (!themeRaw.isNullOrBlank()) {
            try {
                JSONObject(themeRaw)
            } catch (_: Exception) {
                null
            }
        } else {
            null
        }

        val mode = themeObj?.optString("brightnessMode", "")?.takeIf { it.isNotBlank() }
            ?: payload?.optString("brightnessMode", "")?.takeIf { it.isNotBlank() }
        val lightObj = themeObj?.optJSONObject("lightColors")
            ?: payload?.optJSONObject("lightColors")
        val darkObj = themeObj?.optJSONObject("darkColors")
            ?: payload?.optJSONObject("darkColors")
        val nightNow = isSystemNightMode(context)

        if (mode != null && (lightObj != null || darkObj != null)) {
            val lightSet = parseColorSet(lightObj, defaultDark = false)
            val darkSet = parseColorSet(darkObj, defaultDark = true)
            return when (mode) {
                "system" -> ResolvedWidgetPalette(
                    followSystem = true,
                    day = lightSet,
                    night = darkSet,
                    active = if (nightNow) darkSet else lightSet,
                )
                "dark" -> ResolvedWidgetPalette(
                    followSystem = false,
                    day = darkSet,
                    night = darkSet,
                    active = darkSet,
                )
                else -> ResolvedWidgetPalette(
                    followSystem = false,
                    day = lightSet,
                    night = lightSet,
                    active = lightSet,
                )
            }
        }

        val legacyObj = payload?.optJSONObject("colors")
        if (legacyObj != null) {
            val fixed = parseColorSet(legacyObj, defaultDark = false)
            return ResolvedWidgetPalette(
                followSystem = false,
                day = fixed,
                night = fixed,
                active = fixed,
            )
        }

        // 全新安装尚未打开 App 时，冷启动空态默认跟随系统昼夜
        val defaultLight = parseColorSet(null, defaultDark = false)
        val defaultDark = parseColorSet(null, defaultDark = true)
        return ResolvedWidgetPalette(
            followSystem = true,
            day = defaultLight,
            night = defaultDark,
            active = if (nightNow) defaultDark else defaultLight,
        )
    }

    private fun setThemedTextColor(
        views: RemoteViews,
        viewId: Int,
        dayColor: Int,
        nightColor: Int,
        activeColor: Int,
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColorInt(viewId, "setTextColor", dayColor, nightColor)
        } else {
            views.setTextColor(viewId, activeColor)
        }
    }

    private fun setThemedBgTint(
        views: RemoteViews,
        viewId: Int,
        dayColor: Int,
        nightColor: Int,
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColorStateList(
                viewId,
                "setBackgroundTintList",
                ColorStateList.valueOf(dayColor),
                ColorStateList.valueOf(nightColor),
            )
        }
    }

    // API 31+ 由 setColorStateList(day, night) 精准着色；
    // API 24-30 必须严格与 active 字色保持同一明暗，避免背景走 drawable-night 切换而固定 int 字色滞留导致不可读
    private fun borderDrawableFor(palette: ResolvedWidgetPalette): Int =
        if (palette.active.isDark) R.drawable.widget_bg_dark else R.drawable.widget_bg

    private fun innerDrawableFor(palette: ResolvedWidgetPalette): Int =
        if (palette.active.isDark) R.drawable.widget_inner_bg_dark else R.drawable.widget_inner_bg

    private fun pillDrawableFor(palette: ResolvedWidgetPalette): Int =
        if (palette.active.isDark) R.drawable.widget_pill_bg_dark else R.drawable.widget_pill_bg

    private fun applyWidgetChrome(rootViews: RemoteViews, palette: ResolvedWidgetPalette) {
        val day = palette.day
        val night = palette.night
        val active = palette.active

        // 外层 1dp 描边 + 内层圆角底板分离，确保 API 31+ 着色后 1dp 主题边框依然清晰可见
        rootViews.setInt(R.id.widget_border_container, "setBackgroundResource", borderDrawableFor(palette))
        rootViews.setInt(R.id.widget_root, "setBackgroundResource", innerDrawableFor(palette))
        setThemedBgTint(rootViews, R.id.widget_border_container, day.border, night.border)
        setThemedBgTint(rootViews, R.id.widget_root, day.bg, night.bg)

        setThemedTextColor(rootViews, R.id.widget_title, day.textPrimary, night.textPrimary, active.textPrimary)
        setThemedTextColor(rootViews, R.id.widget_empty_hint, day.textSecondary, night.textSecondary, active.textSecondary)

        val pillRes = pillDrawableFor(palette)
        val headerButtons = intArrayOf(
            R.id.widget_btn_prev,
            R.id.widget_btn_today,
            R.id.widget_btn_next,
            R.id.widget_btn_add,
        )
        for (btnId in headerButtons) {
            rootViews.setInt(btnId, "setBackgroundResource", pillRes)
            setThemedBgTint(rootViews, btnId, day.accentSoft, night.accentSoft)
        }
        setThemedTextColor(rootViews, R.id.widget_btn_prev, day.textSecondary, night.textSecondary, active.textSecondary)
        setThemedTextColor(rootViews, R.id.widget_btn_next, day.textSecondary, night.textSecondary, active.textSecondary)
        setThemedTextColor(rootViews, R.id.widget_btn_today, day.accent, night.accent, active.accent)
        setThemedTextColor(rootViews, R.id.widget_btn_add, day.accent, night.accent, active.accent)

        val weekIds = intArrayOf(
            R.id.widget_week_0,
            R.id.widget_week_1,
            R.id.widget_week_2,
            R.id.widget_week_3,
            R.id.widget_week_4,
            R.id.widget_week_5,
            R.id.widget_week_6,
        )
        for (wIdx in weekIds.indices) {
            if (wIdx >= 5) {
                setThemedTextColor(rootViews, weekIds[wIdx], day.festivalColor, night.festivalColor, active.festivalColor)
            } else {
                setThemedTextColor(rootViews, weekIds[wIdx], day.textMuted, night.textMuted, active.textMuted)
            }
        }
    }

    private fun renderCalendar(
        context: Context,
        rootViews: RemoteViews,
        payload: JSONObject,
        palette: ResolvedWidgetPalette,
        todayDateStr: String,
    ) {
        val title = payload.optString("title", "刻答日历")
        rootViews.setTextViewText(R.id.widget_title, title)
        applyWidgetChrome(rootViews, palette)

        val day = palette.day
        val night = palette.night
        val active = palette.active
        val pillRes = pillDrawableFor(palette)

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
                // 实时按设备当前日期判定 isToday，跨天不开 App 也能精准挪动今日高亮圈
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
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        setThemedBgTint(cellView, R.id.cell_day, day.accent, night.accent)
                        setThemedTextColor(cellView, R.id.cell_day, day.onAccent, night.onAccent, active.onAccent)
                    } else {
                        // Android 7-11 (API 24-30) 圆底固定为 #2563EB，文字固定纯白以保证 >5:1 对比度
                        cellView.setTextColor(R.id.cell_day, Color.WHITE)
                    }
                } else {
                    cellView.setInt(R.id.cell_day, "setBackgroundResource", 0)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        cellView.setColorStateList(R.id.cell_day, "setBackgroundTintList", null)
                    }
                    fun pickDayColor(s: WidgetColorSet): Int = when {
                        !inCurrentMonth -> withAlpha(s.textMuted, 150)
                        isWeekend -> s.textSecondary
                        else -> s.textPrimary
                    }
                    setThemedTextColor(
                        cellView,
                        R.id.cell_day,
                        pickDayColor(day),
                        pickDayColor(night),
                        pickDayColor(active),
                    )
                }

                // 中国大陆法定节假日「休/班」角标
                if (badge == "off" || badge == "work") {
                    cellView.setViewVisibility(R.id.cell_badge, View.VISIBLE)
                    cellView.setTextViewText(R.id.cell_badge, if (badge == "off") "休" else "班")
                    fun pickBadgeColor(s: WidgetColorSet): Int {
                        val raw = if (badge == "off") s.holidayOffColor else s.holidayWorkColor
                        return if (inCurrentMonth) raw else withAlpha(raw, 150)
                    }
                    setThemedTextColor(
                        cellView,
                        R.id.cell_badge,
                        pickBadgeColor(day),
                        pickBadgeColor(night),
                        pickBadgeColor(active),
                    )
                } else {
                    cellView.setViewVisibility(R.id.cell_badge, View.GONE)
                }

                // 副标签：节日 > 节气 > 农历（消费主题导出配色 Token）
                cellView.setTextViewText(R.id.cell_sub, subLabel)
                fun pickSubColor(s: WidgetColorSet): Int {
                    val raw = when (subLabelType) {
                        "festival" -> s.festivalColor
                        "solar_term" -> s.accent
                        else -> s.textMuted
                    }
                    return if (inCurrentMonth) raw else withAlpha(raw, 145)
                }
                setThemedTextColor(
                    cellView,
                    R.id.cell_sub,
                    pickSubColor(day),
                    pickSubColor(night),
                    pickSubColor(active),
                )

                // 非每日提醒标签（最多展示 1 条文字 + 超出显示 +N），底板采用中性次级表面 pillBg 以兼容全色系分类字色
                if (reminders.length() > 0) {
                    val first = reminders.getJSONObject(0)
                    val rTitle = first.optString("title", "")
                    val rKind = first.optString("kind", "todo")
                    fun pickReminderColor(s: WidgetColorSet): Int = when (rKind) {
                        "birthday" -> s.birthdayColor
                        "anniversary_countdown" -> s.anniversaryColor
                        "anniversary_cumulative" -> s.cumulativeColor
                        else -> s.todoColor
                    }
                    cellView.setViewVisibility(R.id.cell_reminder_1, View.VISIBLE)
                    cellView.setInt(R.id.cell_reminder_1, "setBackgroundResource", pillRes)
                    setThemedBgTint(cellView, R.id.cell_reminder_1, day.pillBg, night.pillBg)
                    cellView.setTextViewText(R.id.cell_reminder_1, rTitle)
                    setThemedTextColor(
                        cellView,
                        R.id.cell_reminder_1,
                        pickReminderColor(day),
                        pickReminderColor(night),
                        pickReminderColor(active),
                    )

                    if (reminders.length() > 1) {
                        cellView.setViewVisibility(R.id.cell_reminder_more, View.VISIBLE)
                        setThemedTextColor(
                            cellView,
                            R.id.cell_reminder_more,
                            day.textSecondary,
                            night.textSecondary,
                            active.textSecondary,
                        )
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

    private fun Int.toHexRgb(): String {
        return String.format(Locale.US, "#%08X", this)
    }
}
