import { expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { inflateSync, crc32 } from "node:zlib";
import { brightness, colorKeys, skins, tokens } from "../src/theme/tokens";
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const mobile = read("../../mobile/lib/core/theme/app_theme_tokens.dart");
const names = [
  "canvasBg",
  "surfaceBg",
  "surfaceSubtleBg",
  "borderSubtle",
  "textPrimary",
  "textSecondary",
  "textMuted",
  "accent",
  "onAccent",
  "accentSoft",
  "overdueRed",
  "overdueSoft",
  "todoBlue",
  "todoSoft",
  "birthdayPink",
  "birthdaySoft",
  "anniversaryPurple",
  "anniversarySoft",
  "cumulativeAmber",
  "cumulativeSoft",
  "holidayOffGreen",
  "holidayWorkGray",
];
it("matches every mobile color, style, brightness and radius", () => {
  for (const [name, skin, dark] of [
    ["minimalLight", "minimal", false],
    ["minimalDark", "minimal", true],
    ["softJournalLight", "soft_journal", false],
    ["softJournalDark", "soft_journal", true],
  ] as const) {
    const source = mobile
      .split("Tokens " + name + " = AppThemeTokens(")[1]
      .split(");")[0];
    const colors = tokens(skin, dark, null);
    expect(source).toContain("Brightness." + (dark ? "dark" : "light"));
    expect(source).toContain(
      "AppThemeStyle." + (skin === "minimal" ? "minimal" : "softJournal"),
    );
    expect(source).toContain("cardRadius: " + parseInt(colors.radius) + ",");
    expect(colorKeys).toEqual([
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
    ]);
    expect(
      [...source.matchAll(/(\w+): Color\(0xFF([A-F0-9]{6})\)/g)].map(
        (x) => x[1],
      ),
    ).toEqual(names);
    names.forEach((key, i) =>
      expect(source).toContain(
        key + ": Color(0xFF" + colors[colorKeys[i]].slice(1) + ")",
      ),
    );
  }
});
it("applies full palettes in both brightnesses and honors the explicit system mode", () => {
  for (const skin of skins)
    for (const dark of [true, false]) {
      const palette = tokens(skin, dark, null);
      for (const key of colorKeys)
        expect(palette[key]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.a).not.toBe(palette["on-a"]);
      expect(palette.radius).toBe(
        { minimal: "12px", soft_journal: "16px", material_you: "18px" }[skin],
      );
      expect(brightness("system", dark)).toBe(dark);
      expect(brightness("", dark)).toBe(false);
      expect(brightness("dark", dark)).toBe(true);
      expect(brightness("light", dark)).toBe(false);
    }
  expect(tokens("material_you", false, null)).toMatchObject({
    a: "#585992",
    bg: "#f6f2fa",
    birthday: "#9C1652",
    cumulative: "#8C4500",
  });
  expect(tokens("material_you", true, null)).toMatchObject({
    birthday: "#FFB2CC",
    cumulative: "#FFD685",
    "holiday-off": "#6EE7A0",
  });
});
it("keeps all TSX and HTML free of inline styling", () => {
  for (const file of readdirSync(new URL("../src", import.meta.url), {
    recursive: true,
    encoding: "utf8",
  }).filter((f) => f.endsWith(".tsx"))) {
    expect(read("../src/" + file.replaceAll("\\", "/"))).not.toMatch(
      /\bstyle\s*=/,
    );
  }
  for (const page of ["index", "widget", "quick-add"]) {
    const html = read("../" + page + ".html");
    expect(html).toContain('href="/icon.png"');
    expect(html).not.toMatch(/\bstyle\s*=/);
  }
  expect(
    JSON.parse(read("../src-tauri/tauri.conf.json")).app.security.csp,
  ).toContain("style-src 'self';");
});
it("uses unified new brand icon PNG across desktop UI, Tauri icon, and mobile app", () => {
  expect(existsSync(new URL("../public/icon.svg", import.meta.url))).toBe(
    false,
  );
  const brandTsx = read("../src/BrandIcon.tsx");
  expect(brandTsx).toContain('src="/icon.png"');
  expect(brandTsx).toContain('className="brand-icon"');
  const publicPng = readFileSync(
    new URL("../public/icon.png", import.meta.url),
  );
  const tauriPng = readFileSync(
    new URL("../src-tauri/icons/icon.png", import.meta.url),
  );
  const mobilePng = readFileSync(
    new URL("../../mobile/assets/images/app_icon.png", import.meta.url),
  );
  expect(publicPng.equals(tauriPng)).toBe(true);
  expect(publicPng.equals(mobilePng)).toBe(true);
  const tauriIco = readFileSync(
    new URL("../src-tauri/icons/icon.ico", import.meta.url),
  );
  const mobileWinIco = readFileSync(
    new URL(
      "../../mobile/windows/runner/resources/app_icon.ico",
      import.meta.url,
    ),
  );
  expect(tauriIco.equals(mobileWinIco)).toBe(true);
});
it("contains seven decodable RGBA PNG frames with valid offsets and checksums", () => {
  const ico = readFileSync(
    new URL("../src-tauri/icons/icon.ico", import.meta.url),
  );
  expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 7, 0]);
  let start = 6 + 16 * 7;
  for (const [i, n] of [256, 128, 64, 48, 32, 24, 16].entries()) {
    const off = 6 + 16 * i;
    expect([...ico.subarray(off, off + 8)]).toEqual([
      n % 256,
      n % 256,
      0,
      0,
      1,
      0,
      32,
      0,
    ]);
    expect(ico.readUInt32LE(off + 12)).toBe(start);
    const png = ico.subarray(start, start + ico.readUInt32LE(off + 8));
    start += png.length;
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([
      png.readUInt32BE(16),
      png.readUInt32BE(20),
      png[24],
      png[25],
    ]).toEqual([n, n, 8, 6]);
    const chunks: Buffer[] = [];
    for (let pos = 8; pos < png.length;) {
      const end = pos + 8 + png.readUInt32BE(pos);
      expect(crc32(png.subarray(pos + 4, end))).toBe(png.readUInt32BE(end));
      if (png.toString("ascii", pos + 4, pos + 8) === "IDAT")
        chunks.push(png.subarray(pos + 8, end));
      pos = end + 4;
    }
    expect(inflateSync(Buffer.concat(chunks)).length).toBe(n * (4 * n + 1));
    if (n === 256)
      expect(
        png.equals(
          readFileSync(new URL("../src-tauri/icons/icon.png", import.meta.url)),
        ),
      ).toBe(true);
  }
  expect(start).toBe(ico.length);
});

