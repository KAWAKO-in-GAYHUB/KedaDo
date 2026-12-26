import 'package:material_ui/material_ui.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../core/utils/date_utils.dart';

class ReminderRulesEditor extends StatelessWidget {
  const ReminderRulesEditor({
    super.key,
    required this.label,
    required this.rules,
    required this.allowBeforeDays,
    required this.onChanged,
  });

  final String label;
  final List<ReminderRule> rules;
  final bool allowBeforeDays;
  final ValueChanged<List<ReminderRule>> onChanged;

  Future<void> _addRule(BuildContext context) async {
    final added = await showDialog<ReminderRule>(
      context: context,
      builder: (_) => _AddReminderDialog(allowBeforeDays: allowBeforeDays),
    );
    if (added != null) {
      onChanged([...rules, added]);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Expanded(
              child: Text(
                label,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: tokens.textSecondary,
                ),
              ),
            ),
            const SizedBox(width: 8),
            TextButton.icon(
              onPressed: () => _addRule(context),
              icon: const Icon(Icons.add_alarm, size: 16),
              label: const Text('添加提醒'),
              style: TextButton.styleFrom(
                visualDensity: VisualDensity.compact,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              ),
            ),
          ],
        ),
        if (rules.isEmpty)
          Text(
            '未设置提醒',
            style: TextStyle(fontSize: 12.5, color: tokens.textMuted),
          )
        else
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (var i = 0; i < rules.length; i++)
                InputChip(
                  label: Text(
                    rules[i].describe(),
                    style: TextStyle(
                      fontSize: 12,
                      color: tokens.textPrimary,
                    ),
                  ),
                  deleteIconColor: tokens.textSecondary,
                  backgroundColor: tokens.accentSoft,
                  side: BorderSide.none,
                  visualDensity: VisualDensity.compact,
                  onDeleted: () {
                    final next = [...rules]..removeAt(i);
                    onChanged(next);
                  },
                ),
            ],
          ),
      ],
    );
  }
}

class _AddReminderDialog extends StatefulWidget {
  const _AddReminderDialog({required this.allowBeforeDays});
  final bool allowBeforeDays;

  @override
  State<_AddReminderDialog> createState() => _AddReminderDialogState();
}

class _AddReminderDialogState extends State<_AddReminderDialog> {
  ReminderTriggerType _type = ReminderTriggerType.onTime;
  final TextEditingController _valueCtrl = TextEditingController(text: '15');
  String _timeOfDay = '09:00';

  @override
  void dispose() {
    _valueCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final types = [
      ReminderTriggerType.onTime,
      ReminderTriggerType.beforeMinutes,
      ReminderTriggerType.beforeHours,
      if (widget.allowBeforeDays) ReminderTriggerType.beforeDays,
    ];

    String labelFor(ReminderTriggerType t) {
      switch (t) {
        case ReminderTriggerType.onTime:
          return '到点提醒';
        case ReminderTriggerType.beforeMinutes:
          return '提前 xx 分钟';
        case ReminderTriggerType.beforeHours:
          return '提前 xx 小时';
        case ReminderTriggerType.beforeDays:
          return '提前 xx 天';
      }
    }

    return AlertDialog(
      title: const Text('添加提醒规则', style: TextStyle(fontSize: 17)),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          DropdownButtonFormField<ReminderTriggerType>(
            initialValue: _type,
            decoration: const InputDecoration(labelText: '提醒方式'),
            items: types
                .map(
                  (t) => DropdownMenuItem(value: t, child: Text(labelFor(t))),
                )
                .toList(),
            onChanged: (v) {
              if (v == null) return;
              setState(() {
                _type = v;
                if (v == ReminderTriggerType.beforeMinutes) {
                  _valueCtrl.text = '15';
                } else if (v == ReminderTriggerType.beforeHours) {
                  _valueCtrl.text = '1';
                } else if (v == ReminderTriggerType.beforeDays) {
                  _valueCtrl.text = '1';
                }
              });
            },
          ),
          if (_type != ReminderTriggerType.onTime) ...[
            const SizedBox(height: 12),
            TextField(
              controller: _valueCtrl,
              keyboardType: TextInputType.number,
              decoration: InputDecoration(
                labelText: _type == ReminderTriggerType.beforeMinutes
                    ? '提前分钟数'
                    : _type == ReminderTriggerType.beforeHours
                        ? '提前小时数'
                        : '提前天数',
              ),
            ),
          ],
          if (_type == ReminderTriggerType.beforeDays) ...[
            const SizedBox(height: 12),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('当天提醒时刻', style: TextStyle(fontSize: 14)),
              trailing: TextButton(
                onPressed: () async {
                  final parts = _timeOfDay.split(':');
                  final picked = await showTimePicker(
                    context: context,
                    initialTime: TimeOfDay(
                      hour: int.parse(parts[0]),
                      minute: int.parse(parts[1]),
                    ),
                  );
                  if (picked != null) {
                    setState(() {
                      _timeOfDay =
                          '${KedaDateUtils.pad2(picked.hour)}:${KedaDateUtils.pad2(picked.minute)}';
                    });
                  }
                },
                child: Text(_timeOfDay),
              ),
            ),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: () {
            final offset = _type == ReminderTriggerType.onTime
                ? 0
                : (int.tryParse(_valueCtrl.text.trim()) ?? 1).clamp(1, 3650);
            Navigator.pop(
              context,
              ReminderRule(
                triggerType: _type,
                offsetValue: offset,
                timeOfDay: _type == ReminderTriggerType.beforeDays
                    ? _timeOfDay
                    : null,
              ),
            );
          },
          child: const Text('确定'),
        ),
      ],
    );
  }
}
