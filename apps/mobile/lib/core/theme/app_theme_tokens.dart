import 'dart:ui' show lerpDouble;
import 'package:material_ui/material_ui.dart';

/// 视觉主题风格枚举：3 套完整风格，每套均提供浅色与深色两套配色方案
enum AppThemeStyle {
  minimal('minimal', '极简高效', '清爽克制、高信息密度'),
  materialYou('material_you', 'Material You 动态取色', '自动提取系统壁纸主色（低版本回落莫奈紫蓝）'),
  softJournal('soft_journal', '柔和手账风', '温润纸感与低饱和暖色调');

  const AppThemeStyle(this.id, this.displayName, this.subtitle);
  final String id;
  final String displayName;
  final String subtitle;

  static AppThemeStyle fromId(String? id) {
    switch (id) {
      case 'material_you':
        return AppThemeStyle.materialYou;
      case 'soft_journal':
        return AppThemeStyle.softJournal;
      case 'minimal':
      case 'minimal_light':
      case 'minimal_dark':
      default:
        return AppThemeStyle.minimal;
    }
  }
}

/// 深浅色外观模式（默认浅色）
enum AppBrightnessMode {
  light('light', '浅色', ThemeMode.light),
  dark('dark', '深色', ThemeMode.dark),
  system('system', '跟随系统', ThemeMode.system);

  const AppBrightnessMode(this.id, this.label, this.themeMode);
  final String id;
  final String label;
  final ThemeMode themeMode;

  static AppBrightnessMode fromId(String? id) {
    switch (id) {
      case 'dark':
        return AppBrightnessMode.dark;
      case 'system':
        return AppBrightnessMode.system;
      case 'light':
      default:
        return AppBrightnessMode.light;
    }
  }
}

/// Token 化主题扩展：统一约束 App UI 与 Android 桌面小组件的配色和圆角规范
class AppThemeTokens extends ThemeExtension<AppThemeTokens> {
  const AppThemeTokens({
    required this.style,
    required this.brightness,
    required this.canvasBg,
    required this.surfaceBg,
    required this.surfaceSubtleBg,
    required this.borderSubtle,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.accent,
    required this.onAccent,
    required this.accentSoft,
    required this.overdueRed,
    required this.overdueSoft,
    required this.todoBlue,
    required this.todoSoft,
    required this.birthdayPink,
    required this.birthdaySoft,
    required this.anniversaryPurple,
    required this.anniversarySoft,
    required this.cumulativeAmber,
    required this.cumulativeSoft,
    required this.holidayOffGreen,
    required this.holidayWorkGray,
    required this.cardRadius,
  });

  final AppThemeStyle style;
  final Brightness brightness;
  final Color canvasBg;
  final Color surfaceBg;
  final Color surfaceSubtleBg;
  final Color borderSubtle;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;
  final Color accent;
  final Color onAccent;
  final Color accentSoft;
  final Color overdueRed;
  final Color overdueSoft;
  final Color todoBlue;
  final Color todoSoft;
  final Color birthdayPink;
  final Color birthdaySoft;
  final Color anniversaryPurple;
  final Color anniversarySoft;
  final Color cumulativeAmber;
  final Color cumulativeSoft;
  final Color holidayOffGreen;
  final Color holidayWorkGray;
  final double cardRadius;

  bool get isDark => brightness == Brightness.dark;

  /// Material You 在非 Android 12+ 设备上的莫奈回落主色
  static const Color materialYouFallbackSeed = Color(0xFF5B5CE6);

