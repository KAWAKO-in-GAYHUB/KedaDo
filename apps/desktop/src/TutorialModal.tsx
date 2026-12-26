import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export interface TutorialStep {
  title: string;
  subtitle: string;
  icon: "daily" | "todo" | "gift" | "calendar" | "settings";
  targetPage: number;
  targetLabel: string;
  bullets: string[];
  tip: string;
}

export const DESKTOP_TUTORIAL_STEPS: TutorialStep[] = [
  {
    title: "每日清单与自定义重复",
    subtitle: "把习惯、周期打卡和工作日例行任务装进这里",
    icon: "daily",
    targetPage: 1,
    targetLabel: "前往「每日清单」",
    bullets: [
      "支持 4 种重复规则：每日重复（默认）、工作日重复（自动避开法定节假日并包含调休补班）、每周自定义某几天、每月指定几号。",
      "前一天未完成只保留 1 条逾期提示，不刷屏；补勾后自动切回今天或下个重复日。",
      "点击任意任务即可在右侧详情面板修改重复规则与提醒时刻。",
    ],
    tip: "小贴士：工作日重复会自动结合中国大陆法定放假与补班安排。",
  },
  {
    title: "非每日待办",
    subtitle: "管理一次性工作事项与带截止时间的任务",
    icon: "todo",
    targetPage: 2,
    targetLabel: "前往「非每日待办」",
    bullets: [
      "在顶部输入框输入标题回车即可快速新增，右侧面板可设置截止日期、具体时间、优先级和 #标签。",
      "支持到点、提前分钟、提前小时、提前天数多条提醒规则组合。",
      "设置中还可开启全局快捷键，随时唤起快速录入小窗。",
    ],
    tip: "小贴士：留空截止时间即为全天待办，不填日期则进入待办收集箱。",
  },
  {
    title: "纪念日与生日",
    subtitle: "公历农历都支持，倒数日与累计日双轨追踪",
    icon: "gift",
    targetPage: 3,
    targetLabel: "前往「纪念日与生日」",
    bullets: [
      "同时支持公历与农历（含闰月策略），无需年份也能记录生日。",
      "可同时开启「倒数日」与「累计日」，自动计算周年/岁数和已累计天数。",
      "支持每 N 天周期提醒或自定义 100 / 520 / 1000 天里程碑提醒。",
    ],
    tip: "小贴士：右侧「近期倒数与里程碑」看板会按剩余天数自动置顶最近的重要日子。",
  },
  {
    title: "月历与法定调休视图",
    subtitle: "一屏总览日程、农历节气与休/班标记",
    icon: "calendar",
    targetPage: 4,
    targetLabel: "前往「月历」",
    bullets: [
      "月历内置农历日期、传统节日、二十四节气与法定「休」「班」调休角标。",
      "点击任意日期，即可查看或快速添加该天的待办与提醒。",
      "在「今日工作台」也能同步看到本月日历与今日全部安排。",
    ],
    tip: "小贴士：节假日数据支持云端同步更新，跨年自动衔接。",
  },
  {
    title: "多端同步与桌面效率工具",
    subtitle: "手机桌面实时同步，支持桌面微件与快捷键",
    icon: "settings",
    targetPage: 5,
    targetLabel: "前往「设置」",
    bullets: [
      "在「设置」中配置同步服务地址与 API Key，即可与手机版双向增量同步。",
      "可开启桌面悬浮微件（今日清单 / 月历双视图）以及开机自启动。",
      "左下角随时可打开使用教程、手动触发同步或查看版本更新，主题与外观可在「设置 → 外观」中调整。",
    ],
    tip: "准备好了吗？点击「开始使用」回到工作台，创建你的第一条任务吧！",
  },
];

export function TutorialModal({
  open,
  onClose,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (pageIndex: number) => void;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    const prevFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      prevFocused?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const step = DESKTOP_TUTORIAL_STEPS[stepIndex];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === DESKTOP_TUTORIAL_STEPS.length - 1;

  return (
    <div
      className="tutorial-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tutorial-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="tutorial-card">
        <div className="tutorial-header">
          <span className="tutorial-badge">
            新手教程 · {stepIndex + 1} / {DESKTOP_TUTORIAL_STEPS.length}
          </span>
          <button
            ref={closeRef}
            type="button"
            className="tutorial-close"
            aria-label="关闭教程"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="tutorial-hero">
          <div className="tutorial-icon">
            <Icon name={step.icon} />
          </div>
          <div>
            <h3 id="tutorial-title">{step.title}</h3>
            <p className="tutorial-subtitle">{step.subtitle}</p>
          </div>
        </div>

        <ul className="tutorial-bullets">
          {step.bullets.map((b, i) => (
            <li key={i}>{b}</li>
          ))}
        </ul>

        <div className="tutorial-tip">
          <span>{step.tip}</span>
          <button
            type="button"
            className="link"
            onClick={() => {
              onClose();
              onNavigate(step.targetPage);
            }}
          >
            {step.targetLabel} →
          </button>
        </div>

        <div className="tutorial-dots" role="tablist" aria-label="教程步骤">
          {DESKTOP_TUTORIAL_STEPS.map((s, i) => (
            <button
              type="button"
              role="tab"
              aria-selected={i === stepIndex}
              aria-label={`第 ${i + 1} 步：${s.title}`}
              key={i}
              className={i === stepIndex ? "active" : ""}
              onClick={() => setStepIndex(i)}
            />
          ))}
        </div>

        <div className="tutorial-actions">
          <button type="button" className="link" onClick={onClose}>
            跳过教程
          </button>
          <div className="tutorial-nav-btns">
            {!isFirst && (
              <button type="button" onClick={() => setStepIndex(stepIndex - 1)}>
                上一步
              </button>
            )}
            {isLast ? (
              <button
                type="button"
                className="primary"
                onClick={onClose}
              >
                开始使用
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={() => setStepIndex(stepIndex + 1)}
              >
                下一步
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