it("contains a valid macOS .icns container with decodable PNG frames", () => {
  const icns = readFileSync(
    new URL("../src-tauri/icons/icon.icns", import.meta.url),
  );
  expect(icns.toString("ascii", 0, 4)).toBe("icns");
  expect(icns.readUInt32BE(4)).toBe(icns.length);
  const expected: Record<string, number> = {
    icp4: 16,
    icp5: 32,
    ic11: 32,
    icp6: 64,
    ic12: 64,
    ic07: 128,
    ic08: 256,
    ic13: 256,
    ic09: 512,
    ic14: 512,
    ic10: 1024,
  };
  const seen: string[] = [];
  let pos = 8;
  while (pos < icns.length) {
    const tag = icns.toString("ascii", pos, pos + 4);
    const len = icns.readUInt32BE(pos + 4);
    expect(len).toBeGreaterThanOrEqual(8);
    expect(pos + len).toBeLessThanOrEqual(icns.length);
    const png = icns.subarray(pos + 8, pos + len);
    const n = expected[tag];
    seen.push(tag);
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([
      png.readUInt32BE(16),
      png.readUInt32BE(20),
      png[24],
      png[25],
    ]).toEqual([n, n, 8, 6]);
    const chunks: Buffer[] = [];
    for (let p = 8; p < png.length; ) {
      const end = p + 8 + png.readUInt32BE(p);
      expect(crc32(png.subarray(p + 4, end))).toBe(png.readUInt32BE(end));
      if (png.toString("ascii", p + 4, p + 8) === "IDAT")
        chunks.push(png.subarray(p + 8, end));
      p = end + 4;
    }
    expect(inflateSync(Buffer.concat(chunks)).length).toBe(n * (4 * n + 1));
    if (tag === "ic08") {
      expect(
        png.equals(
          readFileSync(new URL("../src-tauri/icons/icon.png", import.meta.url)),
        ),
      ).toBe(true);
    }
    pos += len;
  }
  expect(pos).toBe(icns.length);
  expect(seen).toEqual(Object.keys(expected));
});