  /// 1A. 极简高效 · 浅色（默认）
  static const AppThemeTokens minimalLight = AppThemeTokens(
    style: AppThemeStyle.minimal,
    brightness: Brightness.light,
    canvasBg: Color(0xFFF6F7F9),
    surfaceBg: Color(0xFFFFFFFF),
    surfaceSubtleBg: Color(0xFFF2F4F8),
    borderSubtle: Color(0xFFE5E8EF),
    textPrimary: Color(0xFF181C24),
    textSecondary: Color(0xFF525C70),
    textMuted: Color(0xFF5F6A7D),
    accent: Color(0xFF2563EB),
    onAccent: Color(0xFFFFFFFF),
    accentSoft: Color(0xFFEBF2FF),
    overdueRed: Color(0xFFC81E1E),
    overdueSoft: Color(0xFFFEF2F2),
    todoBlue: Color(0xFF2563EB),
    todoSoft: Color(0xFFEFF6FF),
    birthdayPink: Color(0xFFBE185D),
    birthdaySoft: Color(0xFFFDF2F8),
    anniversaryPurple: Color(0xFF6D28D9),
    anniversarySoft: Color(0xFFF5F3FF),
    cumulativeAmber: Color(0xFF9A4406),
    cumulativeSoft: Color(0xFFFFFBEB),
    holidayOffGreen: Color(0xFF117035),
    holidayWorkGray: Color(0xFFC2410C),
    cardRadius: 12,
  );

  /// 1B. 极简高效 · 深色
  static const AppThemeTokens minimalDark = AppThemeTokens(
    style: AppThemeStyle.minimal,
    brightness: Brightness.dark,
    canvasBg: Color(0xFF0D1117),
    surfaceBg: Color(0xFF161B22),
    surfaceSubtleBg: Color(0xFF212833),
    borderSubtle: Color(0xFF2B3442),
    textPrimary: Color(0xFFF0F4F8),
    textSecondary: Color(0xFFA8B6C8),
    textMuted: Color(0xFF909EB2),
    accent: Color(0xFF60A5FA),
    onAccent: Color(0xFF0B1A33),
    accentSoft: Color(0xFF1A2A42),
    overdueRed: Color(0xFFF87171),
    overdueSoft: Color(0xFF2E171B),
    todoBlue: Color(0xFF60A5FA),
    todoSoft: Color(0xFF1A2A42),
    birthdayPink: Color(0xFFF472B6),
    birthdaySoft: Color(0xFF2E1826),
    anniversaryPurple: Color(0xFFA78BFA),
    anniversarySoft: Color(0xFF221C36),
    cumulativeAmber: Color(0xFFFBBF24),
    cumulativeSoft: Color(0xFF2D2414),
    holidayOffGreen: Color(0xFF4ADE80),
    holidayWorkGray: Color(0xFFFB923C),
    cardRadius: 12,
  );

