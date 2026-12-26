import 'package:material_ui/material_ui.dart';
import '../../core/engines/special_day_engine.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../core/utils/date_utils.dart';
import '../../data/app_store.dart';
import '../common/keyboard_inset_sheet.dart';
import '../common/reminder_editor_sheet.dart';

class SpecialDaysPage extends StatefulWidget {
  const SpecialDaysPage({super.key, required this.store});
  final AppStore store;

  @override
  State<SpecialDaysPage> createState() => _SpecialDaysPageState();
}

class _SpecialDaysPageState extends State<SpecialDaysPage> {
  String _filter = 'all';

  Future<void> _openEditor({SpecialDay? existing}) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _SpecialDayEditorSheet(
        store: widget.store,
        existing: existing,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final all = widget.store.evaluatedSpecialDays;
    final filtered = _filter == 'all'
        ? all
        : all.where((e) => e.item.type.wire == _filter).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('纪念日与生日')),
      body: RefreshIndicator(
        onRefresh: () => widget.store.syncNow(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
        children: [
          SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'all', label: Text('全部')),
              ButtonSegment(value: 'birthday', label: Text('生日')),
              ButtonSegment(value: 'anniversary', label: Text('纪念日')),
            ],
            selected: {_filter},
            onSelectionChanged: (s) => setState(() => _filter = s.first),
          ),
          const SizedBox(height: 12),
          if (filtered.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 20),
              alignment: Alignment.center,
              child: Column(
                children: [
                  Icon(Icons.cake_outlined, size: 42, color: tokens.textMuted),
                  const SizedBox(height: 10),
                  Text(
                    '还没有记录生日或纪念日',
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: tokens.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '支持农历/公历；纪念日可同时设置倒数日与累计日双重提醒。',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 12.5, color: tokens.textMuted),
                  ),
                  const SizedBox(height: 14),
                  FilledButton(
                    onPressed: () => _openEditor(),
                    child: const Text('添加重要日子'),
                  ),
                ],
              ),
            )
          else
            for (final ev in filtered)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: _SpecialDayCard(
                  evaluation: ev,
                  onTap: () => _openEditor(existing: ev.item),
                ),
              ),
          ],
        ),
      ),
      floatingActionButton: FloatingActionButton(
        heroTag: 'fab_special',
        onPressed: () => _openEditor(),
        child: const Icon(Icons.add),
      ),
    );
  }
}

class _SpecialDayCard extends StatelessWidget {
  const _SpecialDayCard({required this.evaluation, required this.onTap});
  final SpecialDayEvaluation evaluation;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final item = evaluation.item;
    final isBirthday = item.type == SpecialDayType.birthday;
    final badgeColor =
        isBirthday ? tokens.birthdayPink : tokens.anniversaryPurple;
    final badgeSoft =
        isBirthday ? tokens.birthdaySoft : tokens.anniversarySoft;

