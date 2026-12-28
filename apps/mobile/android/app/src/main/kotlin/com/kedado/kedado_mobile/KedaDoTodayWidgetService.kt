package com.kedado.kedado_mobile

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Paint
import android.os.Build
import android.widget.RemoteViews
import android.widget.RemoteViewsService

class KedaDoTodayWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        return TodayRemoteViewsFactory(applicationContext)
    }
}

private class TodayRemoteViewsFactory(
    private val context: Context,
) : RemoteViewsService.RemoteViewsFactory {

    private var items: List<NativeTodayItem> = emptyList()
    private var palette: ResolvedKedaDoPalette = KedaDoWidgetPalette.resolve(context)

    override fun onCreate() {
        reload()
    }

    override fun onDataSetChanged() {
        reload()
    }

    private fun reload() {
        palette = KedaDoWidgetPalette.resolve(context)
        items = KedaDoLocalStore.loadTodayItems(context).second
    }

    override fun onDestroy() {
        items = emptyList()
    }

    override fun getCount(): Int = items.size

    override fun getViewAt(position: Int): RemoteViews {
        val item = items.getOrNull(position)
            ?: return RemoteViews(context.packageName, R.layout.widget_today_item)

        val views = RemoteViews(context.packageName, R.layout.widget_today_item)
        val day = palette.day
        val night = palette.night
        val active = palette.active

        // 行背景（跟随主题次级表面）
        views.setInt(
            R.id.today_item_root,
            "setBackgroundResource",
            KedaDoWidgetPalette.pillDrawableFor(palette),
        )
        KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_item_root, day.pillBg, night.pillBg)

        // 勾选框视觉
        if (item.done) {
            views.setInt(R.id.today_item_check, "setBackgroundResource", R.drawable.widget_checkbox_checked)
            views.setTextViewText(R.id.today_item_check, "✓")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_item_check, day.accent, night.accent)
                KedaDoWidgetPalette.setThemedTextColor(
                    views,
                    R.id.today_item_check,
                    day.onAccent,
                    night.onAccent,
                    active.onAccent,
                )
            } else {
                views.setTextColor(R.id.today_item_check, Color.WHITE)
            }
        } else {
            views.setInt(R.id.today_item_check, "setBackgroundResource", R.drawable.widget_checkbox_unchecked)
            views.setTextViewText(R.id.today_item_check, "")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val borderDay = if (item.isOverdue) day.overdueColor else day.textMuted
                val borderNight = if (item.isOverdue) night.overdueColor else night.textMuted
                KedaDoWidgetPalette.setThemedBgTint(views, R.id.today_item_check, borderDay, borderNight)
            }
        }

        // 标题与删除线
        views.setTextViewText(R.id.today_item_title, item.title)
        views.setInt(
            R.id.today_item_title,
            "setPaintFlags",
            if (item.done) {
                Paint.ANTI_ALIAS_FLAG or Paint.STRIKE_THRU_TEXT_FLAG
            } else {
                Paint.ANTI_ALIAS_FLAG
            },
        )
        if (item.done) {
            KedaDoWidgetPalette.setThemedTextColor(
                views,
                R.id.today_item_title,
                day.textMuted,
                night.textMuted,
                active.textMuted,
            )
        } else {
            KedaDoWidgetPalette.setThemedTextColor(
                views,
                R.id.today_item_title,
                day.textPrimary,
                night.textPrimary,
                active.textPrimary,
            )
        }

        // 右侧时间/状态标签
        views.setTextViewText(R.id.today_item_meta, item.label)
        val metaDay = when {
            item.done -> day.textMuted
            item.isOverdue -> day.overdueColor
            item.kind == "todos" -> day.todoColor
            else -> day.textSecondary
        }
        val metaNight = when {
            item.done -> night.textMuted
            item.isOverdue -> night.overdueColor
            item.kind == "todos" -> night.todoColor
            else -> night.textSecondary
        }
        val metaActive = when {
            item.done -> active.textMuted
            item.isOverdue -> active.overdueColor
            item.kind == "todos" -> active.todoColor
            else -> active.textSecondary
        }
        KedaDoWidgetPalette.setThemedTextColor(views, R.id.today_item_meta, metaDay, metaNight, metaActive)

        // 点击勾选热区 -> 原地完成/撤销（不打开 App）
        val toggleFill = Intent().apply {
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_ACTION, KedaDoTodayWidgetProvider.ITEM_ACTION_TOGGLE)
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_KIND, item.kind)
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_ID, item.id)
        }
        views.setOnClickFillInIntent(R.id.today_item_check_wrap, toggleFill)

        // 点击正文 -> 打开 App 对应标签页
        val openFill = Intent().apply {
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_ACTION, KedaDoTodayWidgetProvider.ITEM_ACTION_OPEN)
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_KIND, item.kind)
            putExtra(KedaDoTodayWidgetProvider.EXTRA_ITEM_ID, item.id)
        }
        views.setOnClickFillInIntent(R.id.today_item_body, openFill)

        return views
    }

    override fun getLoadingView(): RemoteViews? = null

    override fun getViewTypeCount(): Int = 1

    override fun getItemId(position: Int): Long {
        val item = items.getOrNull(position) ?: return position.toLong()
        return "${item.kind}:${item.id}".hashCode().toLong()
    }

    override fun hasStableIds(): Boolean = true
}
