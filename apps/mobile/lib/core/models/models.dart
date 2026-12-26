import 'dart:convert';

enum ReminderTriggerType {
  onTime('on_time'),
  beforeMinutes('before_minutes'),
  beforeHours('before_hours'),
  beforeDays('before_days');

  const ReminderTriggerType(this.wire);
  final String wire;

  static ReminderTriggerType fromWire(String raw) {
    return ReminderTriggerType.values.firstWhere(
      (e) => e.wire == raw,
      orElse: () => ReminderTriggerType.onTime,
    );
  }
}

class ReminderRule {
  const ReminderRule({
    required this.triggerType,
    this.offsetValue = 0,
    this.timeOfDay,
  });

  final ReminderTriggerType triggerType;
  final int offsetValue;
  final String? timeOfDay;

  String describe() {
    switch (triggerType) {
      case ReminderTriggerType.onTime:
        return '到点提醒';
      case ReminderTriggerType.beforeMinutes:
        return '提前 $offsetValue 分钟';
      case ReminderTriggerType.beforeHours:
        return '提前 $offsetValue 小时';
      case ReminderTriggerType.beforeDays:
        final t = timeOfDay != null ? ' ($timeOfDay)' : '';
        return '提前 $offsetValue 天$t';
    }
  }

  Map<String, dynamic> toJson() => {
        'triggerType': triggerType.wire,
        'offsetValue': offsetValue,
        if (timeOfDay != null) 'timeOfDay': timeOfDay,
      };

  factory ReminderRule.fromJson(Map<String, dynamic> json) {
    return ReminderRule(
      triggerType: ReminderTriggerType.fromWire(
        (json['triggerType'] ?? 'on_time') as String,
      ),
      offsetValue: (json['offsetValue'] as num?)?.toInt() ?? 0,
      timeOfDay: json['timeOfDay'] as String?,
    );
  }

  static List<ReminderRule> listFromJsonString(String raw) {
    try {
      final list = jsonDecode(raw) as List<dynamic>;
      return list
          .map((e) => ReminderRule.fromJson(Map<String, dynamic>.from(e as Map)))
          .toList();
    } catch (_) {
      return [];
    }
  }

  static String listToJsonString(List<ReminderRule> rules) {
    return jsonEncode(rules.map((e) => e.toJson()).toList());
  }
}

enum TodoPriority {
  none('none', '无'),
  low('low', '低'),
  medium('medium', '中'),
  high('high', '高');

  const TodoPriority(this.wire, this.label);
  final String wire;
  final String label;

  static TodoPriority fromWire(String raw) => TodoPriority.values.firstWhere(
        (e) => e.wire == raw,
        orElse: () => TodoPriority.none,
      );
}

enum TodoStatus {
  pending('pending'),
  completed('completed');

  const TodoStatus(this.wire);
  final String wire;

  static TodoStatus fromWire(String raw) =>
      raw == 'completed' ? TodoStatus.completed : TodoStatus.pending;
}

enum SpecialDayType {
  birthday('birthday', '生日'),
  anniversary('anniversary', '纪念日');

  const SpecialDayType(this.wire, this.label);
  final String wire;
  final String label;

  static SpecialDayType fromWire(String raw) =>
      raw == 'birthday' ? SpecialDayType.birthday : SpecialDayType.anniversary;
}

enum CalendarType {
  solar('solar', '公历'),
  lunar('lunar', '农历');

  const CalendarType(this.wire, this.label);
  final String wire;
  final String label;

  static CalendarType fromWire(String raw) =>
      raw == 'lunar' ? CalendarType.lunar : CalendarType.solar;
}

enum LeapMonthPolicy {
  leapThenNormal('leap_then_normal'),
  normalOnly('normal_only');

  const LeapMonthPolicy(this.wire);
  final String wire;

  static LeapMonthPolicy fromWire(String raw) =>
      raw == 'normal_only' ? LeapMonthPolicy.normalOnly : LeapMonthPolicy.leapThenNormal;
}

enum DailyRepeatType {
  daily('daily', '每日重复'),
  workday('workday', '工作日重复'),
  weekly('weekly', '自定义每周重复'),
  monthly('monthly', '每月指定日期重复');

