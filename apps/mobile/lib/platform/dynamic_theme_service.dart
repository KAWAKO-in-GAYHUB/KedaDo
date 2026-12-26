import 'dart:io';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// 读取 Android 12+ (API 31+) 系统 Material You 壁纸动态主色；
/// 非 Android 12+ 或单元测试环境安全返回 null，由主题引擎回落至内置莫奈色盘。
class DynamicThemeService {
  DynamicThemeService._();
  static final DynamicThemeService instance = DynamicThemeService._();

  static const MethodChannel _channel =
      MethodChannel('com.kedado.kedado_mobile/theme');

  Future<Color?> loadSystemDynamicSeedColor() async {
    if (kIsWeb || !Platform.isAndroid) return null;
    try {
      final argb = await _channel.invokeMethod<int>('getDynamicSeedColor');
      if (argb == null) return null;
      return Color(argb);
    } catch (e) {
      debugPrint('[KedaDo] Dynamic color unavailable, using fallback: $e');
      return null;
    }
  }
}
