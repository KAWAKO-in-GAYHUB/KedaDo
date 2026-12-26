import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CalendarTypeSchema,
  DailyReminderRuleSchema,
  DailyRepeatTypeSchema,
  DateStringSchema,
  LeapMonthPolicySchema,
  ReminderRuleSchema,
  SpecialDayTypeSchema,
  TimeStringSchema,
  TodoPrioritySchema,
  TodoStatusSchema,
} from '@kedado/shared';
import { z } from 'zod';
import type { KedaDoRepository } from '../db/repository.js';

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createKedaDoMcpServer(repo: KedaDoRepository): McpServer {
  const server = new McpServer({
    name: 'kedado-mcp',
    version: '0.1.1',
  });

  // 1. 今日总览（面向 LLM 最常用的入口，一次查齐所有当日上下文）
  server.tool(
    'get_today_overview',
    '获取今日总览：包含每日 Todo 清单（逾期/今日待办/今日已完成）、非每日待办（逾期/今日/未来7天/收集箱）以及未来 30 天内的生日、纪念日倒数与累计里程碑。',
    {
      today: DateStringSchema.optional().describe('可选，覆盖参考日期 YYYY-MM-DD'),
    },
    async ({ today }) => {
      const data = await repo.getTodayDashboard(today);
      return jsonResult(data);
    },
  );

  // 2. 月历快照（含节假日调休、农历、节气与非每日提醒）
  server.tool(
    'get_month_calendar',
    '获取指定年月的 42 格月视图日历快照，包含中国大陆法定节假日休/班角标、国内外常用节日、农历、二十四节气，以及当日除每日清单以外的提醒（非每日待办、生日、纪念日）。',
    {
      year: z.number().int().min(1900).max(2100),
      month: z.number().int().min(1).max(12),
      today: DateStringSchema.optional(),
    },
    async ({ year, month, today }) => {
      const data = await repo.getMonthCalendar(year, month, { today });
      return jsonResult(data);
    },
  );

  // ==================== 每日 Todo 清单 ====================

  server.tool(
    'list_daily_tasks',
    '列出所有每日清单任务，并返回每个任务当前是逾期、今日待完成、今日已完成还是未到下次重复日（upcoming）状态。',
    {
      includeArchived: z.boolean().optional().default(false),
      today: DateStringSchema.optional(),
    },
    async ({ includeArchived, today }) => {
      const data = await repo.listDailyTasks({ includeArchived, today });
      return jsonResult(data);
    },
  );

  server.tool(
    'create_daily_task',
    '创建一条每日清单任务，支持每日重复、工作日重复（自动避开法定调休）、每周自定义某几天、每月指定几号，以及提醒时刻和到点/提前分钟/提前小时提醒。',
    {
      title: z.string().min(1).max(200),
      notes: z.string().max(5000).optional(),
      dueDate: DateStringSchema.optional().describe('起始待办日期，默认自动对齐到今天或下个重复日'),
      repeatType: DailyRepeatTypeSchema.optional().describe('重复类型：daily/workday/weekly/monthly'),
      repeatWeekdays: z.array(z.number().int().min(1).max(7)).optional().describe('weekly 模式下的重复星期（1=周一..7=周日）'),
      repeatMonthDay: z.number().int().min(1).max(31).nullable().optional().describe('monthly 模式下的重复日（1-31）'),
      reminderTime: TimeStringSchema.nullable().optional().describe('提醒时间 HH:mm'),
      reminders: z.array(DailyReminderRuleSchema).optional(),
      sortOrder: z.number().int().optional(),
    },
    async (input) => {
      const task = await repo.createDailyTask({
        title: input.title,
        notes: input.notes ?? '',
        dueDate: input.dueDate,
        repeatType: input.repeatType ?? 'daily',
        repeatWeekdays: input.repeatWeekdays ?? [],
        repeatMonthDay: input.repeatMonthDay ?? null,
        reminderTime: input.reminderTime ?? null,
        reminders: input.reminders ?? [],
        sortOrder: input.sortOrder ?? 0,
      });
      return jsonResult(task);
    },
  );

  server.tool(
    'update_daily_task',
    '修改已有的每日清单任务（标题、备注、重复规则、提醒时刻/规则、归档状态或排序）。',
    {
      id: z.string().min(1),
      title: z.string().min(1).max(200).optional(),
      notes: z.string().max(5000).optional(),
      dueDate: DateStringSchema.optional(),
      repeatType: DailyRepeatTypeSchema.optional(),
      repeatWeekdays: z.array(z.number().int().min(1).max(7)).optional(),
      repeatMonthDay: z.number().int().min(1).max(31).nullable().optional(),
      reminderTime: TimeStringSchema.nullable().optional(),
      reminders: z.array(DailyReminderRuleSchema).optional(),
      isArchived: z.boolean().optional(),
      sortOrder: z.number().int().optional(),
    },
    async ({ id, ...patch }) => {
      const updated = await repo.updateDailyTask(id, patch);
      if (!updated) throw new Error(`Daily task not found: ${id}`);
      return jsonResult(updated);
    },
  );

  server.tool(
    'complete_daily_task',
    '勾选完成一条每日清单任务。若处于逾期状态，勾选后会自动补记原日期日志并根据重复规则刷新为今日待办或下个重复日；若为今日任务，勾选后推进到下个重复日自动刷新。',
    {
      id: z.string().min(1),
      today: DateStringSchema.optional(),
    },
    async ({ id, today }) => {
      const res = await repo.completeDailyTask(id, today);
      return jsonResult(res);
    },
  );

  server.tool(
    'uncomplete_daily_task',
    '撤销每日 Todo 的最近一次勾选（支持撤销今日勾选或刚刚补勾的逾期记录）。',
    {
      id: z.string().min(1),
      today: DateStringSchema.optional(),
    },
    async ({ id, today }) => {
      const res = await repo.uncompleteDailyTask(id, today);
      return jsonResult(res);
    },
  );

  server.tool(
    'delete_daily_task',
    '删除（软删除）一条每日 Todo 任务。',
    {
      id: z.string().min(1),
    },
    async ({ id }) => {
      const ok = await repo.deleteDailyTask(id);
      if (!ok) throw new Error(`Daily task not found: ${id}`);
      return jsonResult({ deleted: true, id });
    },
  );

  // ==================== 非每日待办 ====================

  server.tool(
    'list_todos',
    '查询非每日待办事项，支持按状态与日期范围筛选。',
    {
      status: z.enum(['pending', 'completed', 'all']).optional().default('pending'),
      fromDate: DateStringSchema.optional(),
      toDate: DateStringSchema.optional(),
    },
    async (filters) => {
      const items = await repo.listTodos(filters);
      return jsonResult(items);
    },
  );

  server.tool(
    'create_todo',
    '创建一条非每日待办提醒，支持设定截止日期、时刻、优先级、标签以及到点/提前分/提前时/提前天多级提醒。',
    {
      title: z.string().min(1).max(200),
      notes: z.string().max(5000).optional(),
      dueDate: DateStringSchema.nullable().optional(),
      dueTime: TimeStringSchema.nullable().optional(),
      isAllDay: z.boolean().optional(),
      priority: TodoPrioritySchema.optional(),
      tags: z.array(z.string().min(1).max(32)).optional(),
      reminders: z.array(ReminderRuleSchema).optional(),
      showOnWidget: z.boolean().optional(),
    },
    async (input) => {
      const created = await repo.createTodo({
        title: input.title,
        notes: input.notes ?? '',
        dueDate: input.dueDate ?? null,
        dueTime: input.dueTime ?? null,
        isAllDay: input.isAllDay,
        priority: input.priority ?? 'none',
        tags: input.tags ?? [],
        reminders: input.reminders ?? [],
        showOnWidget: input.showOnWidget ?? true,
      });
      return jsonResult(created);
    },
  );

  server.tool(
    'batch_create_todos',
    '批量创建多条非每日待办提醒（适合一次把多条计划写入清单）。',
    {
      items: z
        .array(
          z.object({
            title: z.string().min(1).max(200),
            notes: z.string().max(5000).optional(),
            dueDate: DateStringSchema.nullable().optional(),
            dueTime: TimeStringSchema.nullable().optional(),
            priority: TodoPrioritySchema.optional(),
            tags: z.array(z.string().min(1).max(32)).optional(),
            reminders: z.array(ReminderRuleSchema).optional(),
            showOnWidget: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(50),
    },
    async ({ items }) => {
      const created = [];
      for (const item of items) {
        created.push(
          await repo.createTodo({
            title: item.title,
            notes: item.notes ?? '',
            dueDate: item.dueDate ?? null,
            dueTime: item.dueTime ?? null,
            priority: item.priority ?? 'none',
            tags: item.tags ?? [],
            reminders: item.reminders ?? [],
            showOnWidget: item.showOnWidget ?? true,
          }),
        );
      }
      return jsonResult(created);
    },
  );

  server.tool(
    'update_todo',
    '修改非每日待办的内容、截止时间、状态、优先级或提醒规则。',
    {
      id: z.string().min(1),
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
    },
    async ({ id, ...patch }) => {
      const updated = await repo.updateTodo(id, patch);
      if (!updated) throw new Error(`Todo not found: ${id}`);
      return jsonResult(updated);
    },
  );

  server.tool(
    'toggle_todo',
    '切换非每日待办的完成状态（pending <-> completed）。',
    {
      id: z.string().min(1),
    },
    async ({ id }) => {
      const updated = await repo.toggleTodo(id);
      if (!updated) throw new Error(`Todo not found: ${id}`);
      return jsonResult(updated);
    },
  );

  server.tool(
    'delete_todo',
    '删除（软删除）一条非每日待办。',
    {
      id: z.string().min(1),
    },
    async ({ id }) => {
      const ok = await repo.deleteTodo(id);
      if (!ok) throw new Error(`Todo not found: ${id}`);
      return jsonResult({ deleted: true, id });
    },
  );

  // ==================== 纪念日与生日 ====================

  server.tool(
    'list_special_days',
    '列出生日与纪念日，并自动附带实时计算的倒数日（距离下一个周年/生日的天数）和累计日（已经过去的天数及下一个里程碑）。',
    {
      type: z.enum(['birthday', 'anniversary', 'all']).optional().default('all'),
      today: DateStringSchema.optional(),
    },
    async ({ type, today }) => {
      const list = await repo.listSpecialDays({ type, today });
      return jsonResult(list);
    },
  );

  server.tool(
    'create_special_day',
    '创建生日或纪念日。支持公历/农历（含闰月策略）；纪念日可同时启用倒数日和累计日（含周期里程碑如每 100 天和自定义天数如 520 天），并分别为两者设置提前分/时/天提醒。',
    {
      title: z.string().min(1).max(200),
      notes: z.string().max(5000).optional(),
      type: SpecialDayTypeSchema,
      calendarType: CalendarTypeSchema,
      originYear: z.number().int().min(1900).max(2100).nullable().optional(),
      originMonth: z.number().int().min(1).max(12),
      originDay: z.number().int().min(1).max(31),
      isLeapMonth: z.boolean().optional(),
      leapMonthPolicy: LeapMonthPolicySchema.optional(),
      enableCountdown: z.boolean().optional(),
      enableCumulative: z.boolean().optional(),
      cumulativeIncludeStartDay: z.boolean().optional(),
      cumulativeIntervalDays: z.number().int().min(1).max(36500).nullable().optional(),
      cumulativeMilestones: z.array(z.number().int().min(1).max(100000)).optional(),
      countdownReminders: z.array(ReminderRuleSchema).optional(),
      cumulativeReminders: z.array(ReminderRuleSchema).optional(),
      defaultReminderTime: TimeStringSchema.optional(),
      showOnWidget: z.boolean().optional(),
    },
    async (input) => {
      const created = await repo.createSpecialDay({
        title: input.title,
        notes: input.notes ?? '',
        type: input.type,
        calendarType: input.calendarType,
        originYear: input.originYear ?? null,
        originMonth: input.originMonth,
        originDay: input.originDay,
        isLeapMonth: input.isLeapMonth ?? false,
        leapMonthPolicy: input.leapMonthPolicy ?? 'leap_then_normal',
        enableCountdown: input.enableCountdown ?? true,
        enableCumulative: input.enableCumulative ?? false,
        cumulativeIncludeStartDay: input.cumulativeIncludeStartDay ?? false,
        cumulativeIntervalDays: input.cumulativeIntervalDays ?? null,
        cumulativeMilestones: input.cumulativeMilestones ?? [],
        countdownReminders: input.countdownReminders ?? [],
        cumulativeReminders: input.cumulativeReminders ?? [],
        defaultReminderTime: input.defaultReminderTime ?? '09:00',
        showOnWidget: input.showOnWidget ?? true,
      });
      return jsonResult(created);
    },
  );

  server.tool(
    'update_special_day',
    '修改已有的生日或纪念日信息、公农历设置或倒数/累计提醒规则。',
    {
      id: z.string().min(1),
      title: z.string().min(1).max(200).optional(),
      notes: z.string().max(5000).optional(),
      type: SpecialDayTypeSchema.optional(),
      calendarType: CalendarTypeSchema.optional(),
      originYear: z.number().int().min(1900).max(2100).nullable().optional(),
      originMonth: z.number().int().min(1).max(12).optional(),
      originDay: z.number().int().min(1).max(31).optional(),
      isLeapMonth: z.boolean().optional(),
      leapMonthPolicy: LeapMonthPolicySchema.optional(),
      enableCountdown: z.boolean().optional(),
      enableCumulative: z.boolean().optional(),
      cumulativeIncludeStartDay: z.boolean().optional(),
      cumulativeIntervalDays: z.number().int().min(1).max(36500).nullable().optional(),
      cumulativeMilestones: z.array(z.number().int().min(1).max(100000)).optional(),
      countdownReminders: z.array(ReminderRuleSchema).optional(),
      cumulativeReminders: z.array(ReminderRuleSchema).optional(),
      defaultReminderTime: TimeStringSchema.optional(),
      showOnWidget: z.boolean().optional(),
    },
    async ({ id, ...patch }) => {
      const updated = await repo.updateSpecialDay(id, patch);
      if (!updated) throw new Error(`Special day not found: ${id}`);
      return jsonResult(updated);
    },
  );

  server.tool(
    'delete_special_day',
    '删除（软删除）一条生日或纪念日。',
    {
      id: z.string().min(1),
    },
    async ({ id }) => {
      const ok = await repo.deleteSpecialDay(id);
      if (!ok) throw new Error(`Special day not found: ${id}`);
      return jsonResult({ deleted: true, id });
    },
  );

  return server;
}

/**
 * 无状态处理单个 Web Standard Request -> Response 的 Streamable HTTP MCP 请求，
 * 同时兼容 Node.js (Docker) 和 Cloudflare Workers。
 *
 * 按 MCP Streamable HTTP 规范：无状态服务端不提供 standalone SSE 推送通道时，
 * GET /mcp 必须返回 405 Method Not Allowed，避免客户端在空 SSE 流上反复重连。
 */
export async function handleMcpWebRequest(
  repo: KedaDoRepository,
  request: Request,
): Promise<Response> {
  if (request.method === 'GET') {
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed: stateless MCP server does not support standalone SSE stream.',
        },
        id: null,
      }),
      {
        status: 405,
        headers: {
          'Content-Type': 'application/json',
          Allow: 'POST, DELETE',
        },
      },
    );
  }

  if (request.method === 'DELETE') {
    return new Response(null, { status: 204 });
  }

  const mcpServer = createKedaDoMcpServer(repo);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await mcpServer.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close();
    await mcpServer.close();
  }
}
