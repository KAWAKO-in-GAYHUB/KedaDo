import 'package:material_ui/material_ui.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../core/utils/date_utils.dart';
import '../../data/app_store.dart';
import '../common/keyboard_inset_sheet.dart';
import '../common/reminder_editor_sheet.dart';

class TodosPage extends StatefulWidget {
  const TodosPage({super.key, required this.store});
  final AppStore store;

  @override
  State<TodosPage> createState() => _TodosPageState();
}

class _TodosPageState extends State<TodosPage> {
  bool _showCompleted = false;

  Future<void> _openEditor({TodoItem? existing, String? initialDate}) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => TodoEditorSheet(
        store: widget.store,
        existing: existing,
        initialDate: initialDate,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final today = widget.store.today;
    final pending = widget.store.pendingTodos;
    final completed = widget.store.completedTodos;

    final overdue = pending
        .where((t) => t.dueDate != null && t.dueDate!.compareTo(today) < 0)
        .toList();
    final todayList = pending.where((t) => t.dueDate == today).toList();
    final upcoming = pending
        .where((t) => t.dueDate != null && t.dueDate!.compareTo(today) > 0)
        .toList();
    final inbox = pending.where((t) => t.dueDate == null).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('待办事项')),
      body: RefreshIndicator(
        onRefresh: () => widget.store.syncNow(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
        children: [
          if (pending.isEmpty && completed.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 20),
              alignment: Alignment.center,
              child: Column(
                children: [
                  Icon(Icons.inbox_outlined, size: 42, color: tokens.textMuted),
                  const SizedBox(height: 10),
                  Text(
                    '暂无非每日待办',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: tokens.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '有日期的待办会自动同步展示到桌面月历小组件中。',
                    style: TextStyle(fontSize: 12.5, color: tokens.textMuted),
                  ),
                  const SizedBox(height: 14),
                  FilledButton(
                    onPressed: () => _openEditor(),
                    child: const Text('新增一条待办'),
                  ),
                ],
              ),
            )
          else ...[
            if (overdue.isNotEmpty)
              _buildGroup('已逾期', overdue, tokens.overdueRed),
            if (todayList.isNotEmpty)
              _buildGroup('今天', todayList, tokens.accent),
            if (upcoming.isNotEmpty)
              _buildGroup('计划中', upcoming, tokens.textSecondary),
            if (inbox.isNotEmpty)
              _buildGroup('收集箱（无日期）', inbox, tokens.textMuted),
            if (completed.isNotEmpty) ...[
              const SizedBox(height: 8),
              InkWell(
                borderRadius: BorderRadius.circular(8),
                onTap: () => setState(() => _showCompleted = !_showCompleted),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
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
                        '已完成（${completed.length}）',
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
              if (_showCompleted)
                for (final item in completed)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: _TodoCard(
                      item: item,
                      today: today,
                      onToggle: () => widget.store.toggleTodo(item),
                      onTap: () => _openEditor(existing: item),
                    ),
                  ),
            ],
          ],
        ],
        ),
      ),
      floatingActionButton: FloatingActionButton(
        heroTag: 'fab_todo',
        onPressed: () => _openEditor(),
        child: const Icon(Icons.add),
      ),
    );
  }

  Widget _buildGroup(String title, List<TodoItem> items, Color color) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 6),
          child: Text(
            '$title · ${items.length}',
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w600,
              color: color,
            ),
          ),
        ),
        for (final item in items)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _TodoCard(
              item: item,
              today: widget.store.today,
              onToggle: () => widget.store.toggleTodo(item),
              onTap: () => _openEditor(existing: item),
            ),
          ),
      ],
    );
  }
}

class _TodoCard extends StatelessWidget {
  const _TodoCard({
    required this.item,
    required this.today,
    required this.onToggle,
    required this.onTap,
  });

  final TodoItem item;
  final String today;
  final VoidCallback onToggle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final isDone = item.status == TodoStatus.completed;
    final isOverdue =
        !isDone && item.dueDate != null && item.dueDate!.compareTo(today) < 0;

    Color priorityColor() {
      switch (item.priority) {
        case TodoPriority.high:
          return tokens.overdueRed;
        case TodoPriority.medium:
          return tokens.cumulativeAmber;
        case TodoPriority.low:
          return tokens.todoBlue;
        case TodoPriority.none:
          return tokens.textMuted;
      }
    }

    return Material(
      color: tokens.surfaceBg,
      borderRadius: BorderRadius.circular(tokens.cardRadius),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(tokens.cardRadius),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(tokens.cardRadius),
            border: Border.all(color: tokens.borderSubtle),
          ),
          child: Row(
            children: [
              Checkbox(
                value: isDone,
                onChanged: (_) => onToggle(),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(5),
                ),
                side: BorderSide(color: priorityColor(), width: 1.7),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      item.title,
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w500,
                        color: isDone ? tokens.textMuted : tokens.textPrimary,
                        decoration:
                            isDone ? TextDecoration.lineThrough : null,
                      ),
                    ),
                    if (item.dueDate != null || item.reminders.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Wrap(
                        spacing: 8,
                        children: [
                          if (item.dueDate != null)
                            Text(
                              '${item.dueDate}${item.dueTime != null ? ' ${item.dueTime}' : ''}',
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: isOverdue
                                    ? FontWeight.w600
                                    : FontWeight.w400,
                                color: isOverdue
                                    ? tokens.overdueRed
                                    : tokens.textSecondary,
                              ),
                            ),
                          if (item.reminders.isNotEmpty)
                            Text(
                              '${item.reminders.length} 条提醒',
                              style: TextStyle(
                                fontSize: 11.5,
                                color: tokens.accent,
                              ),
                            ),
                        ],
                      ),
                    ],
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