  const DailyRepeatType(this.wire, this.label);
  final String wire;
  final String label;

  static DailyRepeatType fromWire(String raw) => DailyRepeatType.values.firstWhere(
        (e) => e.wire == raw,
        orElse: () => DailyRepeatType.daily,
      );
}

class DailyTask {
  const DailyTask({
    required this.id,
    required this.title,
    this.notes = '',
    required this.dueDate,
    this.repeatType = DailyRepeatType.daily,
    this.repeatWeekdays = const [],
    this.repeatMonthDay,
    this.reminderTime,
    this.reminders = const [],
    this.isArchived = false,
    this.sortOrder = 0,
    required this.createdAt,
    required this.updatedAt,
    this.deletedAt,
  });

  final String id;
  final String title;
  final String notes;
  final String dueDate;
  final DailyRepeatType repeatType;
  final List<int> repeatWeekdays;
  final int? repeatMonthDay;
  final String? reminderTime;
  final List<ReminderRule> reminders;
  final bool isArchived;
  final int sortOrder;
  final int createdAt;
  final int updatedAt;
  final int? deletedAt;

  DailyTask copyWith({
    String? title,
    String? notes,
    String? dueDate,
    DailyRepeatType? repeatType,
    List<int>? repeatWeekdays,
    int? Function()? repeatMonthDay,
    String? Function()? reminderTime,
    List<ReminderRule>? reminders,
    bool? isArchived,
    int? sortOrder,
    int? updatedAt,
    int? Function()? deletedAt,
  }) {
    return DailyTask(
      id: id,
      title: title ?? this.title,
      notes: notes ?? this.notes,
      dueDate: dueDate ?? this.dueDate,
      repeatType: repeatType ?? this.repeatType,
      repeatWeekdays: repeatWeekdays ?? this.repeatWeekdays,
      repeatMonthDay:
          repeatMonthDay != null ? repeatMonthDay() : this.repeatMonthDay,
      reminderTime: reminderTime != null ? reminderTime() : this.reminderTime,
      reminders: reminders ?? this.reminders,
      isArchived: isArchived ?? this.isArchived,
      sortOrder: sortOrder ?? this.sortOrder,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      deletedAt: deletedAt != null ? deletedAt() : this.deletedAt,
    );
  }

  Map<String, dynamic> toSyncJson() => {
        'id': id,
        'title': title,
        'notes': notes,
        'dueDate': dueDate,
        'repeatType': repeatType.wire,
        'repeatWeekdays': repeatWeekdays,
        'repeatMonthDay': repeatMonthDay,
        'reminderTime': reminderTime,
        'reminders': reminders.map((e) => e.toJson()).toList(),
        'isArchived': isArchived,
        'sortOrder': sortOrder,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
        'deletedAt': deletedAt,
      };

  static List<int> _parseWeekdays(dynamic raw) {
    if (raw is! List) return const [];
    final set = <int>{};
    for (final e in raw) {
      final n = (e as num?)?.toInt();
      if (n != null && n >= 1 && n <= 7) set.add(n);
    }
    final list = set.toList()..sort();
    return list;
  }

  static List<int> _parseWeekdaysJson(String raw) {
    try {
      return _parseWeekdays(jsonDecode(raw));
    } catch (_) {
      return const [];
    }
  }

