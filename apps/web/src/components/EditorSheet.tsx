import type {
  DailyRepeatType,
  DailyTask,
  ReminderRule,
  SpecialDay,
  TodoItem,
  TodoPriority,
} from '@kedado/shared';
import { useState } from 'react';
import {
  createDailyTask,
  createSpecialDay,
  createTodo,
  deleteDailyTask,
  deleteSpecialDay,
  deleteTodo,
  updateDailyTask,
  updateSpecialDay,
  updateTodo,
} from '../api';

export type EditorTarget =
  | { kind: 'daily'; item: DailyTask | null; defaultDate: string }
  | { kind: 'todo'; item: TodoItem | null; defaultDate: string }
  | { kind: 'special'; item: SpecialDay | null; defaultDate: string };

interface Props {
  target: EditorTarget;
  onClose: () => void;
  onSaved: () => void;
}

const WEEKDAYS = [
  { v: 1, label: '一' },
  { v: 2, label: '二' },
  { v: 3, label: '三' },
  { v: 4, label: '四' },
  { v: 5, label: '五' },
  { v: 6, label: '六' },
  { v: 7, label: '日' },
];

function buildReminderRulesFromPreset(
  preset: string,
  originalRules: ReminderRule[] | undefined,
  defaultTimeOfDay = '09:00',
): ReminderRule[] {
  if (preset === 'custom') return originalRules ?? [];
  if (preset === 'none') return [];
  if (preset === 'on_time') return [{ triggerType: 'on_time', offsetValue: 0 }];
  if (preset === 'before_15m') return [{ triggerType: 'before_minutes', offsetValue: 15 }];
  if (preset === 'before_1h') return [{ triggerType: 'before_hours', offsetValue: 1 }];
  if (preset === 'before_1d') {
    return [{ triggerType: 'before_days', offsetValue: 1, timeOfDay: defaultTimeOfDay }];
  }
  if (preset === 'before_3d_and_day') {
    return [
      { triggerType: 'before_days', offsetValue: 3, timeOfDay: defaultTimeOfDay },
      { triggerType: 'on_time', offsetValue: 0 },
    ];
  }
  return [];
}

function detectReminderPreset(
  rules: ReminderRule[] | undefined,
  allowBeforeDays: boolean,
): string {
  if (!rules || rules.length === 0) return 'none';
  if (rules.length === 1) {
    const r = rules[0];
    if (r.triggerType === 'on_time' && r.offsetValue === 0) return 'on_time';
    if (r.triggerType === 'before_minutes' && r.offsetValue === 15) return 'before_15m';
    if (r.triggerType === 'before_hours' && r.offsetValue === 1) return 'before_1h';
    if (allowBeforeDays && r.triggerType === 'before_days' && r.offsetValue === 1) {
      return 'before_1d';
    }
    return 'custom';
  }
  if (
    allowBeforeDays &&
    rules.length === 2 &&
    rules.some((r) => r.triggerType === 'before_days' && r.offsetValue === 3) &&
    rules.some((r) => r.triggerType === 'on_time' && r.offsetValue === 0)
  ) {
    return 'before_3d_and_day';
  }
  return 'custom';
}