class TodoEditorSheet extends StatefulWidget {
  const TodoEditorSheet({
    super.key,
    required this.store,
    this.existing,
    this.initialDate,
  });

  final AppStore store;
  final TodoItem? existing;
  final String? initialDate;

  @override
  State<TodoEditorSheet> createState() => _TodoEditorSheetState();
}

class _TodoEditorSheetState extends State<TodoEditorSheet> {
  late final TextEditingController _titleCtrl;
  late final TextEditingController _notesCtrl;
  final FocusNode _titleFocus = FocusNode();
  String? _dueDate;
  String? _dueTime;
  late TodoPriority _priority;
  late List<ReminderRule> _reminders;
  late bool _showOnWidget;

  @override
  void initState() {
    super.initState();
    _titleCtrl = TextEditingController(text: widget.existing?.title ?? '');
    _notesCtrl = TextEditingController(text: widget.existing?.notes ?? '');
    _dueDate = widget.existing?.dueDate ?? widget.initialDate;
    _dueTime = widget.existing?.dueTime;
    _priority = widget.existing?.priority ?? TodoPriority.none;
    _reminders = [...(widget.existing?.reminders ?? const [])];
    _showOnWidget = widget.existing?.showOnWidget ?? true;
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
                  widget.existing == null ? '新增待办' : '编辑待办',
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
                      await widget.store.deleteTodo(widget.existing!);
                      if (context.mounted) Navigator.pop(context);
                    },
                  ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _titleCtrl,
              focusNode: _titleFocus,
              maxLength: 200,
              decoration: const InputDecoration(
                hintText: '待办事项标题',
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
                Expanded(
                  flex: 3,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 10,
                      ),
                    ),
                    onPressed: () async {
                      final now = DateTime.now();
                      final init = _dueDate != null
                          ? KedaDateUtils.parseDateUtc(_dueDate!)
                          : now;
                      final picked = await showDatePicker(
                        context: context,
                        initialDate: DateTime(init.year, init.month, init.day),
                        firstDate: DateTime(2000),
                        lastDate: DateTime(2100),
                      );
                      if (picked != null) {
                        setState(() {
                          _dueDate = KedaDateUtils.fromDateTime(picked);
                        });
                      }
                    },
                    icon: const Icon(Icons.calendar_today, size: 15),
                    label: Text(
                      _dueDate ?? '设置日期',
                      maxLines: 1,
                      softWrap: false,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
                if (_dueDate != null)
                  IconButton(
                    icon: const Icon(Icons.close, size: 18),
                    visualDensity: VisualDensity.compact,
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(
                      minWidth: 32,
                      minHeight: 32,
                    ),
                    onPressed: () => setState(() {
                      _dueDate = null;
                      _dueTime = null;
                      _reminders = [];
                    }),
                  ),
                const SizedBox(width: 6),
                Expanded(
                  flex: 2,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 10,
                      ),
                    ),
                    onPressed: _dueDate == null
                        ? null
                        : () async {
                            final picked = await showTimePicker(
                              context: context,
                              initialTime: _dueTime != null
                                  ? TimeOfDay(
                                      hour: int.parse(_dueTime!.split(':')[0]),
                                      minute:
                                          int.parse(_dueTime!.split(':')[1]),
                                    )
                                  : const TimeOfDay(hour: 9, minute: 0),
                            );
                            if (picked != null) {
                              setState(() {
                                _dueTime =
                                    '${KedaDateUtils.pad2(picked.hour)}:${KedaDateUtils.pad2(picked.minute)}';
                              });
                            }
                          },
                    icon: const Icon(Icons.access_time, size: 15),
                    label: Text(
                      _dueTime ?? '全天',
                      maxLines: 1,
                      softWrap: false,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                const Text('优先级', style: TextStyle(fontSize: 13.5)),
                const SizedBox(width: 12),
                for (final p in TodoPriority.values)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: ChoiceChip(
                      label: Text(p.label),
                      selected: _priority == p,
                      visualDensity: VisualDensity.compact,
                      onSelected: (_) => setState(() => _priority = p),
                    ),
                  ),
              ],
            ),
            if (_dueDate != null) ...[
              const SizedBox(height: 8),
              ReminderRulesEditor(
                label: '提醒规则（支持到点 / 提前分 / 提前时 / 提前天）',
                rules: _reminders,
                allowBeforeDays: true,
                onChanged: (next) => setState(() => _reminders = next),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('在桌面日历小组件中显示', style: TextStyle(fontSize: 14)),
                value: _showOnWidget,
                onChanged: (v) => setState(() => _showOnWidget = v),
              ),
            ],
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () async {
                if (_titleCtrl.text.trim().isEmpty) return;
                await widget.store.saveTodo(
                  existing: widget.existing,
                  title: _titleCtrl.text,
                  notes: _notesCtrl.text,
                  dueDate: _dueDate,
                  dueTime: _dueTime,
                  priority: _priority,
                  tags: widget.existing?.tags ?? const [],
                  reminders: _dueDate == null ? const [] : _reminders,
                  showOnWidget: _showOnWidget,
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