  factory DailyTask.fromSyncJson(Map<String, dynamic> json) => DailyTask(
        id: json['id'] as String,
        title: json['title'] as String,
        notes: (json['notes'] as String?) ?? '',
        dueDate: json['dueDate'] as String,
        repeatType: DailyRepeatType.fromWire(
          (json['repeatType'] as String?) ?? 'daily',
        ),
        repeatWeekdays: _parseWeekdays(json['repeatWeekdays']),
        repeatMonthDay: (json['repeatMonthDay'] as num?)?.toInt(),
        reminderTime: json['reminderTime'] as String?,
        reminders: ((json['reminders'] as List<dynamic>?) ?? [])
            .map((e) => ReminderRule.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList(),
        isArchived: (json['isArchived'] as bool?) ?? false,
        sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
        createdAt: (json['createdAt'] as num).toInt(),
        updatedAt: (json['updatedAt'] as num).toInt(),
        deletedAt: (json['deletedAt'] as num?)?.toInt(),
      );

  Map<String, Object?> toDbRow() => {
        'id': id,
        'title': title,
        'notes': notes,
        'due_date': dueDate,
        'repeat_type': repeatType.wire,
        'repeat_weekdays_json': jsonEncode(repeatWeekdays),
        'repeat_month_day': repeatMonthDay,
        'reminder_time': reminderTime,
        'reminders_json': ReminderRule.listToJsonString(reminders),
        'is_archived': isArchived ? 1 : 0,
        'sort_order': sortOrder,
        'created_at': createdAt,
        'updated_at': updatedAt,
        'deleted_at': deletedAt,
      };

  factory DailyTask.fromDbRow(Map<String, Object?> row) => DailyTask(
        id: row['id'] as String,
        title: row['title'] as String,
        notes: (row['notes'] as String?) ?? '',
        dueDate: row['due_date'] as String,
        repeatType: DailyRepeatType.fromWire(
          (row['repeat_type'] as String?) ?? 'daily',
        ),
        repeatWeekdays: _parseWeekdaysJson(
          (row['repeat_weekdays_json'] as String?) ?? '[]',
        ),
        repeatMonthDay: row['repeat_month_day'] as int?,
        reminderTime: row['reminder_time'] as String?,
        reminders: ReminderRule.listFromJsonString(
          (row['reminders_json'] as String?) ?? '[]',
        ),
        isArchived: ((row['is_archived'] as int?) ?? 0) != 0,
        sortOrder: (row['sort_order'] as int?) ?? 0,
        createdAt: row['created_at'] as int,
        updatedAt: row['updated_at'] as int,
        deletedAt: row['deleted_at'] as int?,
      );
}

class DailyTaskLog {
  const DailyTaskLog({
    required this.id,
    required this.taskId,
    required this.targetDate,
    required this.completedAt,
    required this.createdAt,
    required this.updatedAt,
    this.deletedAt,
  });

  final String id;
  final String taskId;
  final String targetDate;
  final int completedAt;
  final int createdAt;
  final int updatedAt;
  final int? deletedAt;

  Map<String, dynamic> toSyncJson() => {
        'id': id,
        'taskId': taskId,
        'targetDate': targetDate,
        'completedAt': completedAt,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
        'deletedAt': deletedAt,
      };

  factory DailyTaskLog.fromSyncJson(Map<String, dynamic> json) => DailyTaskLog(
        id: json['id'] as String,
        taskId: json['taskId'] as String,
        targetDate: json['targetDate'] as String,
        completedAt: (json['completedAt'] as num).toInt(),
        createdAt: (json['createdAt'] as num).toInt(),
        updatedAt: (json['updatedAt'] as num).toInt(),
        deletedAt: (json['deletedAt'] as num?)?.toInt(),
      );

  Map<String, Object?> toDbRow() => {
        'id': id,
        'task_id': taskId,
        'target_date': targetDate,
        'completed_at': completedAt,
        'created_at': createdAt,
        'updated_at': updatedAt,
        'deleted_at': deletedAt,
      };

  factory DailyTaskLog.fromDbRow(Map<String, Object?> row) => DailyTaskLog(
        id: row['id'] as String,
        taskId: row['task_id'] as String,
        targetDate: row['target_date'] as String,
        completedAt: row['completed_at'] as int,
        createdAt: row['created_at'] as int,
        updatedAt: row['updated_at'] as int,
        deletedAt: row['deleted_at'] as int?,
      );
}

class TodoItem {
  const TodoItem({
    required this.id,
    required this.title,
    this.notes = '',
    this.dueDate,
    this.dueTime,
    this.isAllDay = true,
    this.status = TodoStatus.pending,
    this.completedAt,
    this.priority = TodoPriority.none,
    this.tags = const [],
    this.reminders = const [],
    this.showOnWidget = true,
    required this.createdAt,
    required this.updatedAt,
    this.deletedAt,
  });

