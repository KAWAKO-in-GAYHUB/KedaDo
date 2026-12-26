import 'package:material_ui/material_ui.dart';
import '../../core/theme/app_theme_tokens.dart';

class TutorialStepItem {
  const TutorialStepItem({
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.targetTab,
    required this.bullets,
    required this.tip,
  });

  final String title;
  final String subtitle;
  final IconData icon;
  final int targetTab;
  final List<String> bullets;
  final String tip;
}

const List<TutorialStepItem> kMobileTutorialSteps = [
  TutorialStepItem(
    title: '每日清单与自定义重复',
    subtitle: '轻松管理每天习惯、工作日任务与周期打卡',
    icon: Icons.task_alt_rounded,
    targetTab: 0,
    bullets: [
      '支持 4 种重复规则：每日重复（默认）、工作日重复（自动避开法定节假日与调休）、自定义每周某几天、每月几号。',
      '前一天没完成只保留 1 条逾期提示，不堆积刷屏；勾完自动切回今日或下个重复日。',
      '未到重复日的任务会收纳在底部的「后续重复计划」里，随时可点开编辑。',
    ],
    tip: '小贴士：工作日重复会自动适配法定放假跳过与调休补班。',
  ),
  TutorialStepItem(
    title: '非每日待办',
    subtitle: '记录一次性待办、截止时间与多级提醒',
    icon: Icons.checklist_rounded,
    targetTab: 1,
    bullets: [
      '支持设置截止日期、具体时刻、优先级和自定义标签。',
      '可自由组合到点、提前分钟、提前小时、提前天数多条本地通知提醒。',
      '未填日期的灵感事项会自动归类到待办收集箱，随时整理。',
    ],
    tip: '小贴士：点击卡片即可随时修改详情、优先级与提醒规则。',
  ),
  TutorialStepItem(
    title: '纪念日与生日',
    subtitle: '公历农历全支持，倒数日与累计日双轨追踪',
    icon: Icons.cake_rounded,
    targetTab: 2,
    bullets: [
      '支持公历和农历（含闰月策略），不知道年份也能记录生日。',
      '可同时开启倒数日与累计日，自动计算周年、岁数与已累计天数。',
      '支持每 N 天周期提醒以及 100 / 520 / 1000 天自定义里程碑提醒。',
    ],
    tip: '小贴士：列表会自动按距离最近的重要日子排序置顶。',
  ),
  TutorialStepItem(
    title: '月历与法定调休视图',
    subtitle: '农历、节气、法定休/班标记一目了然',
    icon: Icons.calendar_month_rounded,
    targetTab: 3,
    bullets: [
      '月历内置中国大陆法定「休」「班」调休标识、农历日期、传统节日与节气。',
      '点击任意日期可查看当天待办、纪念日与里程碑安排。',
      '还能将月历添加到手机桌面小组件，在桌面直接查看日程。',
    ],
    tip: '小贴士：点击手机桌面月历小组件上的日期，可一键直达该日安排。',
  ),
  TutorialStepItem(
    title: '多端同步与个性外观',
    subtitle: '与桌面版双向同步，按习惯定制主题与换日时间',
    icon: Icons.settings_rounded,
    targetTab: 4,
    bullets: [
      '在「设置」中配置同步服务地址与 API Key，即可与桌面版实时同步。',
      '支持自定义每日换日时间（如夜猫子可设为凌晨 4 点）、主题风格与深浅模式。',
      '记得在设置中开启通知与精确闹钟权限，确保提醒准时送达。',
    ],
    tip: '准备好了吗？点击「开始使用」开启高效的每日打卡吧！',
  ),
];

Future<void> showOnboardingTutorial(
  BuildContext context, {
  ValueChanged<int>? onNavigateTab,
}) {
  return showDialog<void>(
    context: context,
    barrierDismissible: true,
    builder: (_) => _OnboardingTutorialDialog(onNavigateTab: onNavigateTab),
  );
}

class _OnboardingTutorialDialog extends StatefulWidget {
  const _OnboardingTutorialDialog({this.onNavigateTab});
  final ValueChanged<int>? onNavigateTab;

  @override
  State<_OnboardingTutorialDialog> createState() =>
      _OnboardingTutorialDialogState();
}

class _OnboardingTutorialDialogState extends State<_OnboardingTutorialDialog> {
  int _stepIndex = 0;

  void _goTo(int next) {
    setState(() => _stepIndex = next);
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final step = kMobileTutorialSteps[_stepIndex];
    final isFirst = _stepIndex == 0;
    final isLast = _stepIndex == kMobileTutorialSteps.length - 1;

    return Dialog(
      backgroundColor: tokens.surfaceBg,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(tokens.cardRadius + 6),
        side: BorderSide(color: tokens.borderSubtle),
      ),
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 18, 20, 16),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: tokens.accentSoft,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        '新手教程 · ${_stepIndex + 1} / ${kMobileTutorialSteps.length}',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: tokens.accent,
                        ),
                      ),
                    ),
                    const Spacer(),
                    IconButton(
                      visualDensity: VisualDensity.compact,
                      tooltip: '关闭教程',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close_rounded, size: 20),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        color: tokens.accentSoft,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Icon(step.icon, color: tokens.accent, size: 24),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            step.title,
                            style: TextStyle(
                              fontSize: 17,
                              fontWeight: FontWeight.w700,
                              color: tokens.textPrimary,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            step.subtitle,
                            style: TextStyle(
                              fontSize: 12.5,
                              color: tokens.textSecondary,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                for (final b in step.bullets)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Container(
                            width: 5,
                            height: 5,
                            decoration: BoxDecoration(
                              color: tokens.accent,
                              shape: BoxShape.circle,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            b,
                            style: TextStyle(
                              fontSize: 13.5,
                              height: 1.45,
                              color: tokens.textPrimary,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                const SizedBox(height: 4),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 10,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.surfaceSubtleBg,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        step.tip,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: tokens.textSecondary,
                        ),
                      ),
                      if (widget.onNavigateTab != null &&
                          step.targetTab != 0) ...[
                        const SizedBox(height: 6),
                        Align(
                          alignment: Alignment.centerRight,
                          child: TextButton(
                            onPressed: () {
                              Navigator.of(context).pop();
                              widget.onNavigateTab!(step.targetTab);
                            },
                            style: TextButton.styleFrom(
                              visualDensity: VisualDensity.compact,
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 2,
                              ),
                              minimumSize: Size.zero,
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            child: const Text('去看看 →'),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 10),
                Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    for (var i = 0; i < kMobileTutorialSteps.length; i++)
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => _goTo(i),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 4,
                            vertical: 10,
                          ),
                          child: AnimatedContainer(
                            duration: const Duration(milliseconds: 180),
                            width: i == _stepIndex ? 20 : 7,
                            height: 7,
                            decoration: BoxDecoration(
                              color: i == _stepIndex
                                  ? tokens.accent
                                  : tokens.borderSubtle,
                              borderRadius: BorderRadius.circular(999),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    TextButton(
                      onPressed: () => Navigator.of(context).pop(),
                      child: const Text('跳过'),
                    ),
                    const Spacer(),
                    if (!isFirst) ...[
                      OutlinedButton(
                        onPressed: () => _goTo(_stepIndex - 1),
                        child: const Text('上一步'),
                      ),
                      const SizedBox(width: 8),
                    ],
                    FilledButton(
                      onPressed: () {
                        if (isLast) {
                          Navigator.of(context).pop();
                        } else {
                          _goTo(_stepIndex + 1);
                        }
                      },
                      child: Text(isLast ? '开始使用' : '下一步'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