    return Material(
      color: tokens.surfaceBg,
      borderRadius: BorderRadius.circular(tokens.cardRadius),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(tokens.cardRadius),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(tokens.cardRadius),
            border: Border.all(color: tokens.borderSubtle),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: badgeSoft,
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      '${item.type.label} · ${item.calendarType.label}',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w600,
                        color: badgeColor,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      item.title,
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                        color: tokens.textPrimary,
                      ),
                    ),
                  ),
                  Text(
                    SpecialDayEngine.formatOriginDisplay(item),
                    style: TextStyle(fontSize: 11.5, color: tokens.textMuted),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              if (evaluation.countdown != null)
                Container(
                  width: double.infinity,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: badgeSoft,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          evaluation.countdown!.label,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w600,
                            color: badgeColor,
                          ),
                        ),
                      ),
                      Text(
                        evaluation.countdown!.nextOccurrenceDate,
                        style: TextStyle(
                          fontSize: 11.5,
                          color: tokens.textSecondary,
                        ),
                      ),
                    ],
                  ),
                ),
              if (evaluation.cumulative != null) ...[
                const SizedBox(height: 6),
                Container(
                  width: double.infinity,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(
                    color: tokens.cumulativeSoft,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        evaluation.cumulative!.label,
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          color: tokens.cumulativeAmber,
                        ),
                      ),
                      if (evaluation.cumulative!.nextMilestone != null) ...[
                        const SizedBox(height: 2),
                        Text(
                          '${evaluation.cumulative!.nextMilestone!.label}（${evaluation.cumulative!.nextMilestone!.date}）',
                          style: TextStyle(
                            fontSize: 11.5,
                            color: tokens.textSecondary,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _SpecialDayEditorSheet extends StatefulWidget {
  const _SpecialDayEditorSheet({required this.store, this.existing});
  final AppStore store;
  final SpecialDay? existing;

  @override
  State<_SpecialDayEditorSheet> createState() => _SpecialDayEditorSheetState();
}

class _SpecialDayEditorSheetState extends State<_SpecialDayEditorSheet> {
  late final TextEditingController _titleCtrl;
  late final TextEditingController _notesCtrl;
  late final TextEditingController _yearCtrl;
  late final TextEditingController _intervalCtrl;
  late final TextEditingController _milestonesCtrl;

  late SpecialDayType _type;
  late CalendarType _calendarType;
  late int _month;
  late int _day;
  late bool _isLeapMonth;
  late bool _enableCountdown;
  late bool _enableCumulative;
  late bool _includeStartDay;
  late bool _showOnWidget;
  late String _defaultReminderTime;
  late List<ReminderRule> _countdownReminders;
  late List<ReminderRule> _cumulativeReminders;
  String? _validationError;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    _titleCtrl = TextEditingController(text: e?.title ?? '');
    _notesCtrl = TextEditingController(text: e?.notes ?? '');
    // 区分新建默认值与已有记录空值：编辑无年份生日时不再强填今年
    _yearCtrl = TextEditingController(
      text: e == null
          ? DateTime.now().year.toString()
          : (e.originYear?.toString() ?? ''),
    );
    // 区分新建默认值与已有记录空值：仅自定义里程碑的纪念日编辑时不再强填 100
    _intervalCtrl = TextEditingController(
      text: e == null
          ? '100'
          : (e.cumulativeIntervalDays?.toString() ?? ''),
    );
    _milestonesCtrl = TextEditingController(
      text: e != null ? e.cumulativeMilestones.join(', ') : '100, 520, 1000',
    );
    _type = e?.type ?? SpecialDayType.anniversary;
    _calendarType = e?.calendarType ?? CalendarType.solar;
    _month = e?.originMonth ?? DateTime.now().month;
    _day = e?.originDay ?? DateTime.now().day;
    _isLeapMonth = e?.isLeapMonth ?? false;
    _enableCountdown = e?.enableCountdown ?? true;
    _enableCumulative = e?.enableCumulative ?? false;
    _includeStartDay = e?.cumulativeIncludeStartDay ?? false;
    _showOnWidget = e?.showOnWidget ?? true;
    _defaultReminderTime = e?.defaultReminderTime ?? '09:00';
    _countdownReminders = [
      ...(e?.countdownReminders ??
          const [
            ReminderRule(
              triggerType: ReminderTriggerType.beforeDays,
              offsetValue: 1,
              timeOfDay: '09:00',
            ),
            ReminderRule(triggerType: ReminderTriggerType.onTime),
          ]),
    ];
    _cumulativeReminders = [
      ...(e?.cumulativeReminders ??
          const [ReminderRule(triggerType: ReminderTriggerType.onTime)]),
    ];
  }

  @override
  void dispose() {
    _titleCtrl.dispose();
    _notesCtrl.dispose();
    _yearCtrl.dispose();
    _intervalCtrl.dispose();
    _milestonesCtrl.dispose();
    super.dispose();
  }

  int _maxDayForSelection() {
    if (_calendarType == CalendarType.lunar) return 30;
    final parsedYear = int.tryParse(_yearCtrl.text.trim());
    final checkYear =
        (parsedYear != null && parsedYear >= 1900 && parsedYear <= 2100)
            ? parsedYear
            : 2024; // 未填年份时按闰年允许 2 月 29 日
    return DateTime.utc(checkYear, _month + 1, 0).day;
  }

  @override
  Widget build(BuildContext context) {
    final maxDay = _maxDayForSelection();
    if (_day > maxDay) _day = maxDay;

    return KeyboardInsetSheet(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Text(
                  widget.existing == null ? '新增重要日子' : '编辑重要日子',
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
                      await widget.store.deleteSpecialDay(widget.existing!);
                      if (context.mounted) Navigator.pop(context);
                    },
                  ),
              ],
            ),
            const SizedBox(height: 10),
            SegmentedButton<SpecialDayType>(
              segments: const [
                ButtonSegment(
                  value: SpecialDayType.birthday,
                  label: Text('生日'),
                ),
                ButtonSegment(
                  value: SpecialDayType.anniversary,
                  label: Text('纪念日'),
                ),
              ],
              selected: {_type},
              onSelectionChanged: (s) => setState(() {
                _type = s.first;
                if (_type == SpecialDayType.birthday) {
                  _enableCountdown = true;
                }
              }),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _titleCtrl,
              maxLength: 200,
              decoration: InputDecoration(
                counterText: '',
                hintText: _type == SpecialDayType.birthday
                    ? '例如：妈妈 / 好友小明'
                    : '例如：恋爱纪念日 / 结婚纪念日',
              ),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _notesCtrl,
              maxLines: 2,
              maxLength: 5000,
              decoration: const InputDecoration(
                counterText: '',
                hintText: '备注（可选）',
              ),
            ),
            const SizedBox(height: 10),
            SegmentedButton<CalendarType>(
              segments: const [
                ButtonSegment(value: CalendarType.solar, label: Text('公历')),
                ButtonSegment(value: CalendarType.lunar, label: Text('农历')),
              ],
              selected: {_calendarType},
              onSelectionChanged: (s) =>
                  setState(() => _calendarType = s.first),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  flex: 4,
                  child: TextField(
                    controller: _yearCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(
                      labelText: '年份（可空）',
                      hintText: '2024',
                      contentPadding:
                          EdgeInsets.symmetric(horizontal: 10, vertical: 12),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  flex: 3,
                  child: DropdownButtonFormField<int>(
                    initialValue: _month,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: '月',
                      contentPadding:
                          EdgeInsets.symmetric(horizontal: 10, vertical: 12),
                    ),
                    items: List.generate(
                      12,
                      (i) => DropdownMenuItem(
                        value: i + 1,
                        child: Text(
                          '${i + 1}月',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                    onChanged: (v) {
                      if (v != null) setState(() => _month = v);
                    },
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  flex: 3,
                  child: DropdownButtonFormField<int>(
                    initialValue: _day,
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: '日',
                      contentPadding:
                          EdgeInsets.symmetric(horizontal: 10, vertical: 12),
                    ),
                    items: List.generate(
                      maxDay,
                      (i) => DropdownMenuItem(
                        value: i + 1,
                        child: Text(
                          '${i + 1}日',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                    onChanged: (v) {
                      if (v != null) setState(() => _day = v);
                    },
                  ),
                ),
              ],
            ),
            if (_calendarType == CalendarType.lunar)
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('闰月出生/起始（无闰月年份自动按正月初同日计算）',
                    style: TextStyle(fontSize: 13)),
                value: _isLeapMonth,
                onChanged: (v) => setState(() => _isLeapMonth = v ?? false),
              ),
            const SizedBox(height: 8),
            Row(
              children: [
                const Text('当天默认提醒时刻', style: TextStyle(fontSize: 13.5)),
                const Spacer(),
                OutlinedButton(
                  onPressed: () async {
                    final parts = _defaultReminderTime.split(':');
                    final picked = await showTimePicker(
                      context: context,
                      initialTime: TimeOfDay(
                        hour: int.parse(parts[0]),
                        minute: int.parse(parts[1]),
                      ),
                    );
                    if (picked != null) {
                      setState(() {
                        _defaultReminderTime =
                            '${KedaDateUtils.pad2(picked.hour)}:${KedaDateUtils.pad2(picked.minute)}';
                      });
                    }
                  },
                  child: Text(_defaultReminderTime),
                ),
              ],
            ),
            const Divider(height: 20),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('开启倒数日模式',
                  style: TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
              subtitle: const Text('例如：还有 10 天是恋爱 2 周年 / 生日',
                  style: TextStyle(fontSize: 12)),
              value: _enableCountdown,
              onChanged: (v) => setState(() => _enableCountdown = v),
            ),
            if (_enableCountdown)
              ReminderRulesEditor(
                label: '倒数日提醒规则',
                rules: _countdownReminders,
                allowBeforeDays: true,
                onChanged: (next) => setState(() => _countdownReminders = next),
              ),
            if (_type == SpecialDayType.anniversary) ...[
              const Divider(height: 20),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('同时开启累计日模式',
                    style:
                        TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                subtitle: const Text('例如：已经在一起 100 天（需填写起始年份）',
                    style: TextStyle(fontSize: 12)),
                value: _enableCumulative,
                onChanged: (v) => setState(() => _enableCumulative = v),
              ),
              if (_enableCumulative) ...[
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('起始当天算第 1 天（不勾选则按间隔天数算）',
                      style: TextStyle(fontSize: 13)),
                  value: _includeStartDay,
                  onChanged: (v) =>
                      setState(() => _includeStartDay = v ?? false),
                ),
                Row(
                  children: [
                    Expanded(
                      flex: 4,
                      child: TextField(
                        controller: _intervalCtrl,
                        keyboardType: TextInputType.number,
                        decoration: const InputDecoration(
                          labelText: '周期天数',
                          hintText: '每100天',
                          contentPadding: EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 12,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      flex: 6,
                      child: TextField(
                        controller: _milestonesCtrl,
                        decoration: const InputDecoration(
                          labelText: '自定义里程碑天数',
                          hintText: '100, 520, 1000',
                          contentPadding: EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 12,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                ReminderRulesEditor(
                  label: '累计日里程碑提醒规则',
                  rules: _cumulativeReminders,
                  allowBeforeDays: true,
                  onChanged: (next) =>
                      setState(() => _cumulativeReminders = next),
                ),
              ],
            ],
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('在桌面日历小组件中显示', style: TextStyle(fontSize: 14)),
              value: _showOnWidget,
              onChanged: (v) => setState(() => _showOnWidget = v),
            ),
            if (_validationError != null) ...[
              const SizedBox(height: 6),
              Text(
                _validationError!,
                style: TextStyle(
                  color: context.tokens.overdueRed,
                  fontSize: 12.5,
                ),
              ),
            ],
            const SizedBox(height: 12),
            FilledButton(
              onPressed: () async {
                final title = _titleCtrl.text.trim();
                if (title.isEmpty) {
                  setState(() => _validationError = '请输入名称');
                  return;
                }
                final rawYear = _yearCtrl.text.trim();
                int? parsedYear;
                if (rawYear.isNotEmpty) {
                  parsedYear = int.tryParse(rawYear);
                  if (parsedYear == null || parsedYear < 1900 || parsedYear > 2100) {
                    setState(() => _validationError = '年份需在 1900 ~ 2100 之间（或留空）');
                    return;
                  }
                }
                final rawInterval = _intervalCtrl.text.trim();
                int? interval;
                if (rawInterval.isNotEmpty) {
                  interval = int.tryParse(rawInterval);
                  if (interval == null || interval < 1 || interval > 36500) {
                    setState(() => _validationError = '周期天数需在 1 ~ 36500 之间（或留空）');
                    return;
                  }
                }
                final rawMilestones = _milestonesCtrl.text.trim();
                final milestones = <int>[];
                if (rawMilestones.isNotEmpty) {
                  final tokens = rawMilestones
                      .split(RegExp(r'[,，\s]+'))
                      .where((s) => s.isNotEmpty)
                      .toList();
                  for (final token in tokens) {
                    final n = int.tryParse(token);
                    if (n == null || n < 1 || n > 100000) {
                      setState(
                        () => _validationError =
                            '自定义里程碑「$token」无效，请填写 1 ~ 100000 之间的正整数（逗号分隔）',
                      );
                      return;
                    }
                    milestones.add(n);
                  }
                }
                final uniqueMilestones = milestones.toSet().toList()..sort();

                final validMaxDay = _calendarType == CalendarType.lunar
                    ? 30
                    : DateTime.utc(parsedYear ?? 2024, _month + 1, 0).day;
                if (_day > validMaxDay) {
                  setState(
                    () => _validationError =
                        '所选公历日期不存在（${parsedYear ?? '该年'}年$_month月最多 $validMaxDay 天）',
                  );
                  return;
                }

                setState(() => _validationError = null);
                await widget.store.saveSpecialDay(
                  existing: widget.existing,
                  title: title,
                  notes: _notesCtrl.text,
                  type: _type,
                  calendarType: _calendarType,
                  originYear: parsedYear,
                  originMonth: _month,
                  originDay: _day,
                  isLeapMonth:
                      _calendarType == CalendarType.lunar && _isLeapMonth,
                  leapMonthPolicy: widget.existing?.leapMonthPolicy ??
                      LeapMonthPolicy.leapThenNormal,
                  enableCountdown: _enableCountdown,
                  enableCumulative: _type == SpecialDayType.anniversary &&
                      _enableCumulative &&
                      parsedYear != null,
                  cumulativeIncludeStartDay: _includeStartDay,
                  cumulativeIntervalDays: interval,
                  cumulativeMilestones: uniqueMilestones,
                  countdownReminders: _countdownReminders,
                  cumulativeReminders: _cumulativeReminders,
                  defaultReminderTime: _defaultReminderTime,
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