  final String id;
  final String title;
  final String notes;
  final String? dueDate;
  final String? dueTime;
  final bool isAllDay;
  final TodoStatus status;
  final int? completedAt;
  final TodoPriority priority;
  final List<String> tags;
  final List<ReminderRule> reminders;
  final bool showOnWidget;
  final int createdAt;
  final int updatedAt;
  final int? deletedAt;

  TodoItem copyWith({
    String? title,
    String? notes,
    String? Function()? dueDate,
    String? Function()? dueTime,
    bool? isAllDay,
    TodoStatus? status,
    int? Function()? completedAt,
    TodoPriority? priority,
    List<String>? tags,
    List<ReminderRule>? reminders,
    bool? showOnWidget,
    int? updatedAt,
    int? Function()? deletedAt,
  }) {
    return TodoItem(
      id: id,
      title: title ?? this.title,
      notes: notes ?? this.notes,
      dueDate: dueDate != null ? dueDate() : this.dueDate,
      dueTime: dueTime != null ? dueTime() : this.dueTime,
      isAllDay: isAllDay ?? this.isAllDay,
      status: status ?? this.status,
      completedAt: completedAt != null ? completedAt() : this.completedAt,
      priority: priority ?? this.priority,
      tags: tags ?? this.tags,
      reminders: reminders ?? this.reminders,
      showOnWidget: showOnWidget ?? this.showOnWidget,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      deletedAt: deletedAt != null ? deletedAt() : this.deletedAt,
    );
  }

  Map<String, dynamic> toSyncJson() => {
        'id': id,
        'title': title,
        'notes': notes,
        'dueDate': dueDate,
        'dueTime': dueTime,
        'isAllDay': isAllDay,
        'status': status.wire,
        'completedAt': completedAt,
        'priority': priority.wire,
        'tags': tags,
        'reminders': reminders.map((e) => e.toJson()).toList(),
        'showOnWidget': showOnWidget,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
        'deletedAt': deletedAt,
      };

  factory TodoItem.fromSyncJson(Map<String, dynamic> json) => TodoItem(
        id: json['id'] as String,
        title: json['title'] as String,
        notes: (json['notes'] as String?) ?? '',
        dueDate: json['dueDate'] as String?,
        dueTime: json['dueTime'] as String?,
        isAllDay: (json['isAllDay'] as bool?) ?? true,
        status: TodoStatus.fromWire((json['status'] as String?) ?? 'pending'),
        completedAt: (json['completedAt'] as num?)?.toInt(),
        priority: TodoPriority.fromWire((json['priority'] as String?) ?? 'none'),
        tags: ((json['tags'] as List<dynamic>?) ?? []).map((e) => e.toString()).toList(),
        reminders: ((json['reminders'] as List<dynamic>?) ?? [])
            .map((e) => ReminderRule.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList(),
        showOnWidget: (json['showOnWidget'] as bool?) ?? true,
        createdAt: (json['createdAt'] as num).toInt(),
        updatedAt: (json['updatedAt'] as num).toInt(),
        deletedAt: (json['deletedAt'] as num?)?.toInt(),
      );

  Map<String, Object?> toDbRow() => {
        'id': id,
        'title': title,
        'notes': notes,
        'due_date': dueDate,
        'due_time': dueTime,
        'is_all_day': isAllDay ? 1 : 0,
        'status': status.wire,
        'completed_at': completedAt,
        'priority': priority.wire,
        'tags_json': jsonEncode(tags),
        'reminders_json': ReminderRule.listToJsonString(reminders),
        'show_on_widget': showOnWidget ? 1 : 0,
        'created_at': createdAt,
        'updated_at': updatedAt,
        'deleted_at': deletedAt,
      };

  factory TodoItem.fromDbRow(Map<String, Object?> row) {
    List<String> parsedTags = [];
    try {
      parsedTags = (jsonDecode((row['tags_json'] as String?) ?? '[]') as List<dynamic>)
          .map((e) => e.toString())
          .toList();
    } catch (_) {}
    return TodoItem(
      id: row['id'] as String,
      title: row['title'] as String,
      notes: (row['notes'] as String?) ?? '',
      dueDate: row['due_date'] as String?,
      dueTime: row['due_time'] as String?,
      isAllDay: ((row['is_all_day'] as int?) ?? 1) != 0,
      status: TodoStatus.fromWire((row['status'] as String?) ?? 'pending'),
      completedAt: row['completed_at'] as int?,
      priority: TodoPriority.fromWire((row['priority'] as String?) ?? 'none'),
      tags: parsedTags,
      reminders: ReminderRule.listFromJsonString(
        (row['reminders_json'] as String?) ?? '[]',
      ),
      showOnWidget: ((row['show_on_widget'] as int?) ?? 1) != 0,
      createdAt: row['created_at'] as int,
      updatedAt: row['updated_at'] as int,
      deletedAt: row['deleted_at'] as int?,
    );
  }
}

class SpecialDay {
  const SpecialDay({
    required this.id,
    required this.title,
    this.notes = '',
    required this.type,
    required this.calendarType,
    this.originYear,
    required this.originMonth,
    required this.originDay,
    this.isLeapMonth = false,
    this.leapMonthPolicy = LeapMonthPolicy.leapThenNormal,
    this.enableCountdown = true,
    this.enableCumulative = false,
    this.cumulativeIncludeStartDay = false,
    this.cumulativeIntervalDays,
    this.cumulativeMilestones = const [],
    this.countdownReminders = const [],
    this.cumulativeReminders = const [],
    this.defaultReminderTime = '09:00',
    this.showOnWidget = true,
    required this.createdAt,
    required this.updatedAt,
    this.deletedAt,
  });

