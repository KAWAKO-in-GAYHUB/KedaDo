import { z } from 'zod';

function isRealCalendarDate(dateStr: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() + 1 === month &&
    probe.getUTCDate() === day
  );
}

export const DateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD')
  .refine(isRealCalendarDate, '必须是真实存在的日历日期');

export const TimeStringSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式必须为 HH:mm');

export const ReminderTriggerTypeSchema = z.enum([
  'on_time',
  'before_minutes',
  'before_hours',
  'before_days',
]);
export type ReminderTriggerType = z.infer<typeof ReminderTriggerTypeSchema>;

export const ReminderRuleSchema = z
  .object({
    id: z.string().min(1).optional(),
    triggerType: ReminderTriggerTypeSchema,
    /** 提前量：on_time 时固定为 0，其余为正整数 */
    offsetValue: z.number().int().min(0).max(36500).default(0),
    /** 针对全天待办、生日、纪念日，指定当天/提前 N 天的提醒时刻（默认 09:00） */
    timeOfDay: TimeStringSchema.optional(),
  })
  .superRefine((rule, ctx) => {
    if (rule.triggerType === 'on_time' && rule.offsetValue !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'on_time 提醒的 offsetValue 必须为 0',
      });
    }
    if (rule.triggerType !== 'on_time' && rule.offsetValue <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '提前提醒的 offsetValue 必须大于 0',
      });
    }
  });
export type ReminderRule = z.infer<typeof ReminderRuleSchema>;

/** 每日清单仅支持到点、提前 xx 分钟、提前 xx 小时（不支持提前 xx 天） */
export const DailyReminderRuleSchema = ReminderRuleSchema.refine(
  (rule) => rule.triggerType !== 'before_days',
  { message: '每日 Todo 不支持按天提前提醒（before_days）' },
);

export const TodoPrioritySchema = z.enum(['none', 'low', 'medium', 'high']);
export type TodoPriority = z.infer<typeof TodoPrioritySchema>;

export const TodoStatusSchema = z.enum(['pending', 'completed']);
export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const CalendarTypeSchema = z.enum(['solar', 'lunar']);
export type CalendarType = z.infer<typeof CalendarTypeSchema>;

export const SpecialDayTypeSchema = z.enum(['birthday', 'anniversary']);
export type SpecialDayType = z.infer<typeof SpecialDayTypeSchema>;

export const LeapMonthPolicySchema = z.enum(['leap_then_normal', 'normal_only']);
export type LeapMonthPolicy = z.infer<typeof LeapMonthPolicySchema>;

export const DailyRepeatTypeSchema = z.enum(['daily', 'workday', 'weekly', 'monthly']);
export type DailyRepeatType = z.infer<typeof DailyRepeatTypeSchema>;

const RepeatWeekdaysSchema = z
  .array(z.number().int().min(1).max(7))
  .transform((days) => Array.from(new Set(days)).sort((a, b) => a - b));

const RepeatMonthDaySchema = z.number().int().min(1).max(31).nullable();

function validateDailyRepeatRule(
  val: {
    repeatType?: DailyRepeatType;
    repeatWeekdays?: number[];
    repeatMonthDay?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (val.repeatType === 'weekly' && (!val.repeatWeekdays || val.repeatWeekdays.length === 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repeatWeekdays'],
      message: '每周重复必须至少选择一天',
    });
  }
  if (val.repeatType === 'monthly' && (val.repeatMonthDay === null || val.repeatMonthDay === undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repeatMonthDay'],
      message: '每月重复必须指定 1-31 日',
    });
  }
}

// ==================== Entity Schemas ====================

export const DailyTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).default(''),
  dueDate: DateStringSchema,
  repeatType: DailyRepeatTypeSchema.default('daily'),
  repeatWeekdays: RepeatWeekdaysSchema.default([]),
  repeatMonthDay: RepeatMonthDaySchema.default(null),
  reminderTime: TimeStringSchema.nullable().default(null),
  reminders: z.array(DailyReminderRuleSchema).default([]),
  isArchived: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable().default(null),
}).superRefine(validateDailyRepeatRule);
export type DailyTask = z.infer<typeof DailyTaskSchema>;

