package com.kedado.kedado_mobile

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.Executors

class MainActivity : FlutterActivity() {
    companion object {
        private const val THEME_CHANNEL = "com.kedado.kedado_mobile/theme"
        private const val REMINDER_CHANNEL = "com.kedado.kedado_mobile/reminders"
        private const val NATIVE_EVENTS_CHANNEL = "com.kedado.kedado_mobile/native_events"
        private const val FALLBACK_VERSION = "0.1.2"
        private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")

        @Volatile
        private var activeNativeEventsChannel: MethodChannel? = null
        private val mainHandler = Handler(Looper.getMainLooper())

        fun notifyNativeDataChanged() {
            val channel = activeNativeEventsChannel ?: return
            mainHandler.post {
                try {
                    channel.invokeMethod("onNativeDataChanged", null)
                } catch (_: Exception) {
                }
            }
        }
    }

    private val hashExecutor = Executors.newSingleThreadExecutor()
    private var nativeEventsChannel: MethodChannel? = null

    override fun onDestroy() {
        if (activeNativeEventsChannel === nativeEventsChannel) {
            activeNativeEventsChannel = null
        }
        nativeEventsChannel = null
        hashExecutor.shutdown()
        super.onDestroy()
    }

    private fun resolveSafeUpdateApk(rawPath: String?): File? {
        if (rawPath.isNullOrBlank()) return null
        return try {
            val updatesRoot = File(cacheDir, "updates").canonicalFile
            val target = File(rawPath).canonicalFile
            val rootPath = updatesRoot.path
            val targetPath = target.path
            val insideUpdates = targetPath.startsWith(rootPath + File.separator)
            if (!insideUpdates || !target.isFile || !target.name.endsWith(".apk", ignoreCase = true)) {
                null
            } else {
                target
            }
        } catch (_: IOException) {
            null
        } catch (_: SecurityException) {
            null
        }
    }