export function EditorSheet({ target, onClose, onSaved }: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Common
  const [title, setTitle] = useState(target.item?.title ?? '');
  const [notes, setNotes] = useState(target.item?.notes ?? '');

  // Daily
  const dailyItem = target.kind === 'daily' ? target.item : null;
  const [dailyDueDate, setDailyDueDate] = useState(dailyItem?.dueDate ?? target.defaultDate);
  const [dailyDueDateTouched, setDailyDueDateTouched] = useState(false);
  const [repeatType, setRepeatType] = useState<DailyRepeatType>(dailyItem?.repeatType ?? 'daily');
  const [repeatWeekdays, setRepeatWeekdays] = useState<number[]>(
    dailyItem?.repeatWeekdays?.length ? dailyItem.repeatWeekdays : [1, 2, 3, 4, 5],
  );
  const [repeatMonthDay, setRepeatMonthDay] = useState<number>(dailyItem?.repeatMonthDay ?? 1);
  const [dailyReminderTime, setDailyReminderTime] = useState(dailyItem?.reminderTime ?? '09:00');
  const [dailyReminderPreset, setDailyReminderPreset] = useState(() =>
    dailyItem ? detectReminderPreset(dailyItem.reminders, false) : 'on_time',
  );

  // Todo
  const todoItem = target.kind === 'todo' ? target.item : null;
  const [todoDueDate, setTodoDueDate] = useState(todoItem?.dueDate ?? '');
  const [todoIsAllDay, setTodoIsAllDay] = useState(todoItem ? todoItem.isAllDay : true);
  const [todoDueTime, setTodoDueTime] = useState(todoItem?.dueTime ?? '09:00');
  const [todoPriority, setTodoPriority] = useState<TodoPriority>(todoItem?.priority ?? 'none');
  const [todoTagsText, setTodoTagsText] = useState((todoItem?.tags ?? []).join(', '));
  const [todoReminderPreset, setTodoReminderPreset] = useState(() =>
    todoItem ? detectReminderPreset(todoItem.reminders, true) : 'none',
  );

  // Special Day
  const specialItem = target.kind === 'special' ? target.item : null;
  const [sdType, setSdType] = useState<'birthday' | 'anniversary'>(specialItem?.type ?? 'birthday');
  const [sdCalType, setSdCalType] = useState<'solar' | 'lunar'>(
    specialItem?.calendarType ?? 'solar',
  );
  const [sdYear, setSdYear] = useState<string>(
    specialItem?.originYear ? String(specialItem.originYear) : '',
  );
  const [sdMonth, setSdMonth] = useState<number>(specialItem?.originMonth ?? 1);
  const [sdDay, setSdDay] = useState<number>(specialItem?.originDay ?? 1);
  const [sdIsLeap, setSdIsLeap] = useState<boolean>(specialItem?.isLeapMonth ?? false);
  const [sdEnableCountdown, setSdEnableCountdown] = useState<boolean>(
    specialItem ? specialItem.enableCountdown : true,
  );
  const [sdEnableCumulative, setSdEnableCumulative] = useState<boolean>(
    specialItem ? specialItem.enableCumulative : false,
  );
  const [sdIntervalDays, setSdIntervalDays] = useState<string>(
    specialItem
      ? specialItem.cumulativeIntervalDays !== null
        ? String(specialItem.cumulativeIntervalDays)
        : ''
      : '100',
  );
  const [sdDefaultTime, setSdDefaultTime] = useState(specialItem?.defaultReminderTime ?? '09:00');
  const [sdReminderPreset, setSdReminderPreset] = useState(() =>
    specialItem ? detectReminderPreset(specialItem.countdownReminders, true) : 'before_3d_and_day',
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('请输入标题');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (target.kind === 'daily') {
        const reminders =
          dailyReminderTime && dailyReminderPreset !== 'none'
            ? buildReminderRulesFromPreset(dailyReminderPreset, dailyItem?.reminders)
            : [];
        const basePayload = {
          title: title.trim(),
          notes: notes.trim(),
          repeatType,
          repeatWeekdays: repeatType === 'weekly' ? repeatWeekdays : [],
          repeatMonthDay: repeatType === 'monthly' ? Math.max(1, Math.min(31, Math.floor(repeatMonthDay))) : null,
          reminderTime: dailyReminderTime || null,
          reminders,
          sortOrder: dailyItem?.sortOrder ?? 0,
        };
        if (target.item) {
          await updateDailyTask(target.item.id, {
            ...basePayload,
            ...(dailyDueDateTouched ? { dueDate: dailyDueDate } : {}),
          });
        } else {
          await createDailyTask({
            ...basePayload,
            // 若用户未手动指定日期且选择了非 daily 规则，留空交给服务端自动计算首个合法重复日
            ...(dailyDueDateTouched || repeatType === 'daily' ? { dueDate: dailyDueDate } : {}),
          });
        }
      } else if (target.kind === 'todo') {
        const tags = todoTagsText
          .split(/[,，]/)
          .map((t) => t.trim().slice(0, 32))
          .filter(Boolean);
        const reminders =
          todoDueDate && todoReminderPreset !== 'none'
            ? buildReminderRulesFromPreset(todoReminderPreset, todoItem?.reminders, '09:00')
            : [];
        const payload = {
          title: title.trim(),
          notes: notes.trim(),
          dueDate: todoDueDate || null,
          dueTime: todoDueDate && !todoIsAllDay ? todoDueTime || '09:00' : null,
          isAllDay: todoIsAllDay,
          priority: todoPriority,
          tags,
          reminders,
          showOnWidget: todoItem?.showOnWidget ?? true,
        };
        if (target.item) {
          await updateTodo(target.item.id, payload);
        } else {
          await createTodo(payload);
        }
      } else {
        if (!sdEnableCountdown && !sdEnableCumulative) {
          throw new Error('倒数日和累计日模式至少开启一项');
        }
        const parsedYear = sdYear.trim() ? Number(sdYear.trim()) : null;
        if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100)) {
          throw new Error('起始年份必须为 1900~2100 之间的整数');
        }
        if (sdEnableCumulative && !parsedYear) {
          throw new Error('开启累计日模式时必须填写起始年份');
        }
        const maxDay = sdCalType === 'lunar' ? 30 : 31;
        if (!Number.isInteger(sdMonth) || sdMonth < 1 || sdMonth > 12) {
          throw new Error('月份必须为 1~12 的整数');
        }
        if (!Number.isInteger(sdDay) || sdDay < 1 || sdDay > maxDay) {
          throw new Error(`日期必须为 1~${maxDay} 的整数`);
        }
        const parsedInterval = sdIntervalDays.trim() ? Number(sdIntervalDays.trim()) : null;
        if (parsedInterval !== null && (!Number.isInteger(parsedInterval) || parsedInterval < 1)) {
          throw new Error('循环里程碑间隔天数必须为正整数');
        }

        const timeOfDay = sdDefaultTime || '09:00';
        const countdownReminders = sdEnableCountdown
          ? buildReminderRulesFromPreset(
              sdReminderPreset,
              specialItem?.countdownReminders,
              timeOfDay,
            )
          : [];
        // 保留已有条目的累计日高级配置，不静默覆写桌面端/MCP 设定的字段
        const cumulativeReminders = sdEnableCumulative
          ? specialItem?.cumulativeReminders?.length
            ? specialItem.cumulativeReminders
            : [{ triggerType: 'on_time' as const, offsetValue: 0 }]
          : [];
        const cumulativeMilestones = sdEnableCumulative
          ? specialItem?.cumulativeMilestones?.length
            ? specialItem.cumulativeMilestones
            : [100, 365, 520, 1000]
          : [];

        const payload = {
          title: title.trim(),
          notes: notes.trim(),
          type: sdType,
          calendarType: sdCalType,
          originYear: parsedYear,
          originMonth: sdMonth,
          originDay: sdDay,
          isLeapMonth: sdCalType === 'lunar' ? sdIsLeap : false,
          leapMonthPolicy: specialItem?.leapMonthPolicy ?? ('leap_then_normal' as const),
          enableCountdown: sdEnableCountdown,
          enableCumulative: sdEnableCumulative,
          cumulativeIncludeStartDay: specialItem?.cumulativeIncludeStartDay ?? false,
          cumulativeIntervalDays: sdEnableCumulative ? parsedInterval : null,
          cumulativeMilestones,
          countdownReminders,
          cumulativeReminders,
          defaultReminderTime: timeOfDay,
          showOnWidget: specialItem?.showOnWidget ?? true,
        };
        if (target.item) {
          await updateSpecialDay(target.item.id, payload);
        } else {
          await createSpecialDay(payload);
        }
      }

      // 写入成功后立即关闭弹层再异步刷新列表，避免刷新失败时用户重点保存造成重复创建
      onClose();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!target.item) return;
    setSaving(true);
    setError(null);
    try {
      if (target.kind === 'daily') await deleteDailyTask(target.item.id);
      else if (target.kind === 'todo') await deleteTodo(target.item.id);
      else await deleteSpecialDay(target.item.id);
      onClose();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const kindLabel =
    target.kind === 'daily' ? '每日任务' : target.kind === 'todo' ? '普通待办' : '纪念日 / 生日';

  return (
    <div
      className="sheet-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <form className="sheet-panel" onSubmit={handleSave}>
        <div className="sheet-header">
          <button type="button" className="sm" onClick={onClose} disabled={saving}>
            取消
          </button>
          <h3>{target.item ? `编辑${kindLabel}` : `新建${kindLabel}`}</h3>
          <button type="submit" className="primary sm" disabled={saving}>
            {saving ? '保存中...' : '保存'}
          </button>
        </div>

        <div className="sheet-body">
          {error && <div className="banner err">{error}</div>}

          <div className="field">
            <label>标题</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={`输入${kindLabel}标题`}
              required
            />
          </div>

          {target.kind === 'daily' && (
            <>
              <div className="grid-2">
                <div className="field">
                  <label>当前计划日期</label>
                  <input
                    type="date"
                    value={dailyDueDate}
                    onChange={(e) => {
                      setDailyDueDate(e.target.value);
                      setDailyDueDateTouched(true);
                    }}
                  />
                </div>
                <div className="field">
                  <label>重复规则</label>
                  <select
                    value={repeatType}
                    onChange={(e) => setRepeatType(e.target.value as DailyRepeatType)}
                  >
                    <option value="daily">每天</option>
                    <option value="workday">仅法定工作日（自动避开调休/节假日）</option>
                    <option value="weekly">每周指定星期</option>
                    <option value="monthly">每月指定日期</option>
                  </select>
                </div>
              </div>

              {repeatType === 'weekly' && (
                <div className="field">
                  <label>选择星期</label>
                  <div className="chip-group">
                    {WEEKDAYS.map((w) => {
                      const active = repeatWeekdays.includes(w.v);
                      return (
                        <button
                          key={w.v}
                          type="button"
                          className={`chip ${active ? 'active' : ''}`}
                          onClick={() => {
                            setRepeatWeekdays((prev) =>
                              prev.includes(w.v)
                                ? prev.length > 1
                                  ? prev.filter((x) => x !== w.v)
                                  : prev
                                : [...prev, w.v].sort((a, b) => a - b),
                            );
                          }}
                        >
                          周{w.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {repeatType === 'monthly' && (
                <div className="field">
                  <label>每月几号（1~31）</label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={repeatMonthDay}
                    onChange={(e) => setRepeatMonthDay(Number(e.target.value) || 1)}
                  />
                </div>
              )}

              <div className="grid-2">
                <div className="field">
                  <label>提醒时刻</label>
                  <input
                    type="time"
                    value={dailyReminderTime}
                    onChange={(e) => setDailyReminderTime(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>提醒规则</label>
                  <select
                    value={dailyReminderPreset}
                    onChange={(e) => setDailyReminderPreset(e.target.value)}
                  >
                    {dailyReminderPreset === 'custom' && (
                      <option value="custom">保留原自定义提醒 ({dailyItem?.reminders.length ?? 0} 条)</option>
                    )}
                    <option value="none">不提醒</option>
                    <option value="on_time">准点提醒</option>
                    <option value="before_15m">提前 15 分钟</option>
                    <option value="before_1h">提前 1 小时</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {target.kind === 'todo' && (
            <>
              <div className="grid-2">
                <div className="field">
                  <label>截止日期（可选）</label>
                  <input
                    type="date"
                    value={todoDueDate}
                    onChange={(e) => setTodoDueDate(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>优先级</label>
                  <select
                    value={todoPriority}
                    onChange={(e) => setTodoPriority(e.target.value as TodoPriority)}
                  >
                    <option value="none">无</option>
                    <option value="low">低</option>
                    <option value="medium">中</option>
                    <option value="high">高</option>
                  </select>
                </div>
              </div>

              {todoDueDate && (
                <div className="grid-2">
                  <div className="field">
                    <label>时间模式</label>
                    <select
                      value={todoIsAllDay ? 'all_day' : 'timed'}
                      onChange={(e) => setTodoIsAllDay(e.target.value === 'all_day')}
                    >
                      <option value="all_day">全天</option>
                      <option value="timed">指定时刻</option>
                    </select>
                  </div>
                  {!todoIsAllDay && (
                    <div className="field">
                      <label>具体时刻</label>
                      <input
                        type="time"
                        value={todoDueTime}
                        onChange={(e) => setTodoDueTime(e.target.value)}
                      />
                    </div>
                  )}
                </div>
              )}

              {todoDueDate && (
                <div className="field">
                  <label>提醒规则</label>
                  <select
                    value={todoReminderPreset}
                    onChange={(e) => setTodoReminderPreset(e.target.value)}
                  >
                    {todoReminderPreset === 'custom' && (
                      <option value="custom">保留原自定义提醒 ({todoItem?.reminders.length ?? 0} 条)</option>
                    )}
                    <option value="none">不提醒</option>
                    <option value="on_time">准点提醒</option>
                    <option value="before_15m">提前 15 分钟</option>
                    <option value="before_1h">提前 1 小时</option>
                    <option value="before_1d">提前 1 天 (09:00)</option>
                  </select>
                </div>
              )}

              <div className="field">
                <label>标签（逗号分隔）</label>
                <input
                  type="text"
                  value={todoTagsText}
                  onChange={(e) => setTodoTagsText(e.target.value)}
                  placeholder="例如：工作, 重要"
                />
              </div>
            </>
          )}

          {target.kind === 'special' && (
            <>
              <div className="grid-2">
                <div className="field">
                  <label>类型</label>
                  <select
                    value={sdType}
                    onChange={(e) => setSdType(e.target.value as 'birthday' | 'anniversary')}
                  >
                    <option value="birthday">生日</option>
                    <option value="anniversary">纪念日</option>
                  </select>
                </div>
                <div className="field">
                  <label>历法</label>
                  <select
                    value={sdCalType}
                    onChange={(e) => setSdCalType(e.target.value as 'solar' | 'lunar')}
                  >
                    <option value="solar">公历</option>
                    <option value="lunar">农历</option>
                  </select>
                </div>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label>起始年份（可选，累计日必填）</label>
                  <input
                    type="number"
                    min={1900}
                    max={2100}
                    placeholder="例如 1998"
                    value={sdYear}
                    onChange={(e) => setSdYear(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>月 / 日</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={sdMonth}
                      onChange={(e) => setSdMonth(Number(e.target.value) || 1)}
                      aria-label="月"
                    />
                    <input
                      type="number"
                      min={1}
                      max={sdCalType === 'lunar' ? 30 : 31}
                      value={sdDay}
                      onChange={(e) => setSdDay(Number(e.target.value) || 1)}
                      aria-label="日"
                    />
                  </div>
                </div>
              </div>

              {sdCalType === 'lunar' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={sdIsLeap}
                    onChange={(e) => setSdIsLeap(e.target.checked)}
                    style={{ width: 20, height: 20 }}
                  />
                  闰月
                </label>
              )}

              <div className="chip-group">
                <button
                  type="button"
                  className={`chip ${sdEnableCountdown ? 'active' : ''}`}
                  onClick={() => setSdEnableCountdown((v) => !v)}
                >
                  倒数日模式
                </button>
                <button
                  type="button"
                  className={`chip ${sdEnableCumulative ? 'active' : ''}`}
                  onClick={() => setSdEnableCumulative((v) => !v)}
                >
                  累计日 / 里程碑模式
                </button>
              </div>

              {sdEnableCumulative && (
                <div className="field">
                  <label>循环里程碑间隔天数（留空则不循环）</label>
                  <input
                    type="number"
                    min={1}
                    placeholder="例如 100"
                    value={sdIntervalDays}
                    onChange={(e) => setSdIntervalDays(e.target.value)}
                  />
                </div>
              )}

              <div className="grid-2">
                <div className="field">
                  <label>默认提醒时刻</label>
                  <input
                    type="time"
                    value={sdDefaultTime}
                    onChange={(e) => setSdDefaultTime(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>倒数提醒规则</label>
                  <select
                    value={sdReminderPreset}
                    onChange={(e) => setSdReminderPreset(e.target.value)}
                  >
                    {sdReminderPreset === 'custom' && (
                      <option value="custom">
                        保留原自定义提醒 ({specialItem?.countdownReminders.length ?? 0} 条)
                      </option>
                    )}
                    <option value="none">不提醒</option>
                    <option value="before_3d_and_day">提前 3 天 + 当天</option>
                    <option value="before_1d">提前 1 天</option>
                    <option value="on_time">仅当天</option>
                  </select>
                </div>
              </div>
            </>
          )}

          <div className="field">
            <label>备注</label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="补充说明（可选）"
            />
          </div>

          {target.item && (
            <div style={{ paddingTop: 12, borderTop: '1px solid var(--line)' }}>
              {!confirmDelete ? (
                <button
                  type="button"
                  className="danger"
                  onClick={() => setConfirmDelete(true)}
                  disabled={saving}
                >
                  删除此条目
                </button>
              ) : (
                <div className="btn-row">
                  <span className="muted">确认删除？</span>
                  <button type="button" className="danger" onClick={handleDelete} disabled={saving}>
                    确认删除
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(false)} disabled={saving}>
                    取消
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
