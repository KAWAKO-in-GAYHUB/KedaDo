package com.kedado.kedado_mobile

import android.content.Context
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.widget.RemoteViews
import es.antonborri.home_widget.HomeWidgetPlugin
import org.json.JSONObject
import java.util.Locale

data class KedaDoColorSet(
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
    val overdueColor: Int,
)

data class ResolvedKedaDoPalette(
    val followSystem: Boolean,
    val day: KedaDoColorSet,
    val night: KedaDoColorSet,
    val active: KedaDoColorSet,
)

object KedaDoWidgetPalette {
    const val KEY_WIDGET_THEME = "kedado_widget_theme_json"

    fun isSystemNightMode(context: Context): Boolean {
        val uiMode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        return uiMode == Configuration.UI_MODE_NIGHT_YES
    }

    fun resolve(context: Context, prefs: SharedPreferences? = null): ResolvedKedaDoPalette {
        val data = prefs ?: HomeWidgetPlugin.getData(context)
        val themeRaw = data.getString(KEY_WIDGET_THEME, null)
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
        val lightObj = themeObj?.optJSONObject("lightColors")
        val darkObj = themeObj?.optJSONObject("darkColors")
        val nightNow = isSystemNightMode(context)

        if (mode != null && (lightObj != null || darkObj != null)) {
            val lightSet = parseColorSet(lightObj, defaultDark = false)
            val darkSet = parseColorSet(darkObj, defaultDark = true)
            return when (mode) {
                "system" -> ResolvedKedaDoPalette(
                    followSystem = true,
                    day = lightSet,
                    night = darkSet,
                    active = if (nightNow) darkSet else lightSet,
                )
                "dark" -> ResolvedKedaDoPalette(
                    followSystem = false,
                    day = darkSet,
                    night = darkSet,
                    active = darkSet,
                )
                else -> ResolvedKedaDoPalette(
                    followSystem = false,
                    day = lightSet,
                    night = lightSet,
                    active = lightSet,
                )
            }
        }

        val defaultLight = parseColorSet(null, defaultDark = false)
        val defaultDark = parseColorSet(null, defaultDark = true)
        return ResolvedKedaDoPalette(
            followSystem = true,
            day = defaultLight,
            night = defaultDark,
            active = if (nightNow) defaultDark else defaultLight,
        )
    }

    fun setThemedTextColor(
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

    fun setThemedBgTint(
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

    fun borderDrawableFor(palette: ResolvedKedaDoPalette): Int =
        if (palette.active.isDark) R.drawable.widget_bg_dark else R.drawable.widget_bg

    fun innerDrawableFor(palette: ResolvedKedaDoPalette): Int =
        if (palette.active.isDark) R.drawable.widget_inner_bg_dark else R.drawable.widget_inner_bg

    fun pillDrawableFor(palette: ResolvedKedaDoPalette): Int =
        if (palette.active.isDark) R.drawable.widget_pill_bg_dark else R.drawable.widget_pill_bg

    private fun parseColorSet(colors: JSONObject?, defaultDark: Boolean): KedaDoColorSet {
        val isDark = if (colors != null && colors.has("isDark")) {
            colors.optString("isDark", "false") == "true"
        } else {
            defaultDark
        }
        val accent = parseColor(colors, "accent", if (isDark) "#60A5FA" else "#2563EB")
        val overdueFallback = if (isDark) "#F87171" else "#C81E1E"
        val overdueColor = if (colors != null && colors.has("overdueColor")) {
            parseColor(colors, "overdueColor", overdueFallback)
        } else {
            parseColor(colors, "festivalColor", overdueFallback)
        }
        return KedaDoColorSet(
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
            todoColor = parseColor(colors, "todoColor", String.format(Locale.US, "#%08X", accent)),
            overdueColor = overdueColor,
        )
    }

    private fun parseColor(colors: JSONObject?, key: String, fallback: String): Int {
        val raw = colors?.optString(key, fallback) ?: fallback
        return try {
            Color.parseColor(raw)
        } catch (_: Exception) {
            Color.parseColor(fallback)
        }
    }
}
