import 'package:material_ui/material_ui.dart';
import '../../core/engines/daily_engine.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../core/utils/date_utils.dart';
import '../../data/app_store.dart';
import '../common/keyboard_inset_sheet.dart';
import '../common/reminder_editor_sheet.dart';

class DailyPage extends StatefulWidget {
  const DailyPage({super.key, required this.store});
  final AppStore store;

  @override
  State<DailyPage> createState() => _DailyPageState();
}

class _DailyPageState extends State<DailyPage> {
  bool _showCompleted = true;
  final Set<String> _busyTaskIds = <String>{};

  Future<void> _openEditor({DailyTask? existing}) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _DailyTaskEditorSheet(
        store: widget.store,
        existing: existing,
      ),
    );
  }

  Future<void> _onCheck(DailyTaskPresentation item) async {
    if (_busyTaskIds.contains(item.task.id)) return;
    _busyTaskIds.add(item.task.id);
    try {
      final res = await widget.store.completeDailyTask(item.task);
      if (!mounted) return;
      final msg = res.refreshedToToday
          ? '已补勾 ${KedaDateUtils.shortMonthDay(res.completedTargetDate)} 逾期项，已自动刷新为今日任务'
          : '已完成「${item.task.title}」，明日自动刷新';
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
    final total = overdue.length + dueToday.length + doneToday.length;

    return Scaffold(
      appBar: AppBar(
        title: const Text('每日清单'),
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

            if (total == 0)
              _EmptyDailyHint(onAdd: () => _openEditor())
            else ...[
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
                        Text(
                          '今日已完成（${doneToday.length}）· 明日自动刷新',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            color: tokens.textMuted,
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
  final VoidCallback onCheck;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final task = presentation.task;
    final isOverdue = presentation.state == DailyTaskViewState.overdue;
    final isDone = presentation.state == DailyTaskViewState.completedToday;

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
                onChanged: (_) => onCheck(),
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
                        color: isDone ? tokens.textMuted : tokens.textPrimary,
                        decoration:
                            isDone ? TextDecoration.lineThrough : null,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Wrap(
                      spacing: 8,
                      runSpacing: 2,
                      children: [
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
                            '每日 ${task.reminderTime}${task.reminders.isNotEmpty ? ' · ${task.reminders.length}条提醒' : ''}',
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
  late final TextEditingController _titleCtrl;
  late final TextEditingController _notesCtrl;
  final FocusNode _titleFocus = FocusNode();
  String? _reminderTime;
  late List<ReminderRule> _reminders;

  @override
  void initState() {
    super.initState();
    _titleCtrl = TextEditingController(text: widget.existing?.title ?? '');
    _notesCtrl = TextEditingController(text: widget.existing?.notes ?? '');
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
                    icon: const Icon(Icons.delete_outline, color: Colors.red),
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
              decoration: const InputDecoration(
                hintText: '例如：背 30 个单词 / 晚间复盘',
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
            Row(
              children: [
                const Text('每日提醒时刻', style: TextStyle(fontSize: 14)),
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
              onPressed: () async {
                if (_titleCtrl.text.trim().isEmpty) return;
                await widget.store.saveDailyTask(
                  existing: widget.existing,
                  title: _titleCtrl.text,
                  notes: _notesCtrl.text,
                  reminderTime: _reminderTime,
                  reminders: _reminderTime == null ? const [] : _reminders,
                );
                if (context.mounted) Navigator.pop(context);
              },
              child: const Text('保存'),
            ),
          ],
        ),
      ),
    );
  }
}
