import '../models/models.dart';

class FixedSolarFestival {
  const FixedSolarFestival(this.month, this.day, this.name);
  final int month;
  final int day;
  final String name;
}

class NthWeekdayFestival {
  const NthWeekdayFestival(this.month, this.weekdaySun0, this.nth, this.name);
  final int month;
  final int weekdaySun0;
  final int nth;
  final String name;
}

class FixedLunarFestival {
  const FixedLunarFestival(this.month, this.day, this.name);
  final int month;
  final int day; // 0 = 腊月最后一天（除夕）
  final String name;
}

const List<FixedSolarFestival> fixedSolarFestivals = [
  FixedSolarFestival(1, 1, '元旦'),
  FixedSolarFestival(2, 14, '情人节'),
  FixedSolarFestival(3, 8, '妇女节'),
  FixedSolarFestival(3, 12, '植树节'),
  FixedSolarFestival(4, 1, '愚人节'),
  FixedSolarFestival(5, 1, '劳动节'),
  FixedSolarFestival(5, 4, '青年节'),
  FixedSolarFestival(6, 1, '儿童节'),
  FixedSolarFestival(7, 1, '建党节'),
  FixedSolarFestival(8, 1, '建军节'),
  FixedSolarFestival(9, 10, '教师节'),
  FixedSolarFestival(10, 1, '国庆节'),
  FixedSolarFestival(10, 31, '万圣夜'),
  FixedSolarFestival(11, 1, '万圣节'),
  FixedSolarFestival(12, 24, '平安夜'),
  FixedSolarFestival(12, 25, '圣诞节'),
];

const List<NthWeekdayFestival> nthWeekdayFestivals = [
  NthWeekdayFestival(5, 0, 2, '母亲节'),
  NthWeekdayFestival(6, 0, 3, '父亲节'),
  NthWeekdayFestival(11, 4, 4, '感恩节'),
];

const List<FixedLunarFestival> fixedLunarFestivals = [
  FixedLunarFestival(1, 1, '春节'),
  FixedLunarFestival(1, 15, '元宵节'),
  FixedLunarFestival(2, 2, '龙抬头'),
  FixedLunarFestival(5, 5, '端午节'),
  FixedLunarFestival(7, 7, '七夕'),
  FixedLunarFestival(7, 15, '中元节'),
  FixedLunarFestival(8, 15, '中秋节'),
  FixedLunarFestival(9, 9, '重阳节'),
  FixedLunarFestival(12, 8, '腊八节'),
  FixedLunarFestival(12, 23, '北方小年'),
  FixedLunarFestival(12, 24, '南方小年'),
  FixedLunarFestival(12, 0, '除夕'),
];

Map<String, StatutoryDayEntry> _buildMap(
  List<(String, String, HolidayBadgeType)> items,
) {
  return {
    for (final (date, name, type) in items)
      date: StatutoryDayEntry(date: date, name: name, type: type),
  };
}

