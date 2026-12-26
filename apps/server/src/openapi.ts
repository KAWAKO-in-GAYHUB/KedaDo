export function buildOpenApiSpec() {
  const idPathParam = {
    name: 'id',
    in: 'path',
    required: true,
    schema: { type: 'string' },
    description: '资源唯一 ID',
  };

  const todayQueryParam = {
    name: 'today',
    in: 'query',
    required: false,
    schema: { type: 'string', format: 'date' },
    description: '可选覆盖参考日期（YYYY-MM-DD）',
  };

  const jsonContent = (schemaRef: string) => ({
    'application/json': {
      schema: { $ref: `#/components/schemas/${schemaRef}` },
    },
  });

  const errorResponses = {
    '400': { description: '参数校验失败', content: jsonContent('ErrorResponse') },
    '401': { description: '未授权或 API Key 无效', content: jsonContent('ErrorResponse') },
    '404': { description: '资源不存在', content: jsonContent('ErrorResponse') },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'KedaDo (刻答清单) API',
      version: '0.1.1',
      description:
        '跨平台每日待办、非每日待办、公农历纪念日/生日及月视图日历接口，支持手机端增量同步与主流 AI Agent 接入。',
    },
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: { type: 'string' },
            details: { type: 'object' },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['ok', 'service', 'version', 'timestamp'],
          properties: {
            ok: { type: 'boolean' },
            service: { type: 'string' },
            version: { type: 'string' },
            timestamp: { type: 'integer' },
          },
        },
        DeleteResponse: {
          type: 'object',
          required: ['deleted'],
          properties: { deleted: { type: 'boolean' } },
        },
        JsonRpcMessage: {
          type: 'object',
          required: ['jsonrpc'],
          properties: {
            jsonrpc: { type: 'string', const: '2.0' },
            id: { type: ['string', 'integer', 'null'] },
            method: { type: 'string' },
            params: { type: 'object' },
            result: { type: 'object' },
            error: {
              type: 'object',
              properties: {
                code: { type: 'integer' },
                message: { type: 'string' },
              },
            },
          },
        },
        ReminderRule: {
          type: 'object',
          required: ['triggerType'],
          properties: {
            triggerType: {
              type: 'string',
              enum: ['on_time', 'before_minutes', 'before_hours', 'before_days'],
            },
            offsetValue: { type: 'integer', minimum: 0, maximum: 36500 },
            timeOfDay: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
          },
        },
        DailyTask: {
          type: 'object',
          required: ['id', 'title', 'dueDate', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            notes: { type: 'string' },
            dueDate: { type: 'string', format: 'date' },
            reminderTime: { type: ['string', 'null'] },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            isArchived: { type: 'boolean' },
            sortOrder: { type: 'integer' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
            deletedAt: { type: ['integer', 'null'] },
          },
        },
        DailyTaskPresentation: {
          type: 'object',
          required: ['task', 'state', 'overdueDays', 'completedToday'],
          properties: {
            task: { $ref: '#/components/schemas/DailyTask' },
            state: { type: 'string', enum: ['overdue', 'due_today', 'completed_today', 'upcoming'] },
            overdueDays: { type: 'integer' },
            completedToday: { type: 'boolean' },
          },
        },
        DailyTaskLog: {
          type: 'object',
          required: ['id', 'taskId', 'targetDate', 'completedAt', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string' },
            taskId: { type: 'string' },
            targetDate: { type: 'string', format: 'date' },
            completedAt: { type: 'integer' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
            deletedAt: { type: ['integer', 'null'] },
          },
        },
        DailyTaskCompleteResponse: {
          type: 'object',
          required: ['task', 'log', 'wasOverdue', 'refreshedToToday'],
          properties: {
            task: { $ref: '#/components/schemas/DailyTaskPresentation' },
            log: { $ref: '#/components/schemas/DailyTaskLog' },
            wasOverdue: { type: 'boolean' },
            refreshedToToday: { type: 'boolean' },
          },
        },
        DailyTaskUncompleteResponse: {
          type: 'object',
          required: ['task', 'revertedTargetDate'],
          properties: {
            task: { $ref: '#/components/schemas/DailyTaskPresentation' },
            revertedTargetDate: { type: 'string', format: 'date' },
          },
        },
        DailyTaskListResponse: {
          type: 'object',
          required: ['items'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskPresentation' } },
          },
        },
        DailyTaskLogsResponse: {
          type: 'object',
          required: ['logs'],
          properties: {
            logs: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskLog' } },
          },
        },
        TodoItem: {
          type: 'object',
          required: ['id', 'title', 'status', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            notes: { type: 'string' },
            dueDate: { type: ['string', 'null'], format: 'date' },
            dueTime: { type: ['string', 'null'] },
            isAllDay: { type: 'boolean' },
            status: { type: 'string', enum: ['pending', 'completed'] },
            completedAt: { type: ['integer', 'null'] },
            priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
            tags: { type: 'array', items: { type: 'string' } },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            showOnWidget: { type: 'boolean' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
            deletedAt: { type: ['integer', 'null'] },
          },
        },
        TodoListResponse: {
          type: 'object',
          required: ['items'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
          },
        },
        SpecialDay: {
          type: 'object',
          required: ['id', 'title', 'type', 'calendarType', 'originMonth', 'originDay', 'createdAt', 'updatedAt'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            notes: { type: 'string' },
            type: { type: 'string', enum: ['birthday', 'anniversary'] },
            calendarType: { type: 'string', enum: ['solar', 'lunar'] },
            originYear: { type: ['integer', 'null'] },
            originMonth: { type: 'integer' },
            originDay: { type: 'integer' },
            isLeapMonth: { type: 'boolean' },
            leapMonthPolicy: { type: 'string', enum: ['leap_then_normal', 'normal_only'] },
            enableCountdown: { type: 'boolean' },
            enableCumulative: { type: 'boolean' },
            cumulativeIncludeStartDay: { type: 'boolean' },
            cumulativeIntervalDays: { type: ['integer', 'null'] },
            cumulativeMilestones: { type: 'array', items: { type: 'integer' } },
            countdownReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            cumulativeReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            defaultReminderTime: { type: 'string' },
            showOnWidget: { type: 'boolean' },
            createdAt: { type: 'integer' },
            updatedAt: { type: 'integer' },
            deletedAt: { type: ['integer', 'null'] },
          },
        },
        SpecialDayEvaluation: {
          type: 'object',
          required: ['item', 'originSolarDate', 'countdown', 'cumulative'],
          properties: {
            item: { $ref: '#/components/schemas/SpecialDay' },
            originSolarDate: { type: ['string', 'null'], format: 'date' },
            countdown: {
              type: ['object', 'null'],
              properties: {
                nextOccurrenceDate: { type: 'string', format: 'date' },
                daysRemaining: { type: 'integer' },
                nextOrdinal: { type: ['integer', 'null'] },
                label: { type: 'string' },
              },
            },
            cumulative: {
              type: ['object', 'null'],
              properties: {
                originSolarDate: { type: 'string', format: 'date' },
                elapsedDays: { type: 'integer' },
                label: { type: 'string' },
                nextMilestone: { type: ['object', 'null'] },
              },
            },
          },
        },
        SpecialDayListResponse: {
          type: 'object',
          required: ['items'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/SpecialDayEvaluation' } },
          },
        },
        CreateDailyTaskRequest: {
          type: 'object',
          required: ['title'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            dueDate: { type: 'string', format: 'date' },
            reminderTime: { type: ['string', 'null'], pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            sortOrder: { type: 'integer' },
          },
        },
        UpdateDailyTaskRequest: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            dueDate: { type: 'string', format: 'date' },
            reminderTime: { type: ['string', 'null'] },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            isArchived: { type: 'boolean' },
            sortOrder: { type: 'integer' },
          },
        },
        CreateTodoRequest: {
          type: 'object',
          required: ['title'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            dueDate: { type: ['string', 'null'], format: 'date' },
            dueTime: { type: ['string', 'null'] },
            isAllDay: { type: 'boolean' },
            priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
            tags: { type: 'array', items: { type: 'string' } },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            showOnWidget: { type: 'boolean' },
          },
        },
        UpdateTodoRequest: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            dueDate: { type: ['string', 'null'], format: 'date' },
            dueTime: { type: ['string', 'null'] },
            isAllDay: { type: 'boolean' },
            status: { type: 'string', enum: ['pending', 'completed'] },
            priority: { type: 'string', enum: ['none', 'low', 'medium', 'high'] },
            tags: { type: 'array', items: { type: 'string' } },
            reminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            showOnWidget: { type: 'boolean' },
          },
        },
        CreateSpecialDayRequest: {
          type: 'object',
          required: ['title', 'type', 'calendarType', 'originMonth', 'originDay'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            type: { type: 'string', enum: ['birthday', 'anniversary'] },
            calendarType: { type: 'string', enum: ['solar', 'lunar'] },
            originYear: { type: ['integer', 'null'], minimum: 1900, maximum: 2100 },
            originMonth: { type: 'integer', minimum: 1, maximum: 12 },
            originDay: { type: 'integer', minimum: 1, maximum: 31 },
            isLeapMonth: { type: 'boolean' },
            leapMonthPolicy: { type: 'string', enum: ['leap_then_normal', 'normal_only'] },
            enableCountdown: { type: 'boolean' },
            enableCumulative: { type: 'boolean' },
            cumulativeIncludeStartDay: { type: 'boolean' },
            cumulativeIntervalDays: { type: ['integer', 'null'], minimum: 1, maximum: 36500 },
            cumulativeMilestones: { type: 'array', items: { type: 'integer', minimum: 1 } },
            countdownReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            cumulativeReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            defaultReminderTime: { type: 'string' },
            showOnWidget: { type: 'boolean' },
          },
        },
        UpdateSpecialDayRequest: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 200 },
            notes: { type: 'string', maxLength: 5000 },
            type: { type: 'string', enum: ['birthday', 'anniversary'] },
            calendarType: { type: 'string', enum: ['solar', 'lunar'] },
            originYear: { type: ['integer', 'null'], minimum: 1900, maximum: 2100 },
            originMonth: { type: 'integer', minimum: 1, maximum: 12 },
            originDay: { type: 'integer', minimum: 1, maximum: 31 },
            isLeapMonth: { type: 'boolean' },
            leapMonthPolicy: { type: 'string', enum: ['leap_then_normal', 'normal_only'] },
            enableCountdown: { type: 'boolean' },
            enableCumulative: { type: 'boolean' },
            cumulativeIncludeStartDay: { type: 'boolean' },
            cumulativeIntervalDays: { type: ['integer', 'null'], minimum: 1, maximum: 36500 },
            cumulativeMilestones: { type: 'array', items: { type: 'integer', minimum: 1 } },
            countdownReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            cumulativeReminders: { type: 'array', items: { $ref: '#/components/schemas/ReminderRule' } },
            defaultReminderTime: { type: 'string' },
            showOnWidget: { type: 'boolean' },
          },
        },
        SyncChangesBundle: {
          type: 'object',
          properties: {
            dailyTasks: { type: 'array', items: { $ref: '#/components/schemas/DailyTask' } },
            dailyTaskLogs: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskLog' } },
            todos: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
            specialDays: { type: 'array', items: { $ref: '#/components/schemas/SpecialDay' } },
          },
        },
        SyncRequest: {
          type: 'object',
          properties: {
            since: { type: 'integer', minimum: 0, description: '上次同步返回的 cursor 游标' },
            changes: { $ref: '#/components/schemas/SyncChangesBundle' },
          },
        },
        SyncResponse: {
          type: 'object',
          required: ['cursor', 'serverTime', 'changes'],
          properties: {
            cursor: { type: 'integer' },
            serverTime: { type: 'integer' },
            changes: { $ref: '#/components/schemas/SyncChangesBundle' },
          },
        },
        TodayDashboardResponse: {
          type: 'object',
          required: ['today', 'dailyTasks', 'todos', 'upcomingSpecialDays'],
          properties: {
            today: { type: 'string', format: 'date' },
            dailyTasks: {
              type: 'object',
              properties: {
                overdue: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskPresentation' } },
                dueToday: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskPresentation' } },
                completedToday: { type: 'array', items: { $ref: '#/components/schemas/DailyTaskPresentation' } },
              },
            },
            todos: {
              type: 'object',
              properties: {
                overdue: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
                dueToday: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
                upcoming7Days: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
                inbox: { type: 'array', items: { $ref: '#/components/schemas/TodoItem' } },
              },
            },
            upcomingSpecialDays: {
              type: 'array',
              items: { $ref: '#/components/schemas/SpecialDayEvaluation' },
            },
          },
        },
        MonthCalendarSnapshot: {
          type: 'object',
          required: ['year', 'month', 'today', 'weekStartsOn', 'cells'],
          properties: {
            year: { type: 'integer' },
            month: { type: 'integer' },
            today: { type: 'string', format: 'date' },
            weekStartsOn: { type: 'string', enum: ['monday', 'sunday'] },
            cells: {
              type: 'array',
              items: {
                type: 'object',
                required: ['date', 'day', 'inCurrentMonth', 'isToday', 'subLabel', 'reminders'],
                properties: {
                  date: { type: 'string', format: 'date' },
                  day: { type: 'integer' },
                  inCurrentMonth: { type: 'boolean' },
                  isToday: { type: 'boolean' },
                  isWeekend: { type: 'boolean' },
                  statutoryBadge: { type: ['string', 'null'], enum: ['off', 'work', null] },
                  statutoryName: { type: ['string', 'null'] },
                  lunarDayText: { type: 'string' },
                  lunarFullText: { type: 'string' },
                  solarTerm: { type: ['string', 'null'] },
                  festivals: { type: 'array', items: { type: 'string' } },
                  subLabel: { type: 'string' },
                  subLabelType: { type: 'string', enum: ['festival', 'solar_term', 'lunar'] },
                  reminders: { type: 'array', items: { type: 'object' } },
                },
              },
            },
          },
        },
        UpcomingRemindersResponse: {
          type: 'object',
          required: ['count', 'events'],
          properties: {
            count: { type: 'integer' },
            events: {
              type: 'array',
              items: {
                type: 'object',
                required: ['sourceType', 'sourceId', 'title', 'triggerAtMs', 'eventDate', 'rule'],
                properties: {
                  sourceType: {
                    type: 'string',
                    enum: ['daily_task', 'todo', 'special_day_countdown', 'special_day_cumulative'],
                  },
                  sourceId: { type: 'string' },
                  title: { type: 'string' },
                  triggerAtMs: { type: 'integer' },
                  triggerAtLocalIso: { type: 'string' },
                  eventDate: { type: 'string', format: 'date' },
                  rule: { $ref: '#/components/schemas/ReminderRule' },
                },
              },
            },
          },
        },
        HolidayYearSchedule: {
          type: 'object',
          required: ['year', 'region', 'source', 'updatedAt', 'days'],
          properties: {
            year: { type: 'integer', minimum: 1900, maximum: 2100 },
            region: { type: 'string', const: 'CN' },
            source: { type: 'string' },
            updatedAt: { type: 'string' },
            days: { type: 'object' },
          },
        },
      },
    },
    security: [{ BearerAuth: [] }],
    paths: {
      '/health': {
        get: {
          summary: '健康检查（免鉴权）',
          security: [],
          responses: { '200': { description: '服务正常', content: jsonContent('HealthResponse') } },
        },
      },
      '/mcp': {
        post: {
          summary: '标准 MCP Streamable HTTP 端点（JSON-RPC 2.0）',
          requestBody: { required: true, content: jsonContent('JsonRpcMessage') },
          responses: {
            '200': { description: 'JSON-RPC 响应', content: jsonContent('JsonRpcMessage') },
            '401': errorResponses['401'],
            '403': { description: 'Origin 未授权', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/dashboard/today': {
        get: {
          summary: '获取今日总览（含逾期每日任务、待办、临近生日/纪念日）',
          parameters: [todayQueryParam],
          responses: {
            '200': { description: '今日总览', content: jsonContent('TodayDashboardResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
      },
      '/api/v1/calendar/month': {
        get: {
          summary: '获取 42 格月历快照（节日、休/班调休、农历、节气、非每日提醒）',
          parameters: [
            { name: 'year', in: 'query', required: true, schema: { type: 'integer', minimum: 1900, maximum: 2100 } },
            { name: 'month', in: 'query', required: true, schema: { type: 'integer', minimum: 1, maximum: 12 } },
            todayQueryParam,
            { name: 'weekStartsOn', in: 'query', required: false, schema: { type: 'string', enum: ['monday', 'sunday'] } },
          ],
          responses: {
            '200': { description: '42 格月历快照', content: jsonContent('MonthCalendarSnapshot') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
      },
      '/api/v1/reminders/upcoming': {
        get: {
          summary: '展开未来 N 天内所有本地提醒触发时间点',
          parameters: [
            todayQueryParam,
            { name: 'horizonDays', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 365 } },
          ],
          responses: {
            '200': { description: '提醒事件列表', content: jsonContent('UpcomingRemindersResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
      },
      '/api/v1/holidays/{year}': {
        get: {
          summary: '获取指定年份中国大陆法定节假日与调休安排',
          parameters: [
            { name: 'year', in: 'path', required: true, schema: { type: 'integer', minimum: 1900, maximum: 2100 } },
          ],
          responses: {
            '200': { description: '年度调休数据', content: jsonContent('HolidayYearSchedule') },
            ...errorResponses,
          },
        },
        put: {
          summary: '覆盖/热更新指定年份的法定节假日与调休安排',
          parameters: [
            { name: 'year', in: 'path', required: true, schema: { type: 'integer', minimum: 1900, maximum: 2100 } },
          ],
          requestBody: { required: true, content: jsonContent('HolidayYearSchedule') },
          responses: {
            '200': { description: '已保存', content: jsonContent('HolidayYearSchedule') },
            ...errorResponses,
          },
        },
      },
      '/api/v1/daily-tasks': {
        get: {
          summary: '列出每日 Todo 清单',
          parameters: [
            { name: 'includeArchived', in: 'query', required: false, schema: { type: 'boolean' } },
            todayQueryParam,
          ],
          responses: {
            '200': { description: '每日清单列表', content: jsonContent('DailyTaskListResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
        post: {
          summary: '创建每日 Todo 任务',
          parameters: [todayQueryParam],
          requestBody: { required: true, content: jsonContent('CreateDailyTaskRequest') },
          responses: {
            '201': { description: '已创建', content: jsonContent('DailyTask') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
            '409': { description: 'ID 冲突', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/daily-tasks/{id}': {
        patch: {
          summary: '更新每日 Todo 任务',
          parameters: [idPathParam],
          requestBody: { required: true, content: jsonContent('UpdateDailyTaskRequest') },
          responses: {
            '200': { description: '已更新', content: jsonContent('DailyTask') },
            ...errorResponses,
          },
        },
        delete: {
          summary: '软删除每日 Todo 任务',
          parameters: [idPathParam],
          responses: {
            '200': { description: '已软删除', content: jsonContent('DeleteResponse') },
            ...errorResponses,
          },
        },
      },
      '/api/v1/daily-tasks/{id}/complete': {
        post: {
          summary: '勾选每日 Todo（逾期项勾完自动刷新到今天，今日项勾完推进到明天）',
          parameters: [idPathParam, todayQueryParam],
          responses: {
            '200': { description: '流转结果与打卡日志', content: jsonContent('DailyTaskCompleteResponse') },
            ...errorResponses,
            '409': { description: '并发修改冲突', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/daily-tasks/{id}/uncomplete': {
        post: {
          summary: '撤销每日 Todo 最近一次勾选',
          parameters: [idPathParam, todayQueryParam],
          responses: {
            '200': { description: '撤销结果', content: jsonContent('DailyTaskUncompleteResponse') },
            ...errorResponses,
            '409': { description: '并发修改冲突', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/daily-tasks/{id}/logs': {
        get: {
          summary: '查询指定每日 Todo 的历史打卡日志',
          parameters: [
            idPathParam,
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 365 } },
          ],
          responses: {
            '200': { description: '日志列表', content: jsonContent('DailyTaskLogsResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
      },
      '/api/v1/todos': {
        get: {
          summary: '列出非每日待办',
          parameters: [
            { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['pending', 'completed', 'all'] } },
            { name: 'fromDate', in: 'query', required: false, schema: { type: 'string', format: 'date' } },
            { name: 'toDate', in: 'query', required: false, schema: { type: 'string', format: 'date' } },
          ],
          responses: {
            '200': { description: '待办列表', content: jsonContent('TodoListResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
        post: {
          summary: '创建非每日待办',
          requestBody: { required: true, content: jsonContent('CreateTodoRequest') },
          responses: {
            '201': { description: '已创建', content: jsonContent('TodoItem') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
            '409': { description: 'ID 冲突', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/todos/{id}': {
        patch: {
          summary: '更新非每日待办',
          parameters: [idPathParam],
          requestBody: { required: true, content: jsonContent('UpdateTodoRequest') },
          responses: {
            '200': { description: '已更新', content: jsonContent('TodoItem') },
            ...errorResponses,
          },
        },
        delete: {
          summary: '软删除非每日待办',
          parameters: [idPathParam],
          responses: {
            '200': { description: '已软删除', content: jsonContent('DeleteResponse') },
            ...errorResponses,
          },
        },
      },
      '/api/v1/todos/{id}/toggle': {
        post: {
          summary: '切换非每日待办完成状态',
          parameters: [idPathParam],
          responses: {
            '200': { description: '已切换', content: jsonContent('TodoItem') },
            ...errorResponses,
          },
        },
      },
      '/api/v1/special-days': {
        get: {
          summary: '列出生日与纪念日（含实时倒数日与累计日计算）',
          parameters: [
            { name: 'type', in: 'query', required: false, schema: { type: 'string', enum: ['birthday', 'anniversary', 'all'] } },
            todayQueryParam,
          ],
          responses: {
            '200': { description: '重要日子列表', content: jsonContent('SpecialDayListResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
        post: {
          summary: '创建生日或纪念日',
          requestBody: { required: true, content: jsonContent('CreateSpecialDayRequest') },
          responses: {
            '201': { description: '已创建', content: jsonContent('SpecialDay') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
            '409': { description: 'ID 冲突', content: jsonContent('ErrorResponse') },
          },
        },
      },
      '/api/v1/special-days/{id}': {
        patch: {
          summary: '更新生日或纪念日',
          parameters: [idPathParam],
          requestBody: { required: true, content: jsonContent('UpdateSpecialDayRequest') },
          responses: {
            '200': { description: '已更新', content: jsonContent('SpecialDay') },
            ...errorResponses,
            '409': { description: '并发修改冲突', content: jsonContent('ErrorResponse') },
          },
        },
        delete: {
          summary: '软删除生日或纪念日',
          parameters: [idPathParam],
          responses: {
            '200': { description: '已软删除', content: jsonContent('DeleteResponse') },
            ...errorResponses,
          },
        },
      },
      '/api/v1/sync': {
        post: {
          summary: '客户端离线队列双向增量同步（单调游标 + 原子 LWW + 墓碑）',
          requestBody: { required: true, content: jsonContent('SyncRequest') },
          responses: {
            '200': { description: '增量同步结果', content: jsonContent('SyncResponse') },
            '400': errorResponses['400'],
            '401': errorResponses['401'],
          },
        },
      },
    },
  };
}