  /// 2A/2B. Material You 动态取色（浅色 & 深色均基于壁纸主色生成完整 M3 色阶）
  static AppThemeTokens materialYou({
    required Brightness brightness,
    Color? seedColor,
  }) {
    final seed = seedColor ?? materialYouFallbackSeed;
    final scheme = ColorScheme.fromSeed(
      seedColor: seed,
      brightness: brightness,
    );
    final dark = brightness == Brightness.dark;
    final readableMuted =
        Color.lerp(scheme.onSurfaceVariant, scheme.outline, 0.25) ??
            scheme.onSurfaceVariant;

    if (!dark) {
      return AppThemeTokens(
        style: AppThemeStyle.materialYou,
        brightness: Brightness.light,
        canvasBg: scheme.surfaceContainerLow,
        surfaceBg: scheme.surfaceContainerLowest,
        surfaceSubtleBg: scheme.surfaceContainer,
        borderSubtle: scheme.outlineVariant,
        textPrimary: scheme.onSurface,
        textSecondary: scheme.onSurfaceVariant,
        textMuted: readableMuted,
        accent: scheme.primary,
        onAccent: scheme.onPrimary,
        accentSoft: scheme.primaryContainer,
        overdueRed: scheme.error,
        overdueSoft: scheme.errorContainer,
        todoBlue: scheme.primary,
        todoSoft: scheme.primaryContainer,
        birthdayPink: const Color(0xFF9C1652),
        birthdaySoft: const Color(0xFFFCEBF3),
        anniversaryPurple: scheme.tertiary,
        anniversarySoft: scheme.tertiaryContainer,
        cumulativeAmber: const Color(0xFF8C4500),
        cumulativeSoft: const Color(0xFFFFF3E0),
        holidayOffGreen: const Color(0xFF0F6636),
        holidayWorkGray: const Color(0xFF96350C),
        cardRadius: 18,
      );
    }

    return AppThemeTokens(
      style: AppThemeStyle.materialYou,
      brightness: Brightness.dark,
      canvasBg: scheme.surface,
      surfaceBg: scheme.surfaceContainer,
      surfaceSubtleBg: scheme.surfaceContainerHigh,
      borderSubtle: scheme.outlineVariant,
      textPrimary: scheme.onSurface,
      textSecondary: scheme.onSurfaceVariant,
      textMuted: readableMuted,
      accent: scheme.primary,
      onAccent: scheme.onPrimary,
      accentSoft: scheme.primaryContainer,
      overdueRed: scheme.error,
      overdueSoft: Color.lerp(scheme.surfaceContainer, scheme.errorContainer, 0.55)!,
      todoBlue: scheme.primary,
      todoSoft: scheme.primaryContainer,
      birthdayPink: const Color(0xFFFFB2CC),
      birthdaySoft: Color.lerp(scheme.surfaceContainer, const Color(0xFF6A1B4D), 0.45)!,
      anniversaryPurple: scheme.tertiary,
      anniversarySoft: Color.lerp(scheme.surfaceContainer, scheme.tertiaryContainer, 0.55)!,
      cumulativeAmber: const Color(0xFFFFD685),
      cumulativeSoft: Color.lerp(scheme.surfaceContainer, const Color(0xFF6E4700), 0.45)!,
      holidayOffGreen: const Color(0xFF6EE7A0),
      holidayWorkGray: const Color(0xFFFFA26B),
      cardRadius: 18,
    );
  }

  /// 3A. 柔和手账风 · 浅色（暖米宣纸 + 陶土暖棕点缀）
  static const AppThemeTokens softJournalLight = AppThemeTokens(
    style: AppThemeStyle.softJournal,
    brightness: Brightness.light,
    canvasBg: Color(0xFFFAF6F0),
    surfaceBg: Color(0xFFFFFDF9),
    surfaceSubtleBg: Color(0xFFF3ECE2),
    borderSubtle: Color(0xFFE7DCCB),
    textPrimary: Color(0xFF2F261F),
    textSecondary: Color(0xFF635346),
    textMuted: Color(0xFF6F6053),
    accent: Color(0xFFA84D33),
    onAccent: Color(0xFFFFFBF7),
    accentSoft: Color(0xFFFAECE6),
    overdueRed: Color(0xFFB83232),
    overdueSoft: Color(0xFFFCEEEE),
    todoBlue: Color(0xFF2F5C7C),
    todoSoft: Color(0xFFEBF2F7),
    birthdayPink: Color(0xFFA63C5B),
    birthdaySoft: Color(0xFFFBECEF),
    anniversaryPurple: Color(0xFF6D4A96),
    anniversarySoft: Color(0xFFF2ECF8),
    cumulativeAmber: Color(0xFF965A12),
    cumulativeSoft: Color(0xFFFDF3E3),
    holidayOffGreen: Color(0xFF336E41),
    holidayWorkGray: Color(0xFFA64B24),
    cardRadius: 16,
  );

  /// 3B. 柔和手账风 · 深色（暖灯胡桃木纸感 + 柔和蜜桃陶土）
  static const AppThemeTokens softJournalDark = AppThemeTokens(
    style: AppThemeStyle.softJournal,
    brightness: Brightness.dark,
    canvasBg: Color(0xFF1B1714),
    surfaceBg: Color(0xFF25201B),
    surfaceSubtleBg: Color(0xFF312A24),
    borderSubtle: Color(0xFF3F362E),
    textPrimary: Color(0xFFF3EAE0),
    textSecondary: Color(0xFFC0B0A1),
    textMuted: Color(0xFFAC9B8C),
    accent: Color(0xFFE89276),
    onAccent: Color(0xFF2B150E),
    accentSoft: Color(0xFF3D2820),
    overdueRed: Color(0xFFF08585),
    overdueSoft: Color(0xFF382020),
    todoBlue: Color(0xFF7EB0D1),
    todoSoft: Color(0xFF202E38),
    birthdayPink: Color(0xFFF096AF),
    birthdaySoft: Color(0xFF362128),
    anniversaryPurple: Color(0xFFBFA6E6),
    anniversarySoft: Color(0xFF2C2438),
    cumulativeAmber: Color(0xFFEAB460),
    cumulativeSoft: Color(0xFF362A1B),
    holidayOffGreen: Color(0xFF7CC48A),
    holidayWorkGray: Color(0xFFE5966A),
    cardRadius: 16,
  );