export const CreateDailyTaskInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).optional().default(''),
  dueDate: DateStringSchema.optional(),
  repeatType: DailyRepeatTypeSchema.optional().default('daily'),
  repeatWeekdays: RepeatWeekdaysSchema.optional().default([]),
  repeatMonthDay: RepeatMonthDaySchema.optional().default(null),
  reminderTime: TimeStringSchema.nullable().optional().default(null),
  reminders: z.array(DailyReminderRuleSchema).optional().default([]),
  sortOrder: z.number().int().optional().default(0),
}).superRefine(validateDailyRepeatRule);
export type CreateDailyTaskInput = z.infer<typeof CreateDailyTaskInputSchema>;

export const UpdateDailyTaskInputSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  notes: z.string().max(5000).optional(),
  dueDate: DateStringSchema.optional(),
  repeatType: DailyRepeatTypeSchema.optional(),
  repeatWeekdays: RepeatWeekdaysSchema.optional(),
  repeatMonthDay: RepeatMonthDaySchema.optional(),
  reminderTime: TimeStringSchema.nullable().optional(),
  reminders: z.array(DailyReminderRuleSchema).optional(),
  isArchived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
export type UpdateDailyTaskInput = z.infer<typeof UpdateDailyTaskInputSchema>;

export const DailyTaskLogSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  targetDate: DateStringSchema,
  completedAt: z.number().int(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable().default(null),
});
export type DailyTaskLog = z.infer<typeof DailyTaskLogSchema>;

export const TodoItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).default(''),
  dueDate: DateStringSchema.nullable().default(null),
  dueTime: TimeStringSchema.nullable().default(null),
  isAllDay: z.boolean().default(true),
  status: TodoStatusSchema.default('pending'),
  completedAt: z.number().int().nullable().default(null),
  priority: TodoPrioritySchema.default('none'),
  tags: z.array(z.string().min(1).max(32)).default([]),
  reminders: z.array(ReminderRuleSchema).default([]),
  showOnWidget: z.boolean().default(true),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable().default(null),
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

export const CreateTodoInputSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).optional().default(''),
  dueDate: DateStringSchema.nullable().optional().default(null),
  dueTime: TimeStringSchema.nullable().optional().default(null),
  isAllDay: z.boolean().optional(),
  priority: TodoPrioritySchema.optional().default('none'),
  tags: z.array(z.string().min(1).max(32)).optional().default([]),
  reminders: z.array(ReminderRuleSchema).optional().default([]),
  showOnWidget: z.boolean().optional().default(true),
});
export type CreateTodoInput = z.infer<typeof CreateTodoInputSchema>;

export const UpdateTodoInputSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  notes: z.string().max(5000).optional(),
  dueDate: DateStringSchema.nullable().optional(),
  dueTime: TimeStringSchema.nullable().optional(),
  isAllDay: z.boolean().optional(),
  status: TodoStatusSchema.optional(),
  priority: TodoPrioritySchema.optional(),
  tags: z.array(z.string().min(1).max(32)).optional(),
  reminders: z.array(ReminderRuleSchema).optional(),
  showOnWidget: z.boolean().optional(),
});
export type UpdateTodoInput = z.infer<typeof UpdateTodoInputSchema>;

function validateSpecialDayCalendarDate(
  val: {
    calendarType: 'solar' | 'lunar';
    originYear: number | null;
    originMonth: number;
    originDay: number;
    isLeapMonth?: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (val.calendarType === 'lunar') {
    if (val.originDay > 30) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['originDay'],
        message: 'Lunar calendar day cannot exceed 30',
      });
    }
    return;
  }
  if (val.isLeapMonth) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['isLeapMonth'],
      message: 'Solar calendar cannot have a leap month',
    });
  }
  const checkYear = val.originYear ?? 2024; // 无年份时按闰年允许 2 月 29 日
  const maxDays = new Date(Date.UTC(checkYear, val.originMonth, 0)).getUTCDate();
  if (val.originDay > maxDays) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['originDay'],
      message: `Invalid solar calendar date: ${val.originYear ?? 'YYYY'}-${String(val.originMonth).padStart(2, '0')}-${String(val.originDay).padStart(2, '0')}`,
    });
  }
}