    private fun isAllowedOfficialUrl(rawUrl: String): Boolean {
        if (rawUrl.isBlank() ||
            rawUrl.contains("..") ||
            rawUrl.contains('\\') ||
            rawUrl.any { it.isISOControl() || it.isWhitespace() }
        ) {
            return false
        }
        val parsed = Uri.parse(rawUrl)
        val segments = parsed.pathSegments?.filter { it.isNotEmpty() } ?: emptyList()
        return parsed.scheme.equals("https", ignoreCase = true) &&
            parsed.host.equals("github.com", ignoreCase = true) &&
            parsed.userInfo.isNullOrEmpty() &&
            parsed.port == -1 &&
            segments.size >= 2 &&
            segments[0] == "KAWAKO-in-GAYHUB" &&
            segments[1] == "KedaDo" &&
            segments.none { it == "." || it == ".." }
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        val channel = MethodChannel(
            flutterEngine.dartExecutor.binaryMessenger,
            NATIVE_EVENTS_CHANNEL,
        )
        nativeEventsChannel = channel
        activeNativeEventsChannel = channel
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, REMINDER_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "scheduleAlarm" -> {
                        val id = (call.argument<Number>("id"))?.toInt() ?: 0
                        val triggerMs = (call.argument<Number>("triggerMs"))?.toLong() ?: 0L
                        if (id <= 0 || triggerMs <= 0L) {
                            result.error("INVALID_ALARM", "Invalid alarm id or triggerMs", null)
                        } else {
                            val alarm = NativeReminderAlarm(
                                id = id,
                                stableKey = call.argument<String>("stableKey") ?: "",
                                title = call.argument<String>("title") ?: "刻答清单提醒",
                                body = call.argument<String>("body") ?: "",
                                triggerMs = triggerMs,
                                eventDate = call.argument<String>("eventDate") ?: "",
                                sourceType = call.argument<String>("sourceType") ?: "",
                                sourceId = call.argument<String>("sourceId") ?: "",
                                itemTitle = call.argument<String>("itemTitle") ?: "",
                                baseTime = call.argument<String>("baseTime") ?: "",
                                isSnooze = false,
                            )
                            val usedExact = KedaDoReminderManager.scheduleAlarm(applicationContext, alarm)
                            result.success(usedExact)
                        }
                    }
                    "cancelAlarm" -> {
                        val id = (call.argument<Number>("id"))?.toInt() ?: 0
                        if (id > 0) {
                            KedaDoReminderManager.cancelAlarm(applicationContext, id)
                        }
                        result.success(null)
                    }
                    "cancelForItem" -> {
                        val sourceType = call.argument<String>("sourceType") ?: ""
                        val sourceId = call.argument<String>("sourceId") ?: ""
                        val completedTargetDate = call.argument<String>("completedTargetDate")
                            ?.takeIf { it.isNotBlank() }
                        if (sourceType.isNotBlank() && sourceId.isNotBlank()) {
                            KedaDoReminderManager.cancelAlarmsForCompletedItem(
                                applicationContext,
                                sourceType,
                                sourceId,
                                completedTargetDate,
                                backupForUndo = false,
                            )
                        }
                        result.success(null)
                    }
                    "getPendingAlarmIds" -> {
                        result.success(KedaDoReminderManager.getPendingRegularAlarmIds(applicationContext))
                    }
                    else -> result.notImplemented()
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, THEME_CHANNEL)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "getDynamicSeedColor" -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            try {
                                val seed = getColor(android.R.color.system_accent1_500)
                                result.success(seed)
                            } catch (_: Exception) {
                                result.success(null)
                            }
                        } else {
                            result.success(null)
                        }
                    }
                    "getAppVersion" -> {
                        try {
                            val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                packageManager.getPackageInfo(
                                    packageName,
                                    android.content.pm.PackageManager.PackageInfoFlags.of(0),
                                )
                            } else {
                                @Suppress("DEPRECATION")
                                packageManager.getPackageInfo(packageName, 0)
                            }
                            result.success(pkgInfo.versionName ?: FALLBACK_VERSION)
                        } catch (_: Exception) {
                            result.success(FALLBACK_VERSION)
                        }
                    }
                    "openUrl" -> {
                        val rawUrl = call.argument<String>("url") ?: ""
                        if (isAllowedOfficialUrl(rawUrl)) {
                            try {
                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)).apply {
                                    addCategory(Intent.CATEGORY_BROWSABLE)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(intent)
                                result.success(true)
                            } catch (e: Exception) {
                                result.error("OPEN_URL_FAILED", e.message, null)
                            }
                        } else {
                            result.error("INVALID_URL", "仅允许打开刻答清单 GitHub 官方页面", null)
                        }
                    }
                    "verifyFileSha256" -> {
                        val file = resolveSafeUpdateApk(call.argument<String>("path"))
                        val expected = call.argument<String>("expected")?.trim()?.lowercase() ?: ""
                        if (file == null || !SHA256_REGEX.matches(expected)) {
                            result.error("INVALID_APK", "安装包路径或校验值无效", null)
                        } else {
                            hashExecutor.execute {
                                try {
                                    val actual = sha256Hex(file)
                                    runOnUiThread { result.success(actual == expected) }
                                } catch (e: Exception) {
                                    runOnUiThread { result.error("HASH_FAILED", e.message, null) }
                                }
                            }
                        }
                    }
                    "installApk" -> {
                        val file = resolveSafeUpdateApk(call.argument<String>("path"))
                        if (file == null) {
                            result.error("INVALID_APK", "找不到已下载的安装包文件", null)
                        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                            !packageManager.canRequestPackageInstalls()
                        ) {
                            try {
                                val permIntent = Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:$packageName"),
                                ).apply {
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(permIntent)
                                result.success("needs_permission")
                            } catch (e: Exception) {
                                result.error("PERMISSION_SETTINGS_FAILED", e.message, null)
                            }
                        } else {
                            try {
                                val contentUri = FileProvider.getUriForFile(
                                    this,
                                    "$packageName.fileprovider",
                                    file,
                                )
                                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                                    setDataAndType(
                                        contentUri,
                                        "application/vnd.android.package-archive",
                                    )
                                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                }
                                startActivity(installIntent)
                                result.success("launched")
                            } catch (e: Exception) {
                                result.error("INSTALL_APK_FAILED", e.message, null)
                            }
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }
}