  /// 按风格与明暗解析最终配色 Token
  static AppThemeTokens resolve({
    required AppThemeStyle style,
    required Brightness brightness,
    Color? dynamicSeedColor,
  }) {
    switch (style) {
      case AppThemeStyle.minimal:
        return brightness == Brightness.dark ? minimalDark : minimalLight;
      case AppThemeStyle.materialYou:
        return materialYou(
          brightness: brightness,
          seedColor: dynamicSeedColor,
        );
      case AppThemeStyle.softJournal:
        return brightness == Brightness.dark
            ? softJournalDark
            : softJournalLight;
    }
  }

  /// 导出给 Android 桌面小组件使用的标准 Hex 配色，换肤/深浅色自动联动小组件
  Map<String, String> toWidgetColorMap() {
    String toHex(Color c) =>
        '#${c.toARGB32().toRadixString(16).padLeft(8, '0').toUpperCase()}';
    return {
      'bg': toHex(surfaceBg),
      'headerBg': toHex(canvasBg),
      'border': toHex(borderSubtle),
      'textPrimary': toHex(textPrimary),
      'textSecondary': toHex(textSecondary),
      'textMuted': toHex(textMuted),
      'accent': toHex(accent),
      'onAccent': toHex(onAccent),
      'accentSoft': toHex(accentSoft),
      'pillBg': toHex(surfaceSubtleBg),
      'todoColor': toHex(todoBlue),
      'birthdayColor': toHex(birthdayPink),
      'anniversaryColor': toHex(anniversaryPurple),
      'cumulativeColor': toHex(cumulativeAmber),
      'holidayOffColor': toHex(holidayOffGreen),
      'holidayWorkColor': toHex(holidayWorkGray),
      'festivalColor': toHex(overdueRed),
      'overdueColor': toHex(overdueRed),
      'isDark': isDark ? 'true' : 'false',
    };
  }

