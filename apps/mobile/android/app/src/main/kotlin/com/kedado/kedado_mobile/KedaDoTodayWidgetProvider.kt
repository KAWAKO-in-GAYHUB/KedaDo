package com.kedado.kedado_mobile

import android.app.ActivityOptions
import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import es.antonborri.home_widget.HomeWidgetLaunchIntent
import es.antonborri.home_widget.HomeWidgetPlugin
import es.antonborri.home_widget.HomeWidgetProvider
import java.util.Calendar

/**
 * 刻答清单（KedaDo）Android 桌面「今日待办」小组件：
 * - 汇总「每日清单」（已逾期 / 今日待完成 / 今日已完成）与「待办事项」（今日到期）并按时间（日、时、分）升序排列；
 * - 支持在小组件上直接点击勾选框完成或撤销，无需打开主 App；
 * - 完成操作直接写入 kedado_local.db（遵循 is_dirty / local_rev / updated_at 同步协议），
 *   并即时联动刷新月历小组件及存活中的 Flutter AppStore。
 */
class KedaDoTodayWidgetProvider : HomeWidgetProvider() {

    companion object {
        const val ACTION_ITEM_CLICK = "com.kedado.kedado_mobile.TODAY_WIDGET_ITEM_CLICK"
        const val ACTION_MIDNIGHT_REFRESH = "com.kedado.kedado_mobile.TODAY_WIDGET_MIDNIGHT_REFRESH"

        const val EXTRA_ITEM_ACTION = "item_action"
        const val EXTRA_ITEM_KIND = "item_kind"
        const val EXTRA_ITEM_ID = "item_id"

        const val ITEM_ACTION_TOGGLE = "toggle"
        const val ITEM_ACTION_OPEN = "open"

        fun refreshAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(
                ComponentName(context, KedaDoTodayWidgetProvider::class.java),
            )
            if (ids.isEmpty()) return
            val prefs = HomeWidgetPlugin.getData(context)
            updateWidgets(context, manager, ids, prefs)
        }

        private fun updateWidgets(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetIds: IntArray,
            widgetData: SharedPreferences,
        ) {
            scheduleNextRolloverRefresh(context)

            val (today, items) = KedaDoLocalStore.loadTodayItems(context)
            val remaining = items.count { !it.done }
            val palette = KedaDoWidgetPalette.resolve(context, widgetData)
            val day = palette.day
            val night = palette.night
            val active = palette.active
            val shortDate = if (today.length >= 10) today.substring(5) else today

            for (widgetId in appWidgetIds) {
                val views = RemoteViews(context.packageName, R.layout.widget_today_list)

                views.setInt(
                    R.id.today_widget_border,
                    "setBackgroundResource",
                    KedaDoWidgetPalette.borderDrawableFor(palette),
                )
                views.setInt(
                    R.id.today_widget_root,
                    "setBackgroundResource",
                    KedaDoWidgetPalette.innerDrawableFor(palette),
                )
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_widget_border, day.border, night.border)
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_widget_root, day.bg, night.bg)

                views.setTextViewText(R.id.today_widget_title, "今日待办 · $shortDate")
                KedaDoWidgetPalette.setThemedTextColor(
                    views,
                    R.id.today_widget_title,
                    day.textPrimary,
                    night.textPrimary,
                    active.textPrimary,
                )