  final String id;
  final String title;
  final String notes;
  final SpecialDayType type;
  final CalendarType calendarType;
  final int? originYear;
  final int originMonth;
  final int originDay;
  final bool isLeapMonth;
  final LeapMonthPolicy leapMonthPolicy;
  final bool enableCountdown;
  final bool enableCumulative;
  final bool cumulativeIncludeStartDay;
  final int? cumulativeIntervalDays;
  final List<int> cumulativeMilestones;
  final List<ReminderRule> countdownReminders;
  final List<ReminderRule> cumulativeReminders;
  final String defaultReminderTime;
  final bool showOnWidget;
  final int createdAt;
  final int updatedAt;
  final int? deletedAt;

  SpecialDay copyWith({
    String? title,
    String? notes,
    SpecialDayType? type,
    CalendarType? calendarType,
    int? Function()? originYear,
    int? originMonth,
    int? originDay,
    bool? isLeapMonth,
    LeapMonthPolicy? leapMonthPolicy,
    bool? enableCountdown,
    bool? enableCumulative,
    bool? cumulativeIncludeStartDay,
    int? Function()? cumulativeIntervalDays,
    List<int>? cumulativeMilestones,
    List<ReminderRule>? countdownReminders,
    List<ReminderRule>? cumulativeReminders,
    String? defaultReminderTime,
    bool? showOnWidget,
    int? updatedAt,
    int? Function()? deletedAt,
  }) {
    return SpecialDay(
      id: id,
      title: title ?? this.title,
      notes: notes ?? this.notes,
      type: type ?? this.type,
      calendarType: calendarType ?? this.calendarType,
      originYear: originYear != null ? originYear() : this.originYear,
      originMonth: originMonth ?? this.originMonth,
      originDay: originDay ?? this.originDay,
      isLeapMonth: isLeapMonth ?? this.isLeapMonth,
      leapMonthPolicy: leapMonthPolicy ?? this.leapMonthPolicy,
      enableCountdown: enableCountdown ?? this.enableCountdown,
      enableCumulative: enableCumulative ?? this.enableCumulative,
      cumulativeIncludeStartDay:
          cumulativeIncludeStartDay ?? this.cumulativeIncludeStartDay,
      cumulativeIntervalDays: cumulativeIntervalDays != null
          ? cumulativeIntervalDays()
          : this.cumulativeIntervalDays,
      cumulativeMilestones: cumulativeMilestones ?? this.cumulativeMilestones,
      countdownReminders: countdownReminders ?? this.countdownReminders,
      cumulativeReminders: cumulativeReminders ?? this.cumulativeReminders,
      defaultReminderTime: defaultReminderTime ?? this.defaultReminderTime,
      showOnWidget: showOnWidget ?? this.showOnWidget,
      createdAt: createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      deletedAt: deletedAt != null ? deletedAt() : this.deletedAt,
    );
  }