  ThemeData toThemeData() {
    final seedScheme = ColorScheme.fromSeed(
      seedColor: accent,
      brightness: brightness,
    );
    final colorScheme = seedScheme.copyWith(
      primary: accent,
      onPrimary: onAccent,
      primaryContainer: accentSoft,
      onPrimaryContainer: isDark ? textPrimary : accent,
      secondaryContainer: accentSoft,
      onSecondaryContainer: isDark ? textPrimary : accent,
      surface: surfaceBg,
      surfaceContainerLowest: surfaceBg,
      surfaceContainerLow: canvasBg,
      surfaceContainer: surfaceBg,
      surfaceContainerHigh: surfaceSubtleBg,
      surfaceContainerHighest: surfaceSubtleBg,
      onSurface: textPrimary,
      onSurfaceVariant: textSecondary,
      outline: textMuted,
      outlineVariant: borderSubtle,
      error: overdueRed,
      errorContainer: overdueSoft,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: canvasBg,
      canvasColor: surfaceBg,
      dividerColor: borderSubtle,
      appBarTheme: AppBarTheme(
        backgroundColor: canvasBg,
        foregroundColor: textPrimary,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0.5,
        centerTitle: false,
        titleTextStyle: TextStyle(
          color: textPrimary,
          fontSize: 20,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.3,
        ),
      ),
      cardTheme: CardThemeData(
        color: surfaceBg,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(cardRadius),
          side: BorderSide(color: borderSubtle, width: 1),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: surfaceBg,
        surfaceTintColor: Colors.transparent,
        indicatorColor: accentSoft,
        elevation: 0,
        height: 64,
        iconTheme: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return IconThemeData(
            color: selected ? accent : textSecondary,
          );
        }),
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return TextStyle(
            fontSize: 11.5,
            fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
            color: selected ? accent : textSecondary,
          );
        }),
      ),
      navigationRailTheme: NavigationRailThemeData(
        backgroundColor: surfaceBg,
        indicatorColor: accentSoft,
        selectedIconTheme: IconThemeData(color: accent),
        unselectedIconTheme: IconThemeData(color: textSecondary),
        selectedLabelTextStyle: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          color: accent,
        ),
        unselectedLabelTextStyle: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w500,
          color: textSecondary,
        ),
      ),
      floatingActionButtonTheme: FloatingActionButtonThemeData(
        backgroundColor: accent,
        foregroundColor: onAccent,
        elevation: 2,
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: surfaceBg,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(
            top: Radius.circular(cardRadius + 8),
          ),
        ),
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: surfaceBg,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(cardRadius + 6),
        ),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        backgroundColor: colorScheme.inverseSurface,
        contentTextStyle: TextStyle(
          color: colorScheme.onInverseSurface,
          fontSize: 13.5,
        ),
        actionTextColor: colorScheme.inversePrimary,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: surfaceSubtleBg,
        hintStyle: TextStyle(color: textMuted),
        labelStyle: TextStyle(color: textSecondary),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: BorderSide.none,
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: textPrimary,
          side: BorderSide(color: borderSubtle),
        ),
      ),
      segmentedButtonTheme: SegmentedButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.selected)) return accentSoft;
            return surfaceBg;
          }),
          foregroundColor: WidgetStateProperty.resolveWith((states) {
            if (states.contains(WidgetState.selected)) return accent;
            return textSecondary;
          }),
          side: WidgetStatePropertyAll(BorderSide(color: borderSubtle)),
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: surfaceSubtleBg,
        selectedColor: accentSoft,
        labelStyle: TextStyle(color: textPrimary, fontSize: 12.5),
        secondaryLabelStyle: TextStyle(color: accent, fontSize: 12.5),
        side: BorderSide(color: borderSubtle),
      ),
      dividerTheme: DividerThemeData(color: borderSubtle, thickness: 1),
      extensions: [this],
    );
  }

  @override
  AppThemeTokens copyWith({
    AppThemeStyle? style,
    Brightness? brightness,
    Color? canvasBg,
    Color? surfaceBg,
    Color? surfaceSubtleBg,
    Color? borderSubtle,
    Color? textPrimary,
    Color? textSecondary,
    Color? textMuted,
    Color? accent,
    Color? onAccent,
    Color? accentSoft,
    Color? overdueRed,
    Color? overdueSoft,
    Color? todoBlue,
    Color? todoSoft,
    Color? birthdayPink,
    Color? birthdaySoft,
    Color? anniversaryPurple,
    Color? anniversarySoft,
    Color? cumulativeAmber,
    Color? cumulativeSoft,
    Color? holidayOffGreen,
    Color? holidayWorkGray,
    double? cardRadius,
  }) {
    return AppThemeTokens(
      style: style ?? this.style,
      brightness: brightness ?? this.brightness,
      canvasBg: canvasBg ?? this.canvasBg,
      surfaceBg: surfaceBg ?? this.surfaceBg,
      surfaceSubtleBg: surfaceSubtleBg ?? this.surfaceSubtleBg,
      borderSubtle: borderSubtle ?? this.borderSubtle,
      textPrimary: textPrimary ?? this.textPrimary,
      textSecondary: textSecondary ?? this.textSecondary,
      textMuted: textMuted ?? this.textMuted,
      accent: accent ?? this.accent,
      onAccent: onAccent ?? this.onAccent,
      accentSoft: accentSoft ?? this.accentSoft,
      overdueRed: overdueRed ?? this.overdueRed,
      overdueSoft: overdueSoft ?? this.overdueSoft,
      todoBlue: todoBlue ?? this.todoBlue,
      todoSoft: todoSoft ?? this.todoSoft,
      birthdayPink: birthdayPink ?? this.birthdayPink,
      birthdaySoft: birthdaySoft ?? this.birthdaySoft,
      anniversaryPurple: anniversaryPurple ?? this.anniversaryPurple,
      anniversarySoft: anniversarySoft ?? this.anniversarySoft,
      cumulativeAmber: cumulativeAmber ?? this.cumulativeAmber,
      cumulativeSoft: cumulativeSoft ?? this.cumulativeSoft,
      holidayOffGreen: holidayOffGreen ?? this.holidayOffGreen,
      holidayWorkGray: holidayWorkGray ?? this.holidayWorkGray,
      cardRadius: cardRadius ?? this.cardRadius,
    );
  }

  @override
  AppThemeTokens lerp(ThemeExtension<AppThemeTokens>? other, double t) {
    if (other is! AppThemeTokens) return this;
    return AppThemeTokens(
      style: t < 0.5 ? style : other.style,
      brightness: t < 0.5 ? brightness : other.brightness,
      canvasBg: Color.lerp(canvasBg, other.canvasBg, t) ?? canvasBg,
      surfaceBg: Color.lerp(surfaceBg, other.surfaceBg, t) ?? surfaceBg,
      surfaceSubtleBg:
          Color.lerp(surfaceSubtleBg, other.surfaceSubtleBg, t) ??
              surfaceSubtleBg,
      borderSubtle:
          Color.lerp(borderSubtle, other.borderSubtle, t) ?? borderSubtle,
      textPrimary: Color.lerp(textPrimary, other.textPrimary, t) ?? textPrimary,
      textSecondary:
          Color.lerp(textSecondary, other.textSecondary, t) ?? textSecondary,
      textMuted: Color.lerp(textMuted, other.textMuted, t) ?? textMuted,
      accent: Color.lerp(accent, other.accent, t) ?? accent,
      onAccent: Color.lerp(onAccent, other.onAccent, t) ?? onAccent,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t) ?? accentSoft,
      overdueRed: Color.lerp(overdueRed, other.overdueRed, t) ?? overdueRed,
      overdueSoft: Color.lerp(overdueSoft, other.overdueSoft, t) ?? overdueSoft,
      todoBlue: Color.lerp(todoBlue, other.todoBlue, t) ?? todoBlue,
      todoSoft: Color.lerp(todoSoft, other.todoSoft, t) ?? todoSoft,
      birthdayPink:
          Color.lerp(birthdayPink, other.birthdayPink, t) ?? birthdayPink,
      birthdaySoft:
          Color.lerp(birthdaySoft, other.birthdaySoft, t) ?? birthdaySoft,
      anniversaryPurple:
          Color.lerp(anniversaryPurple, other.anniversaryPurple, t) ??
              anniversaryPurple,
      anniversarySoft:
          Color.lerp(anniversarySoft, other.anniversarySoft, t) ??
              anniversarySoft,
      cumulativeAmber:
          Color.lerp(cumulativeAmber, other.cumulativeAmber, t) ??
              cumulativeAmber,
      cumulativeSoft:
          Color.lerp(cumulativeSoft, other.cumulativeSoft, t) ?? cumulativeSoft,
      holidayOffGreen:
          Color.lerp(holidayOffGreen, other.holidayOffGreen, t) ??
              holidayOffGreen,
      holidayWorkGray:
          Color.lerp(holidayWorkGray, other.holidayWorkGray, t) ??
              holidayWorkGray,
      cardRadius: lerpDouble(cardRadius, other.cardRadius, t) ?? cardRadius,
    );
  }
}

extension ThemeTokensBuildContext on BuildContext {
  AppThemeTokens get tokens =>
      Theme.of(this).extension<AppThemeTokens>() ?? AppThemeTokens.minimalLight;
}