export const SpecialDaySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).default(''),
  type: SpecialDayTypeSchema,
  calendarType: CalendarTypeSchema,
  /** 年份可为空（例如仅知晓月日的生日，不支持计算累计天数） */
  originYear: z.number().int().min(1900).max(2100).nullable().default(null),
  originMonth: z.number().int().min(1).max(12),
  originDay: z.number().int().min(1).max(31),
  isLeapMonth: z.boolean().default(false),
  leapMonthPolicy: LeapMonthPolicySchema.default('leap_then_normal'),
  /** 是否开启倒数日（如：还有 10 天是恋爱 2 周年 / 生日） */
  enableCountdown: z.boolean().default(true),
  /** 是否开启累计日（如：已经在一起 100 天，可与倒数日同时开启） */
  enableCumulative: z.boolean().default(false),
  /** 累计日是否包含起始当天为第 1 天（默认 false，按间隔天数计算；true 则起始当天算第 1 天） */
  cumulativeIncludeStartDay: z.boolean().default(false),
  /** 累计日周期提醒间隔天数，例如 100 表示每 100 天（100, 200, 300...）触发提醒 */
  cumulativeIntervalDays: z.number().int().min(1).max(36500).nullable().default(null),
  /** 累计日自定义里程碑天数，例如 [100, 520, 1000, 1314] */
  cumulativeMilestones: z.array(z.number().int().min(1).max(100000)).default([]),
  /** 倒数日提醒规则（到点/提前分/提前时/提前天） */
  countdownReminders: z.array(ReminderRuleSchema).default([]),
  /** 累计日里程碑提醒规则（到点/提前分/提前时/提前天） */
  cumulativeReminders: z.array(ReminderRuleSchema).default([]),
  /** 全天默认提醒时刻（HH:mm），默认 09:00 */
  defaultReminderTime: TimeStringSchema.default('09:00'),
  showOnWidget: z.boolean().default(true),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable().default(null),
}).superRefine(validateSpecialDayCalendarDate);
export type SpecialDay = z.infer<typeof SpecialDaySchema>;

const CreateSpecialDayBaseSchema = z.object({
  id: z.string().min(1).optional(),
  title: z.string().min(1).max(200),
  notes: z.string().max(5000).optional().default(''),
  type: SpecialDayTypeSchema,
  calendarType: CalendarTypeSchema,
  originYear: z.number().int().min(1900).max(2100).nullable().optional().default(null),
  originMonth: z.number().int().min(1).max(12),
  originDay: z.number().int().min(1).max(31),
  isLeapMonth: z.boolean().optional().default(false),
  leapMonthPolicy: LeapMonthPolicySchema.optional().default('leap_then_normal'),
  enableCountdown: z.boolean().optional().default(true),
  enableCumulative: z.boolean().optional().default(false),
  cumulativeIncludeStartDay: z.boolean().optional().default(false),
  cumulativeIntervalDays: z.number().int().min(1).max(36500).nullable().optional().default(null),
  cumulativeMilestones: z.array(z.number().int().min(1).max(100000)).optional().default([]),
  countdownReminders: z.array(ReminderRuleSchema).optional().default([]),
  cumulativeReminders: z.array(ReminderRuleSchema).optional().default([]),
  defaultReminderTime: TimeStringSchema.optional().default('09:00'),
  showOnWidget: z.boolean().optional().default(true),
});
export const CreateSpecialDayInputSchema = CreateSpecialDayBaseSchema.superRefine(
  validateSpecialDayCalendarDate,
);
export type CreateSpecialDayInput = z.infer<typeof CreateSpecialDayInputSchema>;

export const UpdateSpecialDayInputSchema = CreateSpecialDayBaseSchema.partial().omit({ id: true });
export type UpdateSpecialDayInput = z.infer<typeof UpdateSpecialDayInputSchema>;

// ==================== Sync Schemas ====================

export const SyncPushPayloadSchema = z.object({
  since: z.number().int().min(0).default(0),
  changes: z
    .object({
      dailyTasks: z.array(DailyTaskSchema).default([]),
      dailyTaskLogs: z.array(DailyTaskLogSchema).default([]),
      todos: z.array(TodoItemSchema).default([]),
      specialDays: z.array(SpecialDaySchema).default([]),
    })
    .default({
      dailyTasks: [],
      dailyTaskLogs: [],
      todos: [],
      specialDays: [],
    }),
});
export type SyncPushPayload = z.infer<typeof SyncPushPayloadSchema>;

export const SYNC_SCHEMA_VERSION = 4;

export interface SyncResponse {
  /** 服务端单调递增同步游标，客户端下次同步以此作为 since */
  cursor: number;
  serverTime: number;
  /** 同步协议/数据结构版本，客户端用于校验与服务端是否匹配 */
  schemaVersion?: number;
  changes: {
    dailyTasks: DailyTask[];
    dailyTaskLogs: DailyTaskLog[];
    todos: TodoItem[];
    specialDays: SpecialDay[];
  };
}