  Map<String, dynamic> toSyncJson() => {
        'id': id,
        'title': title,
        'notes': notes,
        'type': type.wire,
        'calendarType': calendarType.wire,
        'originYear': originYear,
        'originMonth': originMonth,
        'originDay': originDay,
        'isLeapMonth': isLeapMonth,
        'leapMonthPolicy': leapMonthPolicy.wire,
        'enableCountdown': enableCountdown,
        'enableCumulative': enableCumulative,
        'cumulativeIncludeStartDay': cumulativeIncludeStartDay,
        'cumulativeIntervalDays': cumulativeIntervalDays,
        'cumulativeMilestones': cumulativeMilestones,
        'countdownReminders': countdownReminders.map((e) => e.toJson()).toList(),
        'cumulativeReminders': cumulativeReminders.map((e) => e.toJson()).toList(),
        'defaultReminderTime': defaultReminderTime,
        'showOnWidget': showOnWidget,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
        'deletedAt': deletedAt,
      };

  factory SpecialDay.fromSyncJson(Map<String, dynamic> json) => SpecialDay(
        id: json['id'] as String,
        title: json['title'] as String,
        notes: (json['notes'] as String?) ?? '',
        type: SpecialDayType.fromWire((json['type'] as String?) ?? 'anniversary'),
        calendarType: CalendarType.fromWire((json['calendarType'] as String?) ?? 'solar'),
        originYear: (json['originYear'] as num?)?.toInt(),
        originMonth: (json['originMonth'] as num).toInt(),
        originDay: (json['originDay'] as num).toInt(),
        isLeapMonth: (json['isLeapMonth'] as bool?) ?? false,
        leapMonthPolicy: LeapMonthPolicy.fromWire(
          (json['leapMonthPolicy'] as String?) ?? 'leap_then_normal',
        ),
        enableCountdown: (json['enableCountdown'] as bool?) ?? true,
        enableCumulative: (json['enableCumulative'] as bool?) ?? false,
        cumulativeIncludeStartDay:
            (json['cumulativeIncludeStartDay'] as bool?) ?? false,
        cumulativeIntervalDays: (json['cumulativeIntervalDays'] as num?)?.toInt(),
        cumulativeMilestones: ((json['cumulativeMilestones'] as List<dynamic>?) ?? [])
            .map((e) => (e as num).toInt())
            .toList(),
        countdownReminders: ((json['countdownReminders'] as List<dynamic>?) ?? [])
            .map((e) => ReminderRule.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList(),
        cumulativeReminders: ((json['cumulativeReminders'] as List<dynamic>?) ?? [])
            .map((e) => ReminderRule.fromJson(Map<String, dynamic>.from(e as Map)))
            .toList(),
        defaultReminderTime: (json['defaultReminderTime'] as String?) ?? '09:00',
        showOnWidget: (json['showOnWidget'] as bool?) ?? true,
        createdAt: (json['createdAt'] as num).toInt(),
        updatedAt: (json['updatedAt'] as num).toInt(),
        deletedAt: (json['deletedAt'] as num?)?.toInt(),
      );

  Map<String, Object?> toDbRow() => {
        'id': id,
        'title': title,
        'notes': notes,
        'type': type.wire,
        'calendar_type': calendarType.wire,
        'origin_year': originYear,
        'origin_month': originMonth,
        'origin_day': originDay,
        'is_leap_month': isLeapMonth ? 1 : 0,
        'leap_month_policy': leapMonthPolicy.wire,
        'enable_countdown': enableCountdown ? 1 : 0,
        'enable_cumulative': enableCumulative ? 1 : 0,
        'cumulative_include_start_day': cumulativeIncludeStartDay ? 1 : 0,
        'cumulative_interval_days': cumulativeIntervalDays,
        'cumulative_milestones_json': jsonEncode(cumulativeMilestones),
        'countdown_reminders_json': ReminderRule.listToJsonString(countdownReminders),
        'cumulative_reminders_json': ReminderRule.listToJsonString(cumulativeReminders),
        'default_reminder_time': defaultReminderTime,
        'show_on_widget': showOnWidget ? 1 : 0,
        'created_at': createdAt,
        'updated_at': updatedAt,
        'deleted_at': deletedAt,
      };

  factory SpecialDay.fromDbRow(Map<String, Object?> row) {
    List<int> milestones = [];
    try {
      milestones =
          (jsonDecode((row['cumulative_milestones_json'] as String?) ?? '[]')
                  as List<dynamic>)
              .map((e) => (e as num).toInt())
              .toList();
    } catch (_) {}

    return SpecialDay(
      id: row['id'] as String,
      title: row['title'] as String,
      notes: (row['notes'] as String?) ?? '',
      type: SpecialDayType.fromWire((row['type'] as String?) ?? 'anniversary'),
      calendarType: CalendarType.fromWire((row['calendar_type'] as String?) ?? 'solar'),
      originYear: row['origin_year'] as int?,
      originMonth: row['origin_month'] as int,
      originDay: row['origin_day'] as int,
      isLeapMonth: ((row['is_leap_month'] as int?) ?? 0) != 0,
      leapMonthPolicy: LeapMonthPolicy.fromWire(
        (row['leap_month_policy'] as String?) ?? 'leap_then_normal',
      ),
      enableCountdown: ((row['enable_countdown'] as int?) ?? 1) != 0,
      enableCumulative: ((row['enable_cumulative'] as int?) ?? 0) != 0,
      cumulativeIncludeStartDay:
          ((row['cumulative_include_start_day'] as int?) ?? 0) != 0,
      cumulativeIntervalDays: row['cumulative_interval_days'] as int?,
      cumulativeMilestones: milestones,
      countdownReminders: ReminderRule.listFromJsonString(
        (row['countdown_reminders_json'] as String?) ?? '[]',
      ),
      cumulativeReminders: ReminderRule.listFromJsonString(
        (row['cumulative_reminders_json'] as String?) ?? '[]',
      ),
      defaultReminderTime: (row['default_reminder_time'] as String?) ?? '09:00',
      showOnWidget: ((row['show_on_widget'] as int?) ?? 1) != 0,
      createdAt: row['created_at'] as int,
      updatedAt: row['updated_at'] as int,
      deletedAt: row['deleted_at'] as int?,
    );
  }
}

enum HolidayBadgeType {
  off('off', '休'),
  work('work', '班');

