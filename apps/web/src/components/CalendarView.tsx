import type { CalendarMonthCell, CalendarMonthSnapshot } from '@kedado/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getMonthCalendar } from '../api';

interface Props {
  today: string;
  refreshTick: number;
}

const WEEKDAY_HEADERS = ['一', '二', '三', '四', '五', '六', '日'];

export function CalendarView({ today, refreshTick }: Props) {
  const initialParts = today.split('-').map(Number);
  const [year, setYear] = useState(initialParts[0] || new Date().getFullYear());
  const [month, setMonth] = useState(initialParts[1] || new Date().getMonth() + 1);
  const [snapshot, setSnapshot] = useState<CalendarMonthSnapshot | null>(null);
  const [selectedDate, setSelectedDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadMonth = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setError(null);
    try {
      const data = await getMonthCalendar(year, month);
      if (seq === reqSeqRef.current) {
        setSnapshot(data);
      }
    } catch (err) {
      if (seq === reqSeqRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
  }, [year, month]);

  useEffect(() => {
    void loadMonth();
  }, [loadMonth, refreshTick]);

  const shiftMonth = (delta: number) => {
    const d = new Date(year, month - 1 + delta, 1);
    setYear(d.getFullYear());
    setMonth(d.getMonth() + 1);
  };

  const selectedCell: CalendarMonthCell | undefined = snapshot?.cells.find(
    (c) => c.date === selectedDate,
  );

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h3>
            {year} 年 {month} 月
          </h3>
          <div className="btn-row">
            <button type="button" className="sm" onClick={() => shiftMonth(-1)}>
              上月
            </button>
            <button
              type="button"
              className="sm"
              onClick={() => {
                const [ty, tm] = today.split('-').map(Number);
                if (ty && tm) {
                  setYear(ty);
                  setMonth(tm);
                }
                setSelectedDate(today);
              }}
            >
              今天
            </button>
            <button type="button" className="sm" onClick={() => shiftMonth(1)}>
              下月
            </button>
          </div>
        </div>

        {error && <div className="banner err">{error}</div>}

        <div className="cal-weekdays">
          {WEEKDAY_HEADERS.map((w) => (
            <div key={w}>周{w}</div>
          ))}
        </div>

        <div className="cal-grid">
          {(snapshot?.cells ?? []).map((cell) => {
            const hasTodo = cell.reminders.some((r) => r.kind === 'todo');
            const hasBirthday = cell.reminders.some((r) => r.kind === 'birthday');
            const hasAnniv = cell.reminders.some(
              (r) => r.kind === 'anniversary_countdown' || r.kind === 'anniversary_cumulative',
            );

            return (
              <button
                key={cell.date}
                type="button"
                className={`cal-cell ${cell.inCurrentMonth ? '' : 'other-month'} ${
                  cell.isToday ? 'today' : ''
                } ${cell.date === selectedDate ? 'selected' : ''}`}
                onClick={() => setSelectedDate(cell.date)}
              >
                <div className="cal-day-num">
                  <span>{cell.day}</span>
                  {cell.statutoryBadge === 'off' && <span className="cal-tag-off">休</span>}
                  {cell.statutoryBadge === 'work' && <span className="cal-tag-work">班</span>}
                </div>
                <div className="cal-lunar">{cell.subLabel}</div>
                <div className="cal-dots">
                  {hasTodo && <span className="cal-dot" style={{ background: 'var(--todo)' }} />}
                  {hasBirthday && (
                    <span className="cal-dot" style={{ background: 'var(--birthday)' }} />
                  )}
                  {hasAnniv && (
                    <span className="cal-dot" style={{ background: 'var(--anniversary)' }} />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h3>
            {selectedDate}
            {selectedCell ? ` · 农历${selectedCell.lunarFullText}` : ''}
          </h3>
          {selectedCell?.statutoryBadge && (
            <span
              className={`pill ${selectedCell.statutoryBadge === 'off' ? 'ok' : 'overdue'}`}
            >
              {selectedCell.statutoryName ?? ''}{' '}
              ({selectedCell.statutoryBadge === 'off' ? '休' : '调休上班'})
            </span>
          )}
        </div>

        {!selectedCell || selectedCell.reminders.length === 0 ? (
          <p className="muted">当日暂无待办或纪念日安排。</p>
        ) : (
          <div className="task-list">
            {selectedCell.reminders.map((ev, i) => (
              <div className="list-item" key={`${ev.kind}-${ev.id}-${i}`}>
                <div>
                  <strong>{ev.title}</strong>
                  {ev.time && <small>{ev.time}</small>}
                </div>
                <span
                  className={`pill ${
                    ev.kind === 'todo'
                      ? ev.completed
                        ? 'ok'
                        : 'todo'
                      : ev.kind === 'birthday'
                        ? 'birthday'
                        : ev.kind === 'anniversary_cumulative'
                          ? 'cumulative'
                          : 'anniversary'
                  }`}
                >
                  {ev.kind === 'todo'
                    ? ev.completed
                      ? '已完成待办'
                      : '待办'
                    : ev.kind === 'birthday'
                      ? '生日'
                      : ev.kind === 'anniversary_cumulative'
                        ? '累计里程碑'
                        : '纪念日'}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
