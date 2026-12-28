import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

function read(path: string) {
  return readFileSync(new URL("../" + path, import.meta.url), "utf8");
}

it("uses external CSS for all widget opacity steps under the strict CSP", () => {
  const widget = read("src/widget.tsx");
  const css = read("src/widget.css");
  const settings = read("src/widgetOptions.tsx");
  const csp = JSON.parse(read("src-tauri/tauri.conf.json")).app.security.csp;
  expect(csp.split(";").map((s: string) => s.trim())).toContain(
    "style-src 'self'",
  );
  expect(widget).not.toMatch(/\bstyle\s*=/);
  expect(widget).toContain("data-opacity={o.opacity}");
  expect(settings).toMatch(/type="range"\s+min="35"\s+max="100"\s+step="5"/);
  expect(css).not.toMatch(/\bopacity\s*:/);
  expect(css).toMatch(/html,\s*body,\s*#root\s*\{\s*background:\s*transparent/);
  expect(widget).toContain("useAppearance(true)");
  expect(widget).toContain("解锁位置");
  expect(widget).toContain("锁定位置");
  const config = JSON.parse(read("src-tauri/tauri.conf.json")).app.windows;
  expect(
    config.find((w: { label: string }) => w.label === "widget"),
  ).toMatchObject({ transparent: true, resizable: true });
  expect(read("src-tauri/src/widget.rs")).not.toMatch(
    /set_resizable\(!opts.locked/,
  );
  expect(read("src-tauri/src/appearance.rs")).toMatch(
    /allow_effect\s*=\s*cfg!\(target_os\s*=\s*"macos"\)\s*\|\|\s*window\.label\(\)\s*!=\s*"widget"/,
  );
  const steps = new Map(
    Array.from(
      css.matchAll(
        /article\[data-opacity="(\d+)"\]\s*\{\s*background-color:\s*color-mix\(in srgb,\s*var\(--paper\)\s*(\d+)%,\s*transparent\);/g,
      ),
      ([, step, opacity]) => [Number(step), Number(opacity)] as const,
    ),
  );
  for (let n = 35; n <= 100; n += 5) expect(steps.get(n)).toBe(n);
});

it("moves to the target monitor before applying physical dimensions", () => {
  const place = read("src-tauri/src/widget.rs")
    .split("fn place(")[1]
    .split("fn bounds(")[0];
  expect(place).toMatch(/w\.set_position\([\s\S]*w\.set_size\(/);
});