  const HolidayBadgeType(this.wire, this.label);
  final String wire;
  final String label;

  static HolidayBadgeType fromWire(String raw) =>
      raw == 'work' ? HolidayBadgeType.work : HolidayBadgeType.off;
}

class StatutoryDayEntry {
  const StatutoryDayEntry({
    required this.date,
    required this.name,
    required this.type,
  });

  final String date;
  final String name;
  final HolidayBadgeType type;

  factory StatutoryDayEntry.fromJson(Map<String, dynamic> json) =>
      StatutoryDayEntry(
        date: json['date'] as String,
        name: json['name'] as String,
        type: HolidayBadgeType.fromWire(json['type'] as String),
      );
}

class HolidayYearSchedule {
  const HolidayYearSchedule({
    required this.year,
    required this.source,
    required this.days,
  });

  final int year;
  final String source;
  final Map<String, StatutoryDayEntry> days;

  factory HolidayYearSchedule.fromJson(Map<String, dynamic> json) {
    final rawDays = (json['days'] as Map<String, dynamic>?) ?? {};
    final parsed = <String, StatutoryDayEntry>{};
    for (final entry in rawDays.entries) {
      parsed[entry.key] = StatutoryDayEntry.fromJson(
        Map<String, dynamic>.from(entry.value as Map),
      );
    }
    return HolidayYearSchedule(
      year: (json['year'] as num).toInt(),
      source: (json['source'] as String?) ?? 'custom',
      days: parsed,
    );
  }
}
