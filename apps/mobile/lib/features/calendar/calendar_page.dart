import 'package:material_ui/material_ui.dart';
import '../../core/engines/calendar_engine.dart';
import '../../core/models/models.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../data/app_store.dart';
import '../todos/todos_page.dart';

class CalendarPage extends StatelessWidget {
  const CalendarPage({super.key, required this.store});
  final AppStore store;

  static const _weekHeaders = ['一', '二', '三', '四', '五', '六', '日'];

  Color _colorForKind(AppThemeTokens tokens, String kind) {
    switch (kind) {
      case 'birthday':
        return tokens.birthdayPink;
      case 'anniversary_countdown':
        return tokens.anniversaryPurple;
      case 'anniversary_cumulative':
        return tokens.cumulativeAmber;
      default:
        return tokens.todoBlue;
    }
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final snap = store.currentMonthSnapshot;
    final selectedCell = store.selectedDayCell;

    return Scaffold(
      appBar: AppBar(
        title: Text('${snap.year}年${snap.month}月'),
        actions: [
          IconButton(
            tooltip: '上个月',
            onPressed: () => store.shiftCalendarMonth(-1),
            icon: const Icon(Icons.chevron_left),
          ),
          TextButton(
            onPressed: store.jumpToToday,
            child: const Text('今'),
          ),
          IconButton(
            tooltip: '下个月',
            onPressed: () => store.shiftCalendarMonth(1),
            icon: const Icon(Icons.chevron_right),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () => store.syncNow(),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 96),
        children: [
          // 月历卡片（与 Android 桌面小组件信息结构完全一致）
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: tokens.surfaceBg,
              borderRadius: BorderRadius.circular(tokens.cardRadius),
              border: Border.all(color: tokens.borderSubtle),
            ),
            child: Column(
              children: [
                Row(
                  children: [
                    for (var i = 0; i < 7; i++)
                      Expanded(
                        child: Center(
                          child: Text(
                            _weekHeaders[i],
                            style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w600,
                              color: i >= 5
                                  ? tokens.overdueRed
                                  : tokens.textMuted,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 6),
                GridView.builder(
                  shrinkWrap: true,
                  physics: const NeverScrollableScrollPhysics(),
                  itemCount: snap.cells.length,
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 7,
                    childAspectRatio: 0.78,
                    mainAxisSpacing: 3,
                    crossAxisSpacing: 2,
                  ),
                  itemBuilder: (_, idx) {
                    final cell = snap.cells[idx];
                    final isSelected = cell.date == store.selectedDate;
                    return _MonthCellWidget(
                      cell: cell,
                      isSelected: isSelected,
                      colorForKind: (k) => _colorForKind(tokens, k),
                      onTap: () => store.selectDate(cell.date),
                    );
                  },
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),

          // 当日详情面板（非每日待办 + 生日 + 纪念日）
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: tokens.surfaceBg,
              borderRadius: BorderRadius.circular(tokens.cardRadius),
              border: Border.all(color: tokens.borderSubtle),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${selectedCell.date} · 农历${selectedCell.lunarFullText}',
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                              color: tokens.textPrimary,
                            ),
                          ),
                          const SizedBox(height: 3),
                          Wrap(
                            spacing: 6,
                            children: [
                              if (selectedCell.statutoryBadge != null)
                                _TinyTag(
                                  text:
                                      '${selectedCell.statutoryBadge!.label} · ${selectedCell.statutoryName ?? ''}',
                                  color: selectedCell.statutoryBadge ==
                                          HolidayBadgeType.off
                                      ? tokens.holidayOffGreen
                                      : tokens.holidayWorkGray,
                                ),
                              if (selectedCell.solarTerm != null)
                                _TinyTag(
                                  text: '节气 · ${selectedCell.solarTerm}',
                                  color: tokens.accent,
                                ),
                              for (final f in selectedCell.festivals.where(
                                (name) => name != selectedCell.statutoryName,
                              ))
                                _TinyTag(text: f, color: tokens.overdueRed),
                            ],
                          ),
                        ],
                      ),
                    ),
                    FilledButton.tonalIcon(
                      onPressed: () {
                        showModalBottomSheet<void>(
                          context: context,
                          isScrollControlled: true,
                          useSafeArea: true,
                          builder: (_) => TodoEditorSheet(
                            store: store,
                            initialDate: selectedCell.date,
                          ),
                        );
                      },
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text('加待办'),
                      style: FilledButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                      ),
                    ),
                  ],
                ),
                const Divider(height: 20),
                if (selectedCell.reminders.isEmpty)
                  Text(
                    '当天无非每日待办、生日或纪念日提醒',
                    style: TextStyle(fontSize: 13, color: tokens.textMuted),
                  )
                else
                  for (final r in selectedCell.reminders)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Row(
                        children: [
                          Container(
                            width: 8,
                            height: 8,
                            decoration: BoxDecoration(
                              color: _colorForKind(tokens, r.kind),
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              r.title,
                              style: TextStyle(
                                fontSize: 14,
                                color: r.completed
                                    ? tokens.textMuted
                                    : tokens.textPrimary,
                                decoration: r.completed
                                    ? TextDecoration.lineThrough
                                    : null,
                              ),
                            ),
                          ),
                          if (r.time != null)
                            Text(
                              r.time!,
                              style: TextStyle(
                                fontSize: 12,
                                color: tokens.textSecondary,
                              ),
                            ),
                        ],
                      ),
                    ),
              ],
            ),
          ),
        ],
      ),
      ),
    );
  }
}

