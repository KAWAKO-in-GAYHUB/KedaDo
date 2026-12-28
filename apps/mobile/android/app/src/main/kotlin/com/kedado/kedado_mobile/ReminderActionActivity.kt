package com.kedado.kedado_mobile

import android.app.Activity
import android.app.DatePickerDialog
import android.app.Dialog
import android.app.TimePickerDialog
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/**
 * 通知栏点击触发的轻量悬浮弹窗 Activity：
 * - 独立 taskAffinity + excludeFromRecents + 透明窗口背景，点击通知不会进入或拉起主 App；
 * - 提供「稍后提醒」与「完成」操作；
 * - 点击「稍后提醒」后可选择：15min / 30min / 1h / 3h / 明天（原提醒时间，无则 09:00）/ 自定义；
 * - 处理多通知连续点击、自定义选择器跨午夜边界、返回键分级退出与深浅色主题联动。
 */
class ReminderActionActivity : Activity() {

    private var notifId: Int = 0
    private var sourceType: String = ""
    private var sourceId: String = ""
    private var itemTitle: String = ""
    private var eventDate: String = ""
    private var baseTime: String = ""
    private var notifTitle: String = ""
    private var notifBody: String = ""
    private var activePickerDialog: Dialog? = null

    private lateinit var mainActions: LinearLayout
    private lateinit var snoozePanel: LinearLayout
    private lateinit var badgeView: TextView
    private lateinit var titleView: TextView
    private lateinit var bodyView: TextView
    private lateinit var tomorrowBtn: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_reminder_action)

        mainActions = findViewById(R.id.reminder_main_actions)
        snoozePanel = findViewById(R.id.reminder_snooze_panel)
        badgeView = findViewById(R.id.reminder_badge)
        titleView = findViewById(R.id.reminder_item_title)
        bodyView = findViewById(R.id.reminder_item_body)
        tomorrowBtn = findViewById(R.id.snooze_tomorrow)

        applyThemeStyling()
        bindClicks()
        bindIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyThemeStyling()
        bindIntent(intent)
    }

    override fun onDestroy() {
        dismissActivePicker()
        super.onDestroy()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (snoozePanel.visibility == View.VISIBLE) {
            showMainActions()
            return
        }
        @Suppress("DEPRECATION")
        super.onBackPressed()
    }

    private fun dismissActivePicker() {
        try {
            activePickerDialog?.dismiss()
        } catch (_: Exception) {
        }
        activePickerDialog = null
    }

    private fun bindIntent(intent: Intent) {
        dismissActivePicker()

        notifId = intent.getIntExtra(KedaDoReminderManager.EXTRA_NOTIF_ID, 0)
        sourceType = intent.getStringExtra(KedaDoReminderManager.EXTRA_SOURCE_TYPE) ?: ""
        sourceId = intent.getStringExtra(KedaDoReminderManager.EXTRA_SOURCE_ID) ?: ""
        itemTitle = intent.getStringExtra(KedaDoReminderManager.EXTRA_ITEM_TITLE)
            ?.takeIf { it.isNotBlank() }
            ?: intent.getStringExtra(KedaDoReminderManager.EXTRA_TITLE)
            ?: "刻答清单提醒"
        eventDate = intent.getStringExtra(KedaDoReminderManager.EXTRA_EVENT_DATE) ?: ""
        baseTime = intent.getStringExtra(KedaDoReminderManager.EXTRA_BASE_TIME) ?: ""
        notifTitle = intent.getStringExtra(KedaDoReminderManager.EXTRA_TITLE) ?: itemTitle
        notifBody = intent.getStringExtra(KedaDoReminderManager.EXTRA_BODY) ?: ""

        badgeView.text = if (sourceType == "daily_task") "每日清单提醒" else "待办提醒"
        titleView.text = itemTitle
        bodyView.text = notifBody
        bodyView.visibility = if (notifBody.isBlank()) View.GONE else View.VISIBLE

        val (tmrHour, tmrMinute) = resolveTomorrowClock(baseTime)
        tomorrowBtn.text = String.format(Locale.US, "明天 %02d:%02d", tmrHour, tmrMinute)

        showMainActions()
    }

    private fun applyThemeStyling() {
        val colors = KedaDoWidgetPalette.resolve(this).active
        val density = resources.displayMetrics.density
        fun dp(v: Float) = v * density

        val card = findViewById<LinearLayout>(R.id.reminder_dialog_card)
        card.background = GradientDrawable().apply {
            setColor(colors.bg)
            setStroke(dp(1f).toInt().coerceAtLeast(1), colors.border)
            cornerRadius = dp(18f)
        }

        badgeView.background = GradientDrawable().apply {
            setColor(colors.accentSoft)
            cornerRadius = dp(999f)
        }
        badgeView.setTextColor(colors.accent)

        findViewById<TextView>(R.id.reminder_btn_close).setTextColor(colors.textMuted)
        titleView.setTextColor(colors.textPrimary)
        bodyView.setTextColor(colors.textSecondary)

        val snoozeBtn = findViewById<TextView>(R.id.reminder_btn_snooze)
        snoozeBtn.background = GradientDrawable().apply {
            setColor(colors.pillBg)
            setStroke(dp(1f).toInt().coerceAtLeast(1), colors.border)
            cornerRadius = dp(12f)
        }
        snoozeBtn.setTextColor(colors.textPrimary)

        val completeBtn = findViewById<TextView>(R.id.reminder_btn_complete)
        completeBtn.background = GradientDrawable().apply {
            setColor(colors.accent)
            cornerRadius = dp(12f)
        }
        completeBtn.setTextColor(colors.onAccent)

        findViewById<TextView>(R.id.reminder_btn_back).setTextColor(colors.accent)
        findViewById<TextView>(R.id.reminder_snooze_heading).setTextColor(colors.textSecondary)

        val snoozeButtons = intArrayOf(
            R.id.snooze_15m,
            R.id.snooze_30m,
            R.id.snooze_1h,
            R.id.snooze_3h,
            R.id.snooze_tomorrow,
            R.id.snooze_custom,
        )
        for (btnId in snoozeButtons) {
            val btn = findViewById<TextView>(btnId)
            btn.background = GradientDrawable().apply {
                setColor(colors.pillBg)
                setStroke(dp(1f).toInt().coerceAtLeast(1), colors.border)
                cornerRadius = dp(10f)
            }
            btn.setTextColor(if (btnId == R.id.snooze_custom) colors.accent else colors.textPrimary)
        }
    }

    private fun bindClicks() {
        findViewById<View>(R.id.reminder_dialog_scrim).setOnClickListener { finish() }
        findViewById<View>(R.id.reminder_btn_close).setOnClickListener { finish() }

        findViewById<View>(R.id.reminder_btn_snooze).setOnClickListener {
            showSnoozePanel()
        }
        findViewById<View>(R.id.reminder_btn_back).setOnClickListener {
            showMainActions()
        }

        findViewById<View>(R.id.reminder_btn_complete).setOnClickListener {
            handleComplete()
        }

        findViewById<View>(R.id.snooze_15m).setOnClickListener {
            confirmSnooze(System.currentTimeMillis() + 15 * 60_000L)
        }
        findViewById<View>(R.id.snooze_30m).setOnClickListener {
            confirmSnooze(System.currentTimeMillis() + 30 * 60_000L)
        }
        findViewById<View>(R.id.snooze_1h).setOnClickListener {
            confirmSnooze(System.currentTimeMillis() + 60 * 60_000L)
        }
        findViewById<View>(R.id.snooze_3h).setOnClickListener {
            confirmSnooze(System.currentTimeMillis() + 180 * 60_000L)
        }
        tomorrowBtn.setOnClickListener {
            confirmSnooze(computeTomorrowTriggerMs(baseTime))
        }
        findViewById<View>(R.id.snooze_custom).setOnClickListener {
            openCustomDateTimePicker()
        }
    }

    private fun showMainActions() {
        mainActions.visibility = View.VISIBLE
        snoozePanel.visibility = View.GONE
    }

    private fun showSnoozePanel() {
        mainActions.visibility = View.GONE
        snoozePanel.visibility = View.VISIBLE
    }

    private fun handleComplete() {
        val outcome = KedaDoLocalStore.completeItemFromReminder(this, sourceType, sourceId)
        if (outcome.shouldCancelNotif) {
            KedaDoReminderManager.cancelNotification(this, notifId)
        }
        if (outcome.changed) {
            KedaDoReminderManager.cancelAlarmsForCompletedItem(
                this,
                sourceType,
                sourceId,
                outcome.completedTargetDate,
            )
            KedaDoTodayWidgetProvider.refreshAll(this)
            if (sourceType == "todo") {
                KedaDoCalendarWidgetProvider.refreshAll(this)
            }
            MainActivity.notifyNativeDataChanged()
        }
        Toast.makeText(this, outcome.message, Toast.LENGTH_SHORT).show()
        finish()
    }

    private fun confirmSnooze(triggerAtMs: Long) {
        val now = System.currentTimeMillis()
        if (triggerAtMs <= now + 5_000L) {
            Toast.makeText(this, "请选择晚于当前时间的提醒时间", Toast.LENGTH_SHORT).show()
            return
        }
        KedaDoReminderManager.scheduleSnooze(
            context = this,
            sourceType = sourceType,
            sourceId = sourceId,
            itemTitle = itemTitle,
            eventDate = eventDate,
            baseTime = baseTime,
            notifTitle = notifTitle,
            triggerAtMs = triggerAtMs,
        )
        KedaDoReminderManager.cancelNotification(this, notifId)

        val todayFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        val sameDay = todayFmt.format(Date(now)) == todayFmt.format(Date(triggerAtMs))
        val targetLabel = SimpleDateFormat(
            if (sameDay) "HH:mm" else "MM-dd HH:mm",
            Locale.getDefault(),
        ).format(Date(triggerAtMs))
        Toast.makeText(this, "已推迟至 $targetLabel 提醒", Toast.LENGTH_SHORT).show()
        finish()
    }

    private fun openCustomDateTimePicker() {
        dismissActivePicker()

        val isDark = KedaDoWidgetPalette.resolve(this).active.isDark
        val dialogTheme = if (isDark) {
            android.R.style.Theme_DeviceDefault_Dialog_Alert
        } else {
            android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
        }

        val nowCal = Calendar.getInstance()
        val todayStart = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val defaultCal = Calendar.getInstance().apply {
            add(Calendar.HOUR_OF_DAY, 1)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }

        val dateDialog = DatePickerDialog(
            this,
            dialogTheme,
            { _, year, month, dayOfMonth ->
                val isTodaySelected = year == nowCal.get(Calendar.YEAR) &&
                    month == nowCal.get(Calendar.MONTH) &&
                    dayOfMonth == nowCal.get(Calendar.DAY_OF_MONTH)

                val (initHour, initMinute) = if (isTodaySelected) {
                    val plus15 = Calendar.getInstance().apply {
                        add(Calendar.MINUTE, 15)
                    }
                    if (plus15.get(Calendar.DAY_OF_YEAR) != nowCal.get(Calendar.DAY_OF_YEAR)) {
                        23 to 59
                    } else {
                        plus15.get(Calendar.HOUR_OF_DAY) to plus15.get(Calendar.MINUTE)
                    }
                } else {
                    resolveTomorrowClock(baseTime)
                }

                val timeDialog = TimePickerDialog(
                    this,
                    dialogTheme,
                    { _, hourOfDay, minute ->
                        val chosen = Calendar.getInstance().apply {
                            set(Calendar.YEAR, year)
                            set(Calendar.MONTH, month)
                            set(Calendar.DAY_OF_MONTH, dayOfMonth)
                            set(Calendar.HOUR_OF_DAY, hourOfDay)
                            set(Calendar.MINUTE, minute)
                            set(Calendar.SECOND, 0)
                            set(Calendar.MILLISECOND, 0)
                        }
                        confirmSnooze(chosen.timeInMillis)
                    },
                    initHour,
                    initMinute,
                    true,
                )
                activePickerDialog = timeDialog
                timeDialog.show()
            },
            defaultCal.get(Calendar.YEAR),
            defaultCal.get(Calendar.MONTH),
            defaultCal.get(Calendar.DAY_OF_MONTH),
        )
        dateDialog.datePicker.minDate = todayStart.timeInMillis
        activePickerDialog = dateDialog
        dateDialog.show()
    }

    private fun resolveTomorrowClock(rawBaseTime: String): Pair<Int, Int> {
        val match = Regex("^([01]\\d|2[0-3]):([0-5]\\d)$").matchEntire(rawBaseTime.trim())
        if (match != null) {
            return match.groupValues[1].toInt() to match.groupValues[2].toInt()
        }
        return 9 to 0
    }

    private fun computeTomorrowTriggerMs(rawBaseTime: String): Long {
        val (hour, minute) = resolveTomorrowClock(rawBaseTime)
        val cal = Calendar.getInstance().apply {
            add(Calendar.DAY_OF_YEAR, 1)
            set(Calendar.HOUR_OF_DAY, hour)
            set(Calendar.MINUTE, minute)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        return cal.timeInMillis
    }
}
