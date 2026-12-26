import { scheme } from "./material.js";
export const skins = ["minimal", "material_you", "soft_journal"] as const;
export type Skin = (typeof skins)[number];
export type Mode = "light" | "dark" | "system";
export function brightness(mode: string, systemDark: boolean) {
  return mode === "dark" || (mode === "system" && systemDark);
}
export const colorKeys = [
  "bg",
  "paper",
  "subtle",
  "line",
  "text",
  "sub",
  "muted",
  "a",
  "on-a",
  "soft",
  "overdue",
  "overdue-soft",
  "todo",
  "todo-soft",
  "birthday",
  "birthday-soft",
  "anniversary",
  "anniversary-soft",
  "cumulative",
  "cumulative-soft",
  "holiday-off",
  "holiday-work",
] as const;
type Palette = Record<(typeof colorKeys)[number], string>;
const fixed: Record<string, Palette> = {
  minimalLight: {
    bg: "#F6F7F9",
    paper: "#FFFFFF",
    subtle: "#F2F4F8",
    line: "#E5E8EF",
    text: "#181C24",
    sub: "#525C70",
    muted: "#5F6A7D",
    a: "#2563EB",
    "on-a": "#FFFFFF",
    soft: "#EBF2FF",
    overdue: "#C81E1E",
    "overdue-soft": "#FEF2F2",
    todo: "#2563EB",
    "todo-soft": "#EFF6FF",
    birthday: "#BE185D",
    "birthday-soft": "#FDF2F8",
    anniversary: "#6D28D9",
    "anniversary-soft": "#F5F3FF",
    cumulative: "#9A4406",
    "cumulative-soft": "#FFFBEB",
    "holiday-off": "#117035",
    "holiday-work": "#C2410C",
  },
  minimalDark: {
    bg: "#0D1117",
    paper: "#161B22",
    subtle: "#212833",
    line: "#2B3442",
    text: "#F0F4F8",
    sub: "#A8B6C8",
    muted: "#909EB2",
    a: "#60A5FA",
    "on-a": "#0B1A33",
    soft: "#1A2A42",
    overdue: "#F87171",
    "overdue-soft": "#2E171B",
    todo: "#60A5FA",
    "todo-soft": "#1A2A42",
    birthday: "#F472B6",
    "birthday-soft": "#2E1826",
    anniversary: "#A78BFA",
    "anniversary-soft": "#221C36",
    cumulative: "#FBBF24",
    "cumulative-soft": "#2D2414",
    "holiday-off": "#4ADE80",
    "holiday-work": "#FB923C",
  },
  softJournalLight: {
    bg: "#FAF6F0",
    paper: "#FFFDF9",
    subtle: "#F3ECE2",
    line: "#E7DCCB",
    text: "#2F261F",
    sub: "#635346",
    muted: "#6F6053",
    a: "#A84D33",
    "on-a": "#FFFBF7",
    soft: "#FAECE6",
    overdue: "#B83232",
    "overdue-soft": "#FCEEEE",
    todo: "#2F5C7C",
    "todo-soft": "#EBF2F7",
    birthday: "#A63C5B",
    "birthday-soft": "#FBECEF",
    anniversary: "#6D4A96",
    "anniversary-soft": "#F2ECF8",
    cumulative: "#965A12",
    "cumulative-soft": "#FDF3E3",
    "holiday-off": "#336E41",
    "holiday-work": "#A64B24",
  },
  softJournalDark: {
    bg: "#1B1714",
    paper: "#25201B",
    subtle: "#312A24",
    line: "#3F362E",
    text: "#F3EAE0",
    sub: "#C0B0A1",
    muted: "#AC9B8C",
    a: "#E89276",
    "on-a": "#2B150E",
    soft: "#3D2820",
    overdue: "#F08585",
    "overdue-soft": "#382020",
    todo: "#7EB0D1",
    "todo-soft": "#202E38",
    birthday: "#F096AF",
    "birthday-soft": "#362128",
    anniversary: "#BFA6E6",
    "anniversary-soft": "#2C2438",
    cumulative: "#EAB460",
    "cumulative-soft": "#362A1B",
    "holiday-off": "#7CC48A",
    "holiday-work": "#E5966A",
  },
};
export function mix(a: string, b: string, t: number) {
  return (
    "#" +
    [1, 3, 5]
      .map((i) =>
        Math.round(
          parseInt(a.slice(i, i + 2), 16) * (1 - t) +
            parseInt(b.slice(i, i + 2), 16) * t,
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
function material(dark: boolean, accent: string | null): Palette {
  const seed = accent && /^#[0-9a-f]{6}$/i.test(accent) ? accent : "#5B5CE6";
  const s = scheme(seed, dark);
  const shade = (v: string, t: number) => mix(s.surfaceContainer, v, t);
  return {
    bg: dark ? s.surface : s.surfaceContainerLow,
    paper: dark ? s.surfaceContainer : s.surfaceContainerLowest,
    subtle: dark ? s.surfaceContainerHigh : s.surfaceContainer,
    line: s.outlineVariant,
    text: s.onSurface,
    sub: s.onSurfaceVariant,
    muted: mix(s.onSurfaceVariant, s.outline, 0.25),
    a: s.primary,
    "on-a": s.onPrimary,
    soft: s.primaryContainer,
    overdue: s.error,
    "overdue-soft": dark ? shade(s.errorContainer, 0.55) : s.errorContainer,
    todo: s.primary,
    "todo-soft": s.primaryContainer,
    birthday: dark ? "#FFB2CC" : "#9C1652",
    "birthday-soft": dark ? shade("#6A1B4D", 0.45) : "#FCEBF3",
    anniversary: s.tertiary,
    "anniversary-soft": dark
      ? shade(s.tertiaryContainer, 0.55)
      : s.tertiaryContainer,
    cumulative: dark ? "#FFD685" : "#8C4500",
    "cumulative-soft": dark ? shade("#6E4700", 0.45) : "#FFF3E0",
    "holiday-off": dark ? "#6EE7A0" : "#0F6636",
    "holiday-work": dark ? "#FFA26B" : "#96350C",
  };
}
export function tokens(skin: Skin, dark: boolean, accent: string | null) {
  const palette =
    skin === "material_you"
      ? material(dark, accent)
      : fixed[
          (skin === "minimal" ? "minimal" : "softJournal") +
            (dark ? "Dark" : "Light")
        ];
  return {
    ...palette,
    radius: { minimal: 12, material_you: 18, soft_journal: 16 }[skin] + "px",
  };
}