class _MonthCellWidget extends StatelessWidget {
  const _MonthCellWidget({
    required this.cell,
    required this.isSelected,
    required this.colorForKind,
    required this.onTap,
  });

  final CalendarMonthCell cell;
  final bool isSelected;
  final Color Function(String kind) colorForKind;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final opacity = cell.inCurrentMonth ? 1.0 : 0.35;

    Color subLabelColor() {
      if (cell.subLabelType == 'festival') return tokens.overdueRed;
      if (cell.subLabelType == 'solar_term') return tokens.accent;
      return isSelected ? tokens.textSecondary : tokens.textMuted;
    }

    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Opacity(
        opacity: opacity,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 3),
          decoration: BoxDecoration(
            color: isSelected
                ? tokens.accentSoft
                : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
            border: isSelected
                ? Border.all(color: tokens.accent, width: 1.2)
                : null,
          ),
          child: Stack(
            children: [
              // 右上角中国大陆法定节假日「休/班」角标
              if (cell.statutoryBadge != null)
                Positioned(
                  right: 1,
                  top: 0,
                  child: Text(
                    cell.statutoryBadge!.label,
                    style: TextStyle(
                      fontSize: 8.5,
                      fontWeight: FontWeight.w700,
                      color: cell.statutoryBadge == HolidayBadgeType.off
                          ? tokens.holidayOffGreen
                          : tokens.holidayWorkGray,
                    ),
                  ),
                ),
              Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Container(
                    width: 24,
                    height: 24,
                    alignment: Alignment.center,
                    decoration: cell.isToday
                        ? BoxDecoration(
                            color: tokens.accent,
                            shape: BoxShape.circle,
                          )
                        : null,
                    child: Text(
                      '${cell.day}',
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight:
                            cell.isToday ? FontWeight.w700 : FontWeight.w600,
                        color: cell.isToday
                            ? tokens.onAccent
                            : cell.isWeekend
                                ? tokens.textSecondary
                                : tokens.textPrimary,
                      ),
                    ),
                  ),
                  const SizedBox(height: 1),
                  Text(
                    cell.subLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 9.5,
                      color: subLabelColor(),
                    ),
                  ),
                  const SizedBox(height: 2),
                  if (cell.reminders.isNotEmpty)
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        for (final r in cell.reminders.take(3))
                          Container(
                            width: 4.5,
                            height: 4.5,
                            margin: const EdgeInsets.symmetric(horizontal: 1),
                            decoration: BoxDecoration(
                              color: colorForKind(r.kind),
                              shape: BoxShape.circle,
                            ),
                          ),
                      ],
                    )
                  else
                    const SizedBox(height: 4.5),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _TinyTag extends StatelessWidget {
  const _TinyTag({required this.text, required this.color});
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 11,
          fontWeight: FontWeight.w600,
          color: color,
        ),
      ),
    );
  }
}
