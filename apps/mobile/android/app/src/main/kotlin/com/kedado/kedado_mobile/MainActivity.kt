package com.kedado.kedado_mobile

import android.content.Intent
import android.net.Uri
import android.os.Build
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    companion object {
        private const val THEME_CHANNEL = "com.kedado.kedado_mobile/theme"
        private const val ALLOWED_PREFIX = "https://github.com/KAWAKO-in-GAYHUB/KedaDo"
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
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
                            result.success(pkgInfo.versionName ?: "0.1.0")
                        } catch (_: Exception) {
                            result.success("0.1.0")
                        }
                    }
                    "openUrl" -> {
                        val rawUrl = call.argument<String>("url") ?: ""
                        val parsed = Uri.parse(rawUrl)
                        val segments = parsed.pathSegments ?: emptyList()
                        val allowed = !rawUrl.contains("..") &&
                            rawUrl.none { it.isISOControl() || it.isWhitespace() } &&
                            parsed.scheme.equals("https", ignoreCase = true) &&
                            parsed.host.equals("github.com", ignoreCase = true) &&
                            parsed.userInfo.isNullOrEmpty() &&
                            parsed.port == -1 &&
                            segments.size >= 2 &&
                            segments[0] == "KAWAKO-in-GAYHUB" &&
                            segments[1] == "KedaDo"
                        if (allowed) {
                            try {
                                val intent = Intent(Intent.ACTION_VIEW, parsed).apply {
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
                    else -> result.notImplemented()
                }
            }
    }
}
