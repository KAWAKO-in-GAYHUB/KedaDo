# KedaDo (刻答清单) R8 / ProGuard 保留规则
# 防止 Release 构建裁剪 AndroidX WorkManager/Room、通知序列化与桌面小组件反射类

# AndroidX Room & WorkManager (home_widget 依赖)
-keep class * extends androidx.room.RoomDatabase { *; }
-keep @androidx.room.Entity class * { *; }
-keep class androidx.work.** { *; }
-keep class androidx.startup.** { *; }
-dontwarn androidx.work.**

# flutter_local_notifications & Gson 反射序列化（避免闹钟/重启恢复崩溃）
-keep class com.dexterous.** { *; }
-keep class com.google.gson.** { *; }
-keep class * implements com.google.gson.TypeAdapterFactory
-keep class * implements com.google.gson.JsonSerializer
-keep class * implements com.google.gson.JsonDeserializer
-keepattributes Signature, InnerClasses, EnclosingMethod, *Annotation*

# home_widget 与刻答清单原生桌面小组件
-keep class es.antonborri.home_widget.** { *; }
-keep class com.kedado.kedado_mobile.** { *; }
