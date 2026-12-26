import 'package:material_ui/material_ui.dart';
import '../../core/engines/daily_engine.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../core/utils/date_utils.dart';
import '../../data/app_store.dart';
import '../common/keyboard_inset_sheet.dart';
import '../common/reminder_editor_sheet.dart';
import '../common/tutorial_dialog.dart';

class DailyPage extends StatefulWidget {
  const DailyPage({super.key, required this.store, this.onNavigateTab});
  final AppStore store;
  final ValueChanged<int>? onNavigateTab;

  @override
  State<DailyPage> createState() => _DailyPageState();
}

class _DailyPageState extends State<DailyPage> {
  bool _showCompleted = true;
  bool _showUpcoming = false;
  final Set<String> _busyTaskIds = <String>{};

  Future<void> _openEditor({DailyTask? existing}) async {
    final savedTitle = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _DailyTaskEditorSheet(
        store: widget.store,
        existing: existing,
      ),
    );
    if (!mounted || savedTitle == null) return;
    final matched = widget.store.upcomingDaily
        .where((p) => p.task.title == savedTitle)
        .firstOrNull;
    if (matched != null) {
      setState(() => _showUpcoming = true);
      ScaffoldMessenger.of(context)
        ..removeCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(
              '已保存「$savedTitle」，下次将于 ${KedaDateUtils.shortMonthDay(matched.task.dueDate)} 出现',
            ),
            duration: const Duration(seconds: 3),
            persist: false,
          ),
        );
    }
  }

  Future<void> _onCheck(DailyTaskPresentation item) async {
    if (_busyTaskIds.contains(item.task.id)) return;
    _busyTaskIds.add(item.task.id);
    try {
      final res = await widget.store.completeDailyTask(item.task);
      if (!mounted) return;
      final msg = res.refreshedToToday
          ? '已补勾 ${KedaDateUtils.shortMonthDay(res.completedTargetDate)} 逾期项，已自动刷新为今日任务'
          : res.wasOverdue
              ? '已补勾 ${KedaDateUtils.shortMonthDay(res.completedTargetDate)} 逾期项，下次 ${KedaDateUtils.shortMonthDay(res.nextDueDate)} 刷新'
              : '已完成「${item.task.title}」，下次 ${KedaDateUtils.shortMonthDay(res.nextDueDate)} 自动刷新';
      final expectedDueDate = res.nextDueDate;
      ScaffoldMessenger.of(context)
        ..removeCurrentSnackBar()
        ..showSnackBar(
          SnackBar(
            content: Text(msg),
            duration: const Duration(seconds: 3),
            persist: false,
            action: SnackBarAction(
              label: '撤销',
              onPressed: () async {
                final latest = widget.store.dailyPresentations
                    .where((p) => p.task.id == item.task.id)
                    .map((p) => p.task)
                    .firstOrNull;
                if (latest != null && latest.dueDate == expectedDueDate) {
                  await widget.store.uncompleteDailyTask(latest);
                }
              },
            ),
          ),
        );
    } finally {
      _busyTaskIds.remove(item.task.id);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final overdue = widget.store.overdueDaily;
    final dueToday = widget.store.dueTodayDaily;
    final doneToday = widget.store.completedTodayDaily;
    final upcoming = widget.store.upcomingDaily;
    final total = overdue.length + dueToday.length + doneToday.length;

    return Scaffold(
      appBar: AppBar(
        centerTitle: false,
        title: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Flexible(
              child: Text(
                '每日清单',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
            const SizedBox(width: 8),
            TextButton.icon(
              onPressed: () => showOnboardingTutorial(
                context,
                onNavigateTab: widget.onNavigateTab,
              ),
              icon: const Icon(Icons.help_outline_rounded, size: 16),
              label: const Text('使用教程'),
              style: TextButton.styleFrom(
                visualDensity: VisualDensity.compact,
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 4,
                ),
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                backgroundColor: tokens.accentSoft,
                foregroundColor: tokens.accent,
                shape: const StadiumBorder(),
                textStyle: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
        actions: [
          if (widget.store.syncConfig.isConfigured)
            IconButton(
              tooltip: '立即同步',
              onPressed: widget.store.isSyncing
                  ? null
                  : () async {
                      final r = await widget.store.syncNow();
                      if (!context.mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text(r.message)),
                      );
                    },
              icon: widget.store.isSyncing
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.sync_rounded),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => widget.store.syncNow(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
          children: [
            // 顶部极简进度卡
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              decoration: BoxDecoration(
                color: tokens.surfaceBg,
                borderRadius: BorderRadius.circular(tokens.cardRadius),
                border: Border.all(color: tokens.borderSubtle),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '今日 ${widget.store.today}',
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: tokens.textPrimary,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          overdue.isNotEmpty
                              ? '${overdue.length} 项逾期待补勾 · 今日已完成 ${doneToday.length}/$total'
                              : '今日已完成 ${doneToday.length}/$total',
                          style: TextStyle(
                            fontSize: 12,
                            color: overdue.isNotEmpty
                                ? tokens.overdueRed
                                : tokens.textSecondary,
                          ),
                        ),
                      ],
                    ),
                  ),
                  FilledButton.tonalIcon(
                    onPressed: () => _openEditor(),
                    icon: const Icon(Icons.add, size: 18),
                    label: const Text('新增'),
                    style: FilledButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),

            if (total == 0 && upcoming.isEmpty)
              _EmptyDailyHint(onAdd: () => _openEditor())
            else ...[
              if (total == 0 && upcoming.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 14,
                    ),
                    decoration: BoxDecoration(
                      color: tokens.surfaceBg,
                      borderRadius: BorderRadius.circular(tokens.cardRadius),
                      border: Border.all(color: tokens.borderSubtle),
                    ),
                    child: Text(
                      '今日暂无需要打卡的任务，可在下方查看后续重复计划。',
                      style: TextStyle(
                        fontSize: 13,
                        color: tokens.textSecondary,
                      ),
                    ),
                  ),
                ),
              if (overdue.isNotEmpty) ...[
                _SectionHeader(
                  title: '已逾期（勾完自动刷新为今日）',
                  count: overdue.length,
                  color: tokens.overdueRed,
                ),
                const SizedBox(height: 6),
                for (final item in overdue)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _DailyTaskTile(
                      presentation: item,
                      onCheck: () => _onCheck(item),
                      onTap: () => _openEditor(existing: item.task),
                    ),
                  ),
                const SizedBox(height: 8),
              ],
              if (dueToday.isNotEmpty) ...[
                _SectionHeader(
                  title: '今日待完成',
                  count: dueToday.length,
                  color: tokens.textSecondary,
                ),
                const SizedBox(height: 6),
                for (final item in dueToday)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _DailyTaskTile(
                      presentation: item,
                      onCheck: () => _onCheck(item),
                      onTap: () => _openEditor(existing: item.task),
                    ),
                  ),
                const SizedBox(height: 8),
              ],
              if (doneToday.isNotEmpty) ...[
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: () => setState(() => _showCompleted = !_showCompleted),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      children: [
                        Icon(
                          _showCompleted
                              ? Icons.expand_more
                              : Icons.chevron_right,
                          size: 18,
                          color: tokens.textMuted,
                        ),
                        const SizedBox(width: 4),
                        Expanded(
                          child: Text(
                            '今日已完成（${doneToday.length}）· 下个重复日自动刷新',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: tokens.textMuted,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (_showCompleted) ...[
                  const SizedBox(height: 6),
                  for (final item in doneToday)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: _DailyTaskTile(
                        presentation: item,
                        onCheck: () async {
                          if (_busyTaskIds.contains(item.task.id)) return;
                          _busyTaskIds.add(item.task.id);
                          try {
                            await widget.store.uncompleteDailyTask(item.task);
                          } catch (_) {
                            // 并发同步已改变状态时忽略重复撤销
                          } finally {
                            _busyTaskIds.remove(item.task.id);
                          }
                        },
                        onTap: () => _openEditor(existing: item.task),
                      ),
                    ),
                ],
              ],
              if (upcoming.isNotEmpty) ...[
                const SizedBox(height: 8),
                InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: () => setState(() => _showUpcoming = !_showUpcoming),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      children: [
                        Icon(
                          (_showUpcoming || total == 0)
                              ? Icons.expand_more
                              : Icons.chevron_right,
                          size: 18,
                          color: tokens.textMuted,
                        ),
                        const SizedBox(width: 4),
                        Expanded(
                          child: Text(
                            '后续重复计划（${upcoming.length}）· 未到下次重复日',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 12.5,
                              fontWeight: FontWeight.w600,
                              color: tokens.textMuted,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                if (_showUpcoming || total == 0) ...[
                  const SizedBox(height: 6),
                  for (final item in upcoming)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: _DailyTaskTile(
                        presentation: item,
                        onCheck: null,
                        onTap: () => _openEditor(existing: item.task),
                      ),
                    ),
                ],
              ],
            ],
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton(
        heroTag: 'fab_daily',
        onPressed: () => _openEditor(),
        child: const Icon(Icons.add),
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader({
    required this.title,
    required this.count,
    required this.color,
  });

  final String title;
  final int count;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Text(
          title,
          style: TextStyle(
            fontSize: 12.5,
            fontWeight: FontWeight.w600,
            color: color,
          ),
        ),
        const SizedBox(width: 6),
        Text(
          '$count',
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: color.withValues(alpha: 0.75),
          ),
        ),
      ],
    );
  }
}

class _DailyTaskTile extends StatelessWidget {
  const _DailyTaskTile({
    required this.presentation,
    required this.onCheck,
    required this.onTap,
  });

  final DailyTaskPresentation presentation;
  final VoidCallback? onCheck;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final task = presentation.task;
    final isOverdue = presentation.state == DailyTaskViewState.overdue;
    final isDone = presentation.state == DailyTaskViewState.completedToday;
    final isUpcoming = presentation.state == DailyTaskViewState.upcoming;
    final repeatLabel = DailyEngine.formatRepeatRule(task);

    return Material(
      color: isOverdue ? tokens.overdueSoft : tokens.surfaceBg,
      borderRadius: BorderRadius.circular(tokens.cardRadius),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(tokens.cardRadius),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(tokens.cardRadius),
            border: Border.all(
              color: isOverdue
                  ? tokens.overdueRed.withValues(alpha: 0.35)
                  : tokens.borderSubtle,
            ),
          ),
          child: Row(
            children: [
              Checkbox(
                value: isDone,
                onChanged: onCheck == null ? null : (_) => onCheck!(),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(5),
                ),
                side: BorderSide(
                  color: isOverdue ? tokens.overdueRed : tokens.textMuted,
                  width: 1.6,
                ),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      task.title,
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w500,
                        color: (isDone || isUpcoming)
                            ? tokens.textMuted
                            : tokens.textPrimary,
                        decoration:
                            isDone ? TextDecoration.lineThrough : null,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Wrap(
                      spacing: 8,
                      runSpacing: 2,
                      children: [
                        if (task.repeatType != DailyRepeatType.daily)
                          Text(
                            repeatLabel,
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w500,
                              color: tokens.accent,
                            ),
                          ),
                        if (isUpcoming)
                          Text(
                            '下次 ${KedaDateUtils.shortMonthDay(task.dueDate)}',
                            style: TextStyle(
                              fontSize: 11.5,
                              color: tokens.textMuted,
                            ),
                          ),
                        if (isOverdue)
                          Text(
                            '逾期 ${presentation.overdueDays} 天（原定 ${KedaDateUtils.shortMonthDay(task.dueDate)}）',
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                              color: tokens.overdueRed,
                            ),
                          ),
                        if (task.reminderTime != null)
                          Text(
                            '${task.reminderTime}${task.reminders.isNotEmpty ? ' · ${task.reminders.length}条提醒' : ''}',
                            style: TextStyle(
                              fontSize: 11.5,
                              color: tokens.textSecondary,
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _EmptyDailyHint extends StatelessWidget {
  const _EmptyDailyHint({required this.onAdd});
  final VoidCallback onAdd;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 42, horizontal: 20),
      alignment: Alignment.center,
      child: Column(
        children: [
          Icon(Icons.check_circle_outline, size: 42, color: tokens.textMuted),
          const SizedBox(height: 10),
          Text(
            '还没有每日清单任务',
            style: TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w600,
              color: tokens.textSecondary,
            ),
          ),
          const SizedBox(height: 4),
          Text(
            '每天自动刷新；前一天没完成会自动显示逾期，勾完立刻切回今日。',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, color: tokens.textMuted),
          ),
          const SizedBox(height: 14),
          FilledButton(onPressed: onAdd, child: const Text('创建第一条每日任务')),
        ],
      ),
    );
  }
}

class _DailyTaskEditorSheet extends StatefulWidget {
  const _DailyTaskEditorSheet({required this.store, this.existing});
  final AppStore store;
  final DailyTask? existing;

  @override
  State<_DailyTaskEditorSheet> createState() => _DailyTaskEditorSheetState();
}

class _DailyTaskEditorSheetState extends State<_DailyTaskEditorSheet> {
  static const List<(int, String)> _weekdayOptions = [
    (1, '周一'),
    (2, '周二'),
    (3, '周三'),
    (4, '周四'),
    (5, '周五'),
    (6, '周六'),
    (7, '周日'),
  ];

  late final TextEditingController _titleCtrl;
  late final TextEditingController _notesCtrl;
  final FocusNode _titleFocus = FocusNode();
  late DailyRepeatType _repeatType;
  late List<int> _repeatWeekdays;
  late int _repeatMonthDay;
  String? _reminderTime;
  late List<ReminderRule> _reminders;
  String? _titleError;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _titleCtrl = TextEditingController(text: widget.existing?.title ?? '');
    _notesCtrl = TextEditingController(text: widget.existing?.notes ?? '');
    final todayDt = KedaDateUtils.parseDateUtc(widget.store.today);
    _repeatType = widget.existing?.repeatType ?? DailyRepeatType.daily;
    _repeatWeekdays = (widget.existing?.repeatWeekdays.isNotEmpty ?? false)
        ? [...widget.existing!.repeatWeekdays]
        : [todayDt.weekday];
    _repeatMonthDay = widget.existing?.repeatMonthDay ?? todayDt.day;
    _reminderTime = widget.existing?.reminderTime;
    _reminders = [...(widget.existing?.reminders ?? const [])];
    if (widget.existing == null) {
      focusAfterRouteTransition(context, _titleFocus);
    }
  }

  @override
  void dispose() {
    _titleFocus.dispose();
    _titleCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return KeyboardInsetSheet(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Text(
                  widget.existing == null ? '新增每日清单' : '编辑每日清单',
                  style: const TextStyle(
                    fontSize: 17,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const Spacer(),
                if (widget.existing != null)
                  IconButton(
                    icon: Icon(
                      Icons.delete_outline,
                      color: context.tokens.overdueRed,
                    ),
                    onPressed: () async {
                      await widget.store.deleteDailyTask(widget.existing!);
                      if (context.mounted) Navigator.pop(context);
                    },
                  ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _titleCtrl,
              focusNode: _titleFocus,
              maxLength: 200,
              onChanged: (_) {
                if (_titleError != null) setState(() => _titleError = null);
              },
              decoration: InputDecoration(
                hintText: '例如：背 30 个单词 / 晚间复盘',
                errorText: _titleError,
                counterText: '',
              ),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _notesCtrl,
              maxLines: 2,
              maxLength: 5000,
              decoration: const InputDecoration(
                hintText: '备注（可选）',
                counterText: '',
              ),
            ),
            const SizedBox(height: 12),
            Text(
              '重复规则',
              style: TextStyle(
                fontSize: 13.5,
                fontWeight: FontWeight.w600,
                color: context.tokens.textPrimary,
              ),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final entry in const [
                  (DailyRepeatType.daily, '每日重复（默认）'),
                  (DailyRepeatType.workday, '工作日（避开调休）'),
                  (DailyRepeatType.weekly, '每周自定义'),
                  (DailyRepeatType.monthly, '每月几号'),
                ])
                  ChoiceChip(
                    label: Text(entry.$2),
                    selected: _repeatType == entry.$1,
                    onSelected: (_) {
                      setState(() {
                        _repeatType = entry.$1;
                        if (_repeatType == DailyRepeatType.weekly &&
                            _repeatWeekdays.isEmpty) {
                          _repeatWeekdays = [
                            KedaDateUtils.parseDateUtc(widget.store.today).weekday,
                          ];
                        }
                      });
                    },
                  ),
              ],
            ),
            if (_repeatType == DailyRepeatType.workday) ...[
              const SizedBox(height: 6),
              Text(
                '法定节假日自动跳过，调休补班日自动包含。',
                style: TextStyle(
                  fontSize: 12,
                  color: context.tokens.textMuted,
                ),
              ),
            ],
            if (_repeatType == DailyRepeatType.weekly) ...[
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final (dayNum, label) in _weekdayOptions)
                    FilterChip(
                      label: Text(label),
                      selected: _repeatWeekdays.contains(dayNum),
                      onSelected: (selected) {
                        setState(() {
                          if (selected) {
                            _repeatWeekdays = {
                              ..._repeatWeekdays,
                              dayNum,
                            }.toList()
                              ..sort();
                          } else if (_repeatWeekdays.length > 1) {
                            _repeatWeekdays = _repeatWeekdays
                                .where((d) => d != dayNum)
                                .toList();
                          }
                        });
                      },
                    ),
                ],
              ),
            ],
            if (_repeatType == DailyRepeatType.monthly) ...[
              const SizedBox(height: 8),
              Row(
                children: [
                  const Text('每月重复日期', style: TextStyle(fontSize: 13.5)),
                  const Spacer(),
                  DropdownButton<int>(
                    value: _repeatMonthDay,
                    items: [
                      for (var d = 1; d <= 31; d++)
                        DropdownMenuItem(value: d, child: Text('每月 $d 号')),
                    ],
                    onChanged: (v) {
                      if (v != null) setState(() => _repeatMonthDay = v);
                    },
                  ),
                ],
              ),
              Text(
                '遇到 2 月或小月没有该日期时，自动在该月最后一天重复。',
                style: TextStyle(
                  fontSize: 12,
                  color: context.tokens.textMuted,
                ),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                const Text('提醒时刻', style: TextStyle(fontSize: 14)),
                const Spacer(),
                if (_reminderTime != null)
                  IconButton(
                    icon: const Icon(Icons.close, size: 18),
                    onPressed: () => setState(() {
                      _reminderTime = null;
                      _reminders = [];
                    }),
                  ),
                OutlinedButton(
                  onPressed: () async {
                    final initial = _reminderTime != null
                        ? TimeOfDay(
                            hour: int.parse(_reminderTime!.split(':')[0]),
                            minute: int.parse(_reminderTime!.split(':')[1]),
                          )
                        : const TimeOfDay(hour: 21, minute: 0);
                    final picked = await showTimePicker(
                      context: context,
                      initialTime: initial,
                    );
                    if (picked != null) {
                      setState(() {
                        _reminderTime =
                            '${KedaDateUtils.pad2(picked.hour)}:${KedaDateUtils.pad2(picked.minute)}';
                        if (_reminders.isEmpty) {
                          _reminders = [
                            const ReminderRule(
                              triggerType: ReminderTriggerType.onTime,
                            ),
                          ];
                        }
                      });
                    }
                  },
                  child: Text(_reminderTime ?? '设置时间'),
                ),
              ],
            ),
            if (_reminderTime != null) ...[
              const SizedBox(height: 8),
              ReminderRulesEditor(
                label: '提醒规则（支持到点 / 提前分钟 / 提前小时）',
                rules: _reminders,
                allowBeforeDays: false,
                onChanged: (next) => setState(() => _reminders = next),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _saving
                  ? null
                  : () async {
                      final trimmed = _titleCtrl.text.trim();
                      if (trimmed.isEmpty) {
                        setState(() => _titleError = '请输入任务标题');
                        return;
                      }
                      setState(() => _saving = true);
                      try {
                        await widget.store.saveDailyTask(
                          existing: widget.existing,
                          title: trimmed,
                          notes: _notesCtrl.text,
                          repeatType: _repeatType,
                          repeatWeekdays: _repeatType == DailyRepeatType.weekly
                              ? _repeatWeekdays
                              : const [],
                          repeatMonthDay: _repeatType == DailyRepeatType.monthly
                              ? _repeatMonthDay
                              : null,
                          reminderTime: _reminderTime,
                          reminders:
                              _reminderTime == null ? const [] : _reminders,
                        );
                        if (context.mounted) Navigator.pop(context, trimmed);
                      } finally {
                        if (mounted) setState(() => _saving = false);
                      }
                    },
              child: Text(_saving ? '保存中…' : '保存'),
            ),
          ],
        ),
      ),
    );
  }
}
