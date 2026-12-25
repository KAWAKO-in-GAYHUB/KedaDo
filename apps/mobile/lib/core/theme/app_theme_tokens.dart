import 'package:material_ui/material_ui.dart';

/// 主题预设枚举：V1 已交付 minimalLight，其余皮肤与深色模式预留扩展位（见 Roadmap TODO）
enum AppThemePreset {
  minimalLight('minimal_light', '极简高效 · 浅色', true),
  minimalDark('minimal_dark', '极简高效 · 深色（TODO）', false),
  materialYou('material_you', 'Material You 动态取色（TODO）', false),
  softJournal('soft_journal', '柔和手账风（TODO）', false);

  const AppThemePreset(this.id, this.displayName, this.implemented);
  final String id;
  final String displayName;
  final bool implemented;
}

/// Token 化主题扩展：统一约束 App UI 与 Android 桌面小组件的配色和圆角规范
class AppThemeTokens extends ThemeExtension<AppThemeTokens> {
  const AppThemeTokens({
    required this.preset,
    required this.canvasBg,
    required this.surfaceBg,
    required this.surfaceSubtleBg,
    required this.borderSubtle,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
    required this.accent,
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

  final AppThemePreset preset;
  final Color canvasBg;
  final Color surfaceBg;
  final Color surfaceSubtleBg;
  final Color borderSubtle;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;
  final Color accent;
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

  /// V1 默认主题：极简高效风 · 浅色模式（类似滴答清单清爽高信息密度风格）
  static const AppThemeTokens minimalLight = AppThemeTokens(
    preset: AppThemePreset.minimalLight,
    canvasBg: Color(0xFFF6F7F9),
    surfaceBg: Color(0xFFFFFFFF),
    surfaceSubtleBg: Color(0xFFF0F2F6),
    borderSubtle: Color(0xFFE5E8EF),
    textPrimary: Color(0xFF181C24),
    textSecondary: Color(0xFF566074),
    textMuted: Color(0xFF949DAE),
    accent: Color(0xFF2563EB),
    accentSoft: Color(0xFFEBF2FF),
    overdueRed: Color(0xFFDC2626),
    overdueSoft: Color(0xFFFEF2F2),
    todoBlue: Color(0xFF2563EB),
    todoSoft: Color(0xFFEFF6FF),
    birthdayPink: Color(0xFFDB2777),
    birthdaySoft: Color(0xFFFDF2F8),
    anniversaryPurple: Color(0xFF7C3AED),
    anniversarySoft: Color(0xFFF5F3FF),
    cumulativeAmber: Color(0xFFD97706),
    cumulativeSoft: Color(0xFFFFFBEB),
    holidayOffGreen: Color(0xFF16A34A),
    holidayWorkGray: Color(0xFFEA580C),
    cardRadius: 12,
  );

  /// 导出给 Android 桌面小组件使用的标准 Hex 配色，后续换肤/暗黑模式自动联动小组件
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
      'accentSoft': toHex(accentSoft),
      'todoColor': toHex(todoBlue),
      'birthdayColor': toHex(birthdayPink),
      'anniversaryColor': toHex(anniversaryPurple),
      'cumulativeColor': toHex(cumulativeAmber),
      'holidayOffColor': toHex(holidayOffGreen),
      'holidayWorkColor': toHex(holidayWorkGray),
      'festivalColor': toHex(overdueRed),
    };
  }

  ThemeData toThemeData() {
    final base = ThemeData(
      useMaterial3: true,
      brightness: Brightness.light,
      colorScheme: ColorScheme.fromSeed(
        seedColor: accent,
        brightness: Brightness.light,
        surface: surfaceBg,
      ),
      scaffoldBackgroundColor: canvasBg,
      dividerColor: borderSubtle,
      appBarTheme: AppBarTheme(
        backgroundColor: canvasBg,
        foregroundColor: textPrimary,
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
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(cardRadius),
          side: BorderSide(color: borderSubtle, width: 1),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: surfaceBg,
        indicatorColor: accentSoft,
        elevation: 0,
        height: 64,
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return TextStyle(
            fontSize: 11.5,
            fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
            color: selected ? accent : textSecondary,
          );
        }),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: surfaceSubtleBg,
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(10),
          borderSide: BorderSide.none,
        ),
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      ),
      extensions: [this],
    );
    return base;
  }

  @override
  AppThemeTokens copyWith({
    AppThemePreset? preset,
    Color? canvasBg,
    Color? surfaceBg,
    Color? surfaceSubtleBg,
    Color? borderSubtle,
    Color? textPrimary,
    Color? textSecondary,
    Color? textMuted,
    Color? accent,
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
      preset: preset ?? this.preset,
      canvasBg: canvasBg ?? this.canvasBg,
      surfaceBg: surfaceBg ?? this.surfaceBg,
      surfaceSubtleBg: surfaceSubtleBg ?? this.surfaceSubtleBg,
      borderSubtle: borderSubtle ?? this.borderSubtle,
      textPrimary: textPrimary ?? this.textPrimary,
      textSecondary: textSecondary ?? this.textSecondary,
      textMuted: textMuted ?? this.textMuted,
      accent: accent ?? this.accent,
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
    return t < 0.5 ? this : other;
  }
}

extension ThemeTokensBuildContext on BuildContext {
  AppThemeTokens get tokens =>
      Theme.of(this).extension<AppThemeTokens>() ?? AppThemeTokens.minimalLight;
}
