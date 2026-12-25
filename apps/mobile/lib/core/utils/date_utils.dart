class KedaDateUtils {
  static String pad2(int n) => n < 10 ? '0$n' : '$n';

  static String formatDate(int year, int month, int day) =>
      '$year-${pad2(month)}-${pad2(day)}';

  static String fromDateTime(DateTime dt) =>
      formatDate(dt.year, dt.month, dt.day);

  static bool isValidDateStr(String dateStr) {
    return tryParseDateUtc(dateStr) != null;
  }

  static DateTime? tryParseDateUtc(String dateStr) {
    final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(dateStr);
    if (match == null) return null;
    final y = int.parse(match.group(1)!);
    final m = int.parse(match.group(2)!);
    final d = int.parse(match.group(3)!);
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    final dt = DateTime.utc(y, m, d);
    if (dt.year != y || dt.month != m || dt.day != d) return null;
    return dt;
  }

  static DateTime parseDateUtc(String dateStr) {
    final dt = tryParseDateUtc(dateStr);
    if (dt == null) {
      throw FormatException('Invalid calendar date: $dateStr');
    }
    return dt;
  }

  static String addDays(String dateStr, int delta) {
    final d = parseDateUtc(dateStr).add(Duration(days: delta));
    return formatDate(d.year, d.month, d.day);
  }

  static int diffDays(String dateA, String dateB) {
    return parseDateUtc(dateA).difference(parseDateUtc(dateB)).inDays;
  }

  /// 0 = Sunday ... 6 = Saturday
  static int weekdaySun0(String dateStr) {
    final wd = parseDateUtc(dateStr).weekday; // 1=Mon..7=Sun
    return wd == 7 ? 0 : wd;
  }

  static int daysInSolarMonth(int year, int month) {
    return DateTime.utc(year, month + 1, 0).day;
  }

  static String logicalToday({DateTime? now, int rolloverHour = 0}) {
    final current = now ?? DateTime.now();
    final adjusted = current.subtract(Duration(hours: rolloverHour));
    return formatDate(adjusted.year, adjusted.month, adjusted.day);
  }

  static DateTime combineLocalDateTime(String dateStr, String timeStr) {
    final dParts = dateStr.split('-');
    final tParts = timeStr.split(':');
    return DateTime(
      int.parse(dParts[0]),
      int.parse(dParts[1]),
      int.parse(dParts[2]),
      int.parse(tParts[0]),
      int.parse(tParts[1]),
    );
  }

  static String shortMonthDay(String dateStr) {
    final parts = dateStr.split('-');
    if (parts.length != 3) return dateStr;
    return '${parts[1]}-${parts[2]}';
  }
}
