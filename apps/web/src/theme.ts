export type Skin = 'minimal' | 'material_you' | 'soft_journal';
export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemePalette {
  bg: string;
  paper: string;
  subtle: string;
  line: string;
  text: string;
  sub: string;
  muted: string;
  accent: string;
  onAccent: string;
  soft: string;
  overdue: string;
  overdueSoft: string;
  todo: string;
  todoSoft: string;
  birthday: string;
  birthdaySoft: string;
  anniversary: string;
  anniversarySoft: string;
  cumulative: string;
  cumulativeSoft: string;
  holidayOff: string;
  holidayWork: string;
  radius: string;
}

const PALETTES: Record<`${Skin}_${'light' | 'dark'}`, ThemePalette> = {
  minimal_light: {
    bg: '#F6F7F9',
    paper: '#FFFFFF',
    subtle: '#F0F2F6',
    line: '#E5E8EF',
    text: '#181C24',
    sub: '#525C70',
    muted: '#667085',
    accent: '#2563EB',
    onAccent: '#FFFFFF',
    soft: '#EBF2FF',
    overdue: '#C81E1E',
    overdueSoft: '#FEF2F2',
    todo: '#2563EB',
    todoSoft: '#EFF6FF',
    birthday: '#BE185D',
    birthdaySoft: '#FDF2F8',
    anniversary: '#6D28D9',
    anniversarySoft: '#F5F3FF',
    cumulative: '#9A4406',
    cumulativeSoft: '#FFFBEB',
    holidayOff: '#117035',
    holidayWork: '#C2410C',
    radius: '12px',
  },
  minimal_dark: {
    bg: '#0D1117',
    paper: '#161B22',
    subtle: '#212833',
    line: '#2B3442',
    text: '#F0F4F8',
    sub: '#A8B6C8',
    muted: '#8B98AB',
    accent: '#60A5FA',
    onAccent: '#0B1A33',
    soft: '#1A2A42',
    overdue: '#F87171',
    overdueSoft: '#2E171B',
    todo: '#60A5FA',
    todoSoft: '#1A2A42',
    birthday: '#F472B6',
    birthdaySoft: '#2E1826',
    anniversary: '#A78BFA',
    anniversarySoft: '#221C36',
    cumulative: '#FBBF24',
    cumulativeSoft: '#2D2414',
    holidayOff: '#4ADE80',
    holidayWork: '#FB923C',
    radius: '12px',
  },
  material_you_light: {
    bg: '#F4F3FA',
    paper: '#FFFFFF',
    subtle: '#EAE8F5',
    line: '#DDD9EC',
    text: '#1C1B24',
    sub: '#4B475C',
    muted: '#6E6980',
    accent: '#5B5CE6',
    onAccent: '#FFFFFF',
    soft: '#E6E6FF',
    overdue: '#BA1A1A',
    overdueSoft: '#FFDAD6',
    todo: '#5B5CE6',
    todoSoft: '#E6E6FF',
    birthday: '#9C1652',
    birthdaySoft: '#FCEBF3',
    anniversary: '#7B3E94',
    anniversarySoft: '#F3E5F8',
    cumulative: '#8C4500',
    cumulativeSoft: '#FFF3E0',
    holidayOff: '#0F6636',
    holidayWork: '#96350C',
    radius: '18px',
  },
  material_you_dark: {
    bg: '#13131A',
    paper: '#1D1D26',
    subtle: '#282834',
    line: '#363646',
    text: '#ECEBF5',
    sub: '#BCB8CC',
    muted: '#9692A8',
    accent: '#B9BBFF',
    onAccent: '#1E1F66',
    soft: '#2E3063',
    overdue: '#FFB4AB',
    overdueSoft: '#4A1F1F',
    todo: '#B9BBFF',
    todoSoft: '#2E3063',
    birthday: '#FFB2CC',
    birthdaySoft: '#421D31',
    anniversary: '#E2B6FF',
    anniversarySoft: '#372348',
    cumulative: '#FFD685',
    cumulativeSoft: '#3E2D14',
    holidayOff: '#6EE7A0',
    holidayWork: '#FFA26B',
    radius: '18px',
  },
  soft_journal_light: {
    bg: '#FAF6F0',
    paper: '#FFFDF9',
    subtle: '#F3ECE2',
    line: '#E7DCCB',
    text: '#2F261F',
    sub: '#635346',
    muted: '#7A6A5C',
    accent: '#A84D33',
    onAccent: '#FFFBF7',
    soft: '#FAECE6',
    overdue: '#B83232',
    overdueSoft: '#FCEEEE',
    todo: '#2F5C7C',
    todoSoft: '#EBF2F7',
    birthday: '#A63C5B',
    birthdaySoft: '#FBECEF',
    anniversary: '#6D4A96',
    anniversarySoft: '#F2ECF8',
    cumulative: '#965A12',
    cumulativeSoft: '#FDF3E3',
    holidayOff: '#336E41',
    holidayWork: '#A64B24',
    radius: '16px',
  },
  soft_journal_dark: {
    bg: '#1B1714',
    paper: '#25201B',
    subtle: '#312A24',
    line: '#3F362E',
    text: '#F3EAE0',
    sub: '#C0B0A1',
    muted: '#A69586',
    accent: '#E89276',
    onAccent: '#2B150E',
    soft: '#3D2820',
    overdue: '#F08585',
    overdueSoft: '#382020',
    todo: '#7EB0D1',
    todoSoft: '#202E38',
    birthday: '#F096AF',
    birthdaySoft: '#362128',
    anniversary: '#BFA6E6',
    anniversarySoft: '#2C2438',
    cumulative: '#EAB460',
    cumulativeSoft: '#362A1B',
    holidayOff: '#7CC48A',
    holidayWork: '#E5966A',
    radius: '16px',
  },
};