final Map<int, HolidayYearSchedule> builtinCnHolidays = {
  2025: HolidayYearSchedule(
    year: 2025,
    source: '国务院办公厅关于2025年部分节假日安排的通知',
    days: _buildMap([
      ('2025-01-01', '元旦', HolidayBadgeType.off),
      ('2025-01-26', '春节调休', HolidayBadgeType.work),
      ('2025-01-28', '春节', HolidayBadgeType.off),
      ('2025-01-29', '春节', HolidayBadgeType.off),
      ('2025-01-30', '春节', HolidayBadgeType.off),
      ('2025-01-31', '春节', HolidayBadgeType.off),
      ('2025-02-01', '春节', HolidayBadgeType.off),
      ('2025-02-02', '春节', HolidayBadgeType.off),
      ('2025-02-03', '春节', HolidayBadgeType.off),
      ('2025-02-04', '春节', HolidayBadgeType.off),
      ('2025-02-08', '春节调休', HolidayBadgeType.work),
      ('2025-04-04', '清明节', HolidayBadgeType.off),
      ('2025-04-05', '清明节', HolidayBadgeType.off),
      ('2025-04-06', '清明节', HolidayBadgeType.off),
      ('2025-04-27', '劳动节调休', HolidayBadgeType.work),
      ('2025-05-01', '劳动节', HolidayBadgeType.off),
      ('2025-05-02', '劳动节', HolidayBadgeType.off),
      ('2025-05-03', '劳动节', HolidayBadgeType.off),
      ('2025-05-04', '劳动节', HolidayBadgeType.off),
      ('2025-05-05', '劳动节', HolidayBadgeType.off),
      ('2025-05-31', '端午节', HolidayBadgeType.off),
      ('2025-06-01', '端午节', HolidayBadgeType.off),
      ('2025-06-02', '端午节', HolidayBadgeType.off),
      ('2025-09-28', '国庆中秋调休', HolidayBadgeType.work),
      ('2025-10-01', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-02', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-03', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-04', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-05', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-06', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-07', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-08', '国庆中秋', HolidayBadgeType.off),
      ('2025-10-11', '国庆中秋调休', HolidayBadgeType.work),
    ]),
  ),
  2026: HolidayYearSchedule(
    year: 2026,
    source: '国务院办公厅关于2026年部分节假日安排的通知',
    days: _buildMap([
      ('2026-01-01', '元旦', HolidayBadgeType.off),
      ('2026-01-02', '元旦', HolidayBadgeType.off),
      ('2026-01-03', '元旦', HolidayBadgeType.off),
      ('2026-01-04', '元旦调休', HolidayBadgeType.work),
      ('2026-02-14', '春节调休', HolidayBadgeType.work),
      ('2026-02-15', '春节', HolidayBadgeType.off),
      ('2026-02-16', '春节', HolidayBadgeType.off),
      ('2026-02-17', '春节', HolidayBadgeType.off),
      ('2026-02-18', '春节', HolidayBadgeType.off),
      ('2026-02-19', '春节', HolidayBadgeType.off),
      ('2026-02-20', '春节', HolidayBadgeType.off),
      ('2026-02-21', '春节', HolidayBadgeType.off),
      ('2026-02-22', '春节', HolidayBadgeType.off),
      ('2026-02-23', '春节', HolidayBadgeType.off),
      ('2026-02-28', '春节调休', HolidayBadgeType.work),
      ('2026-04-04', '清明节', HolidayBadgeType.off),
      ('2026-04-05', '清明节', HolidayBadgeType.off),
      ('2026-04-06', '清明节', HolidayBadgeType.off),
      ('2026-05-01', '劳动节', HolidayBadgeType.off),
      ('2026-05-02', '劳动节', HolidayBadgeType.off),
      ('2026-05-03', '劳动节', HolidayBadgeType.off),
      ('2026-05-04', '劳动节', HolidayBadgeType.off),
      ('2026-05-05', '劳动节', HolidayBadgeType.off),
      ('2026-05-09', '劳动节调休', HolidayBadgeType.work),
      ('2026-06-19', '端午节', HolidayBadgeType.off),
      ('2026-06-20', '端午节', HolidayBadgeType.off),
      ('2026-06-21', '端午节', HolidayBadgeType.off),
      ('2026-09-20', '国庆节调休', HolidayBadgeType.work),
      ('2026-09-25', '中秋节', HolidayBadgeType.off),
      ('2026-09-26', '中秋节', HolidayBadgeType.off),
      ('2026-09-27', '中秋节', HolidayBadgeType.off),
      ('2026-10-01', '国庆节', HolidayBadgeType.off),
      ('2026-10-02', '国庆节', HolidayBadgeType.off),
      ('2026-10-03', '国庆节', HolidayBadgeType.off),
      ('2026-10-04', '国庆节', HolidayBadgeType.off),
      ('2026-10-05', '国庆节', HolidayBadgeType.off),
      ('2026-10-06', '国庆节', HolidayBadgeType.off),
      ('2026-10-07', '国庆节', HolidayBadgeType.off),
      ('2026-10-10', '国庆节调休', HolidayBadgeType.work),
    ]),
  ),
  2027: HolidayYearSchedule(
    year: 2027,
    source: '国务院办公厅关于2027年部分节假日安排的通知',
    days: _buildMap([
      ('2027-01-01', '元旦', HolidayBadgeType.off),
      ('2027-01-02', '元旦', HolidayBadgeType.off),
      ('2027-01-03', '元旦', HolidayBadgeType.off),
      ('2027-01-31', '春节调休', HolidayBadgeType.work),
      ('2027-02-05', '春节', HolidayBadgeType.off),
      ('2027-02-06', '春节', HolidayBadgeType.off),
      ('2027-02-07', '春节', HolidayBadgeType.off),
      ('2027-02-08', '春节', HolidayBadgeType.off),
      ('2027-02-09', '春节', HolidayBadgeType.off),
      ('2027-02-10', '春节', HolidayBadgeType.off),
      ('2027-02-11', '春节', HolidayBadgeType.off),
      ('2027-02-12', '春节', HolidayBadgeType.off),
      ('2027-02-13', '春节', HolidayBadgeType.off),
      ('2027-02-14', '春节调休', HolidayBadgeType.work),
      ('2027-04-03', '清明节', HolidayBadgeType.off),
      ('2027-04-04', '清明节', HolidayBadgeType.off),
      ('2027-04-05', '清明节', HolidayBadgeType.off),
      ('2027-05-01', '劳动节', HolidayBadgeType.off),
      ('2027-05-02', '劳动节', HolidayBadgeType.off),
      ('2027-05-03', '劳动节', HolidayBadgeType.off),
      ('2027-05-04', '劳动节', HolidayBadgeType.off),
      ('2027-05-05', '劳动节', HolidayBadgeType.off),
      ('2027-05-08', '劳动节调休', HolidayBadgeType.work),
      ('2027-06-09', '端午节', HolidayBadgeType.off),
      ('2027-09-15', '中秋节', HolidayBadgeType.off),
      ('2027-09-26', '国庆节调休', HolidayBadgeType.work),
      ('2027-10-01', '国庆节', HolidayBadgeType.off),
      ('2027-10-02', '国庆节', HolidayBadgeType.off),
      ('2027-10-03', '国庆节', HolidayBadgeType.off),
      ('2027-10-04', '国庆节', HolidayBadgeType.off),
      ('2027-10-05', '国庆节', HolidayBadgeType.off),
      ('2027-10-06', '国庆节', HolidayBadgeType.off),
      ('2027-10-07', '国庆节', HolidayBadgeType.off),
      ('2027-10-09', '国庆节调休', HolidayBadgeType.work),
    ]),
  ),
};

StatutoryDayEntry? getStatutoryDayBadge(
  String dateStr, {
  Map<int, HolidayYearSchedule>? overrides,
}) {
  final year = int.tryParse(dateStr.substring(0, 4));
  if (year == null) return null;
  final schedule = overrides?[year] ?? builtinCnHolidays[year];
  return schedule?.days[dateStr];
}
