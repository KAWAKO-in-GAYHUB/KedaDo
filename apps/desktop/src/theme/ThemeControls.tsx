import type { Appearance } from "./useAppearance";
import { skins, type Mode, type Skin } from "./tokens";
const styles = {
  minimal: ["极简高效", "清爽克制、高信息密度"],
  material_you: ["Material You 动态取色", "使用 Windows 系统强调色"],
  soft_journal: ["柔和手账风", "温润纸感与低饱和暖色调"],
};
const modes = [
  ["light", "浅色"],
  ["dark", "深色"],
  ["system", "跟随系统"],
] as const;
type Props = {
  prefs: Appearance;
  change: (skin: Skin, material: string) => void;
  mode: (mode: Mode) => void;
  compact?: boolean;
};
export function ThemeControls({ prefs: p, change, mode, compact }: Props) {
  const switches = (
    <div className="segments" role="group" aria-label="外观模式">
      {modes.map(([id, name]) => (
        <button
          key={id}
          aria-pressed={p.mode === id}
          title={name}
          onClick={() => mode(id)}
        >
          {compact && id === "system" ? "自动" : name}
        </button>
      ))}
    </div>
  );
  const cards = (
    <div className="palettes" role="group" aria-label="视觉风格">
      {skins.map((s) => (
        <button
          key={s}
          data-preview={s}
          title={styles[s][0]}
          aria-label={styles[s][0]}
          aria-pressed={p.skin === s}
          onClick={() => change(s, p.material)}
        >
          <span className="swatch" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          {!compact && (
            <>
              <span>
                <b>{styles[s][0]}</b>
                <small>
                  {s === "material_you" && !p.accent
                    ? "未获取系统强调色，使用莫奈紫蓝"
                    : styles[s][1]}
                </small>
              </span>
              <span className="radio" aria-hidden="true" />
            </>
          )}
        </button>
      ))}
    </div>
  );
  if (compact)
    return (
      <div className="shortcuts">
        {cards}
        {switches}
      </div>
    );
  return (
    <section className="theme-card">
      <h3>主题</h3>
      {switches}
      {cards}
      <label>
        窗口材质
        <select
          disabled={!p.supported}
          value={p.supported ? p.material : "solid"}
          onChange={(e) => change(p.skin, e.target.value)}
        >
          <option value="solid">纯色</option>
          <option value="mica">云母 · Mica</option>
          <option value="acrylic">亚克力 · Acrylic</option>
        </select>
      </label>
      {(!p.supported || (p.material !== "solid" && !p.applied)) && (
        <small>当前系统或窗口不支持该材质，已使用纯色。</small>
      )}
    </section>
  );
}