export function loadStoredSkin(): Skin {
  const raw = localStorage.getItem('kedado_web_skin');
  if (raw === 'minimal' || raw === 'material_you' || raw === 'soft_journal') return raw;
  return 'minimal';
}

export function loadStoredMode(): ThemeMode {
  const raw = localStorage.getItem('kedado_web_mode');
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  return 'system';
}

export function applyTheme(skin: Skin, mode: ThemeMode): void {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = mode === 'dark' || (mode === 'system' && systemDark);
  const p = PALETTES[`${skin}_${dark ? 'dark' : 'light'}`];
  const root = document.documentElement;
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.style.setProperty('--bg', p.bg);
  root.style.setProperty('--paper', p.paper);
  root.style.setProperty('--subtle', p.subtle);
  root.style.setProperty('--line', p.line);
  root.style.setProperty('--text', p.text);
  root.style.setProperty('--sub', p.sub);
  root.style.setProperty('--muted', p.muted);
  root.style.setProperty('--accent', p.accent);
  root.style.setProperty('--on-accent', p.onAccent);
  root.style.setProperty('--soft', p.soft);
  root.style.setProperty('--overdue', p.overdue);
  root.style.setProperty('--overdue-soft', p.overdueSoft);
  root.style.setProperty('--todo', p.todo);
  root.style.setProperty('--todo-soft', p.todoSoft);
  root.style.setProperty('--birthday', p.birthday);
  root.style.setProperty('--birthday-soft', p.birthdaySoft);
  root.style.setProperty('--anniversary', p.anniversary);
  root.style.setProperty('--anniversary-soft', p.anniversarySoft);
  root.style.setProperty('--cumulative', p.cumulative);
  root.style.setProperty('--cumulative-soft', p.cumulativeSoft);
  root.style.setProperty('--holiday-off', p.holidayOff);
  root.style.setProperty('--holiday-work', p.holidayWork);
  root.style.setProperty('--radius', p.radius);

  // 动态同步 iOS/iPadOS 状态栏 theme-color
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = p.bg;
}