                val remainingText = if (items.isEmpty()) {
                    "暂无安排"
                } else if (remaining == 0) {
                    "全部完成"
                } else {
                    "$remaining 项待完成"
                }
                views.setTextViewText(R.id.today_widget_remaining, remainingText)
                val pillRes = KedaDoWidgetPalette.pillDrawableFor(palette)
                views.setInt(R.id.today_widget_remaining, "setBackgroundResource", pillRes)
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_widget_remaining, day.pillBg, night.pillBg)
                KedaDoWidgetPalette.setThemedTextColor(
                    views,
                    R.id.today_widget_remaining,
                    day.textSecondary,
                    night.textSecondary,
                    active.textSecondary,
                )

                views.setInt(R.id.today_widget_btn_add, "setBackgroundResource", pillRes)
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_widget_btn_add, day.accentSoft, night.accentSoft)
                KedaDoWidgetPalette.setThemedTextColor(
                    views,
                    R.id.today_widget_btn_add,
                    day.accent,
                    night.accent,
                    active.accent,
                )

                val openAppIntent = HomeWidgetLaunchIntent.getActivity(
                    context,
                    MainActivity::class.java,
                    Uri.parse("kedado://today"),
                )
                views.setOnClickPendingIntent(R.id.today_widget_title, openAppIntent)
                views.setOnClickPendingIntent(R.id.today_widget_remaining, openAppIntent)
                views.setOnClickPendingIntent(R.id.today_widget_empty, openAppIntent)

                val addIntent = HomeWidgetLaunchIntent.getActivity(
                    context,
                    MainActivity::class.java,
                    Uri.parse("kedado://quick-add?date=$today"),
                )
                views.setOnClickPendingIntent(R.id.today_widget_btn_add, addIntent)

                KedaDoWidgetPalette.setThemedTextColor(
                    views,
                    R.id.today_widget_empty,
                    day.textSecondary,
                    night.textSecondary,
                    active.textSecondary,
                )

                if (items.isEmpty()) {
                    views.setViewVisibility(R.id.today_widget_list, View.GONE)
                    views.setViewVisibility(R.id.today_widget_empty, View.VISIBLE)
                } else {
                    views.setViewVisibility(R.id.today_widget_list, View.VISIBLE)
                    views.setViewVisibility(R.id.today_widget_empty, View.GONE)
                }

                val serviceIntent = Intent(context, KedaDoTodayWidgetService::class.java).apply {
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
                    data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
                }
                @Suppress("DEPRECATION")
                views.setRemoteAdapter(R.id.today_widget_list, serviceIntent)
                views.setEmptyView(R.id.today_widget_list, R.id.today_widget_empty)

                val templateIntent = Intent(context, KedaDoTodayWidgetProvider::class.java).apply {
                    action = ACTION_ITEM_CLICK
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
                }
                val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
                } else {
                    PendingIntent.FLAG_UPDATE_CURRENT
                }
                val templatePendingIntent = PendingIntent.getBroadcast(
                    context,
                    8200 + (widgetId and 0x0FFF),
                    templateIntent,
                    flags,
                )
                views.setPendingIntentTemplate(R.id.today_widget_list, templatePendingIntent)

                appWidgetManager.updateAppWidget(widgetId, views)
            }
            @Suppress("DEPRECATION")
            appWidgetManager.notifyAppWidgetViewDataChanged(appWidgetIds, R.id.today_widget_list)
        }

        /** 按用户配置的每日换日时间（dayRolloverHour）调度下次跨天刷新 */
        private fun scheduleNextRolloverRefresh(context: Context) {
            try {
                val manager = AppWidgetManager.getInstance(context)
                val ids = manager.getAppWidgetIds(
                    ComponentName(context, KedaDoTodayWidgetProvider::class.java),
                )
                if (ids.isEmpty()) return

                val rolloverHour = KedaDoLocalStore.readDayRolloverHour(context)
                val nowMs = System.currentTimeMillis()
                val nextRollover = Calendar.getInstance().apply {
                    set(Calendar.HOUR_OF_DAY, rolloverHour)
                    set(Calendar.MINUTE, 0)
                    set(Calendar.SECOND, 5)
                    set(Calendar.MILLISECOND, 0)
                    if (timeInMillis <= nowMs) {
                        add(Calendar.DAY_OF_YEAR, 1)
                    }
                }
                val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                    ?: return
                val intent = Intent(context, KedaDoTodayWidgetProvider::class.java).apply {
                    action = ACTION_MIDNIGHT_REFRESH
                }
                val pi = PendingIntent.getBroadcast(
                    context,
                    8099,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC, nextRollover.timeInMillis, pi)
            } catch (_: Exception) {
            }
        }
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        try {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            val intent = Intent(context, KedaDoTodayWidgetProvider::class.java).apply {
                action = ACTION_MIDNIGHT_REFRESH
            }
            val pi = PendingIntent.getBroadcast(
                context,
                8099,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            alarmManager?.cancel(pi)
        } catch (_: Exception) {
        }
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        super.onAppWidgetOptionsChanged(context, appWidgetManager, appWidgetId, newOptions)
        val prefs = HomeWidgetPlugin.getData(context)
        updateWidgets(context, appWidgetManager, intArrayOf(appWidgetId), prefs)
    }

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
        widgetData: SharedPreferences,
    ) {
        updateWidgets(context, appWidgetManager, appWidgetIds, widgetData)
    }

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_ITEM_CLICK -> {
                val itemAction = intent.getStringExtra(EXTRA_ITEM_ACTION) ?: ITEM_ACTION_OPEN
                val kind = intent.getStringExtra(EXTRA_ITEM_KIND) ?: ""
                val id = intent.getStringExtra(EXTRA_ITEM_ID) ?: ""

                if (itemAction == ITEM_ACTION_TOGGLE && kind.isNotBlank() && id.isNotBlank()) {
                    val outcome = KedaDoLocalStore.toggleTodayItem(context, kind, id)
                    if (outcome.changed) {
                        val sourceType = if (kind == "dailyTasks") "daily_task" else "todo"
                        if (outcome.isCompleted) {
                            KedaDoReminderManager.cancelAlarmsForCompletedItem(
                                context,
                                sourceType,
                                id,
                                outcome.completedTargetDate,
                                backupForUndo = true,
                            )
                        } else {
                            KedaDoReminderManager.restoreCancelledAlarmsForItem(
                                context,
                                sourceType,
                                id,
                            )
                        }
                        refreshAll(context)
                        if (kind == "todos") {
                            KedaDoCalendarWidgetProvider.refreshAll(context)
                        }
                        MainActivity.notifyNativeDataChanged()
                    }
                } else {
                    launchMainAppFromWidget(
                        context,
                        if (kind == "todos") "kedado://todos" else "kedado://today",
                    )
                }
                return
            }

            Intent.ACTION_DATE_CHANGED,
            Intent.ACTION_TIME_CHANGED,
            Intent.ACTION_TIMEZONE_CHANGED,
            Intent.ACTION_BOOT_COMPLETED,
            ACTION_MIDNIGHT_REFRESH -> {
                refreshAll(context)
                return
            }
        }
        super.onReceive(context, intent)
    }

    private fun launchMainAppFromWidget(context: Context, uriStr: String) {
        try {
            val pi = HomeWidgetLaunchIntent.getActivity(
                context,
                MainActivity::class.java,
                Uri.parse(uriStr),
            )
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val opts = ActivityOptions.makeBasic()
                    .setPendingIntentBackgroundActivityStartMode(
                        ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED,
                    )
                    .toBundle()
                pi.send(context, 0, null, null, null, null, opts)
            } else {
                pi.send()
            }
        } catch (_: Exception) {
            try {
                val fallback = Intent(context, MainActivity::class.java).apply {
                    action = "es.antonborri.home_widget.action.LAUNCH"
                    data = Uri.parse(uriStr)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                }
                context.startActivity(fallback)
            } catch (_: Exception) {
            }
        }
    }
}
