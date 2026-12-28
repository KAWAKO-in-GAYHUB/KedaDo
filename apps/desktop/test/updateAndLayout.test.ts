import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AutoUpdateChecker,
  deriveUpdateSectionView,
  formatUpdateProgress,
  getUpdateProgressPercent,
  hasAvailableUpdate,
  shouldShowUpdatePanel,
  type UpdateCheckResult,
} from "../src/updateCheck";
import {
  assertEmbeddedFrontendAssets,
  buildLatestManifest,
  escapePowerShellSingleQuoted,
  packageWindowsArtifacts,
} from "../scripts/package-windows.mjs";
import {
  assertEmbeddedFrontendAssets as assertMacosEmbeddedAssets,
  buildMacosManifest,
  packageMacosArtifacts,
} from "../scripts/package-macos.mjs";

const noUpdateResult: UpdateCheckResult = {
  currentVersion: "0.1.0",
  latestVersion: "0.1.0",
  hasUpdate: false,
  releaseUrl: "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases",
  notes: "",
  status: "ok",
};

const hasUpdateResult: UpdateCheckResult = {
  currentVersion: "0.1.0",
  latestVersion: "0.2.0",
  hasUpdate: true,
  releaseUrl: "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0",
  notes: "- 新增设置子页\n- 优化自动更新",
  status: "ok",
};

describe("AutoUpdateChecker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("checks immediately on start and repeats every 12 hours", async () => {
    vi.useFakeTimers();
    expect(AUTO_UPDATE_CHECK_INTERVAL_MS).toBe(12 * 60 * 60 * 1000);

    const fetcher = vi
      .fn<() => Promise<UpdateCheckResult>>()
      .mockResolvedValueOnce(noUpdateResult)
      .mockResolvedValueOnce(hasUpdateResult);
    const states: Array<{
      checking: boolean;
      info: UpdateCheckResult | null;
      manualChecked: boolean;
    }> = [];
    const onError = vi.fn();

    const checker = new AutoUpdateChecker({
      fetcher,
      onState: (s) => states.push(s),
      onError,
    });

    checker.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({
      checking: false,
      info: noUpdateResult,
      manualChecked: false,
    });
    expect(shouldShowUpdatePanel(states.at(-1)!.info, false)).toBe(false);
    expect(hasAvailableUpdate(states.at(-1)!.info)).toBe(false);

    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toEqual({
      checking: false,
      info: hasUpdateResult,
      manualChecked: false,
    });
    expect(hasAvailableUpdate(states.at(-1)!.info)).toBe(true);
    expect(shouldShowUpdatePanel(states.at(-1)!.info, false)).toBe(true);
    expect(onError).not.toHaveBeenCalled();

    checker.stop();
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS * 2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps known update badge stable during manual re-check and error, and swallows silent errors", async () => {
    const fetcher = vi
      .fn<() => Promise<UpdateCheckResult>>()
      .mockResolvedValueOnce(hasUpdateResult)
      .mockRejectedValueOnce(new Error("network down"))
      .mockRejectedValueOnce(new Error("timeout"));
    const onState = vi.fn();
    const onError = vi.fn();

    const checker = new AutoUpdateChecker({ fetcher, onState, onError });
    await checker.check(true);
    expect(onState).toHaveBeenLastCalledWith({
      checking: false,
      info: hasUpdateResult,
      manualChecked: false,
    });

    await checker.check(true);
    expect(onError).not.toHaveBeenCalled();
    expect(onState).toHaveBeenCalledTimes(1);

    await checker.check(false);
    expect(onState).toHaveBeenNthCalledWith(2, {
      checking: true,
      info: hasUpdateResult,
      manualChecked: false,
    });
    expect(onError).toHaveBeenCalledWith("检查更新失败：Error: timeout");
    expect(onState).toHaveBeenLastCalledWith({
      checking: false,
      info: hasUpdateResult,
      manualChecked: false,
    });
    expect(hasAvailableUpdate(onState.mock.calls.at(-1)![0].info)).toBe(true);
  });

  it("does not show stale up-to-date panel when manual check fails after a silent up-to-date check", async () => {
    const fetcher = vi
      .fn<() => Promise<UpdateCheckResult>>()
      .mockResolvedValueOnce(noUpdateResult)
      .mockRejectedValueOnce(new Error("offline"));
    const states: Array<{
      checking: boolean;
      info: UpdateCheckResult | null;
      manualChecked: boolean;
    }> = [];
    const onError = vi.fn();

    const checker = new AutoUpdateChecker({
      fetcher,
      onState: (s) => states.push(s),
      onError,
    });

    await checker.check(true);
    expect(shouldShowUpdatePanel(states.at(-1)!.info, states.at(-1)!.manualChecked)).toBe(false);

    await checker.check(false);
    expect(onError).toHaveBeenCalledWith("检查更新失败：Error: offline");
    const last = states.at(-1)!;
    expect(last).toEqual({
      checking: false,
      info: null,
      manualChecked: false,
    });
    expect(shouldShowUpdatePanel(last.info, last.manualChecked)).toBe(false);
  });

  it("upgrades an in-flight silent check on manual click for both resolve and reject", async () => {
    let resolveFetch!: (res: UpdateCheckResult) => void;
    const fetcher1 = vi.fn(
      () =>
        new Promise<UpdateCheckResult>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const states1: Array<{
      checking: boolean;
      info: UpdateCheckResult | null;
      manualChecked: boolean;
    }> = [];
    const onError1 = vi.fn();

    const checker1 = new AutoUpdateChecker({
      fetcher: fetcher1,
      onState: (s) => states1.push(s),
      onError: onError1,
    });

    const p1 = checker1.check(true);
    const p2 = checker1.check(false);
    expect(fetcher1).toHaveBeenCalledTimes(1);
    expect(states1[0]).toEqual({
      checking: true,
      info: null,
      manualChecked: false,
    });

    resolveFetch(noUpdateResult);
    await Promise.all([p1, p2]);
    expect(states1.at(-1)).toEqual({
      checking: false,
      info: noUpdateResult,
      manualChecked: true,
    });
    expect(shouldShowUpdatePanel(noUpdateResult, true)).toBe(true);
    expect(onError1).not.toHaveBeenCalled();

    let rejectFetch!: (err: Error) => void;
    const fetcher2 = vi.fn(
      () =>
        new Promise<UpdateCheckResult>((_, reject) => {
          rejectFetch = reject;
        }),
    );
    const states2: Array<{
      checking: boolean;
      info: UpdateCheckResult | null;
      manualChecked: boolean;
    }> = [];
    const onError2 = vi.fn();
    const checker2 = new AutoUpdateChecker({
      fetcher: fetcher2,
      onState: (s) => states2.push(s),
      onError: onError2,
    });

    const p3 = checker2.check(true);
    const p4 = checker2.check(false);
    rejectFetch(new Error("rate limited"));
    await Promise.all([p3, p4]);
    expect(onError2).toHaveBeenCalledWith("检查更新失败：Error: rate limited");
    expect(shouldShowUpdatePanel(states2.at(-1)!.info, states2.at(-1)!.manualChecked)).toBe(false);
  });

  it("ignores in-flight resolve and reject after stop()", async () => {
    let resolveFetch!: (res: UpdateCheckResult) => void;
    const onState1 = vi.fn();
    const onError1 = vi.fn();
    const c1 = new AutoUpdateChecker({
      fetcher: () =>
        new Promise<UpdateCheckResult>((resolve) => {
          resolveFetch = resolve;
        }),
      onState: onState1,
      onError: onError1,
    });
    const p1 = c1.check(true);
    c1.stop();
    resolveFetch(hasUpdateResult);
    await p1;
    expect(onState1).not.toHaveBeenCalled();
    expect(onError1).not.toHaveBeenCalled();

    let rejectFetch!: (err: Error) => void;
    const onState2 = vi.fn();
    const onError2 = vi.fn();
    const c2 = new AutoUpdateChecker({
      fetcher: () =>
        new Promise<UpdateCheckResult>((_, reject) => {
          rejectFetch = reject;
        }),
      onState: onState2,
      onError: onError2,
    });
    const p2 = c2.check(false);
    onState2.mockClear();
    c2.stop();
    rejectFetch(new Error("aborted"));
    await p2;
    expect(onState2).not.toHaveBeenCalled();
    expect(onError2).not.toHaveBeenCalled();
  });
});

describe("Desktop sidebar and settings layout structure", () => {
  const mainSrc = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  const cssSrc = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const themeSrc = readFileSync(
    new URL("../src/theme/ThemeControls.tsx", import.meta.url),
    "utf8",
  );

  it("places 使用教程 above the footer divider and removes sidebar theme controls", () => {
    const footerBlock = mainSrc.split("<footer>")[1].split("</footer>")[0];
    expect(footerBlock).not.toContain("themeControls");
    expect(footerBlock).not.toContain("ThemeControls");
    expect(themeSrc).not.toContain("shortcuts");

    const tutorialIdx = footerBlock.indexOf('className="tutorial-trigger"');
    const dividerIdx = footerBlock.indexOf('className="footer-divider"');
    const pillIdx = footerBlock.indexOf('className="pill"');
    const syncBtnIdx = footerBlock.indexOf("手动同步");
    const versionIdx = footerBlock.indexOf('className="version-row"');

    expect(tutorialIdx).toBeGreaterThan(-1);
    expect(dividerIdx).toBeGreaterThan(tutorialIdx);
    expect(pillIdx).toBeGreaterThan(dividerIdx);
    expect(syncBtnIdx).toBeGreaterThan(pillIdx);
    expect(versionIdx).toBeGreaterThan(syncBtnIdx);
    expect(footerBlock).toContain('navigate(5, "general")');
    expect(cssSrc).toContain("button.version-update-btn:hover:not(:disabled)");
  });

  it("splits settings into 常规 and 外观 subpages with valid ARIA and requested ordering", () => {
    const settingsBlock = mainSrc
      .split("{page === 5 ? (")[1]
      .split("{page === 4 && calendar}")[0];
    const tablistBlock = settingsBlock
      .split('role="tablist"')[1]
      .split("</div>")[0];
    expect(tablistBlock).toMatch(/role="tab"[\s\S]*?>\s*常规\s*<\/button>/);
    expect(tablistBlock).toMatch(/role="tab"[\s\S]*?>\s*外观\s*<\/button>/);
    expect(tablistBlock).not.toContain("aria-pressed");
    expect(cssSrc).toContain('.segments button[aria-selected="true"]');

    const parts = settingsBlock
      .split('{settingsTab === "general" ? (')[1]
      .split(") : (");
    const generalBlock = parts[0];
    const appearanceBlock = parts[1];

    const uIdx = generalBlock.indexOf("<UpdateSection");
    const dIdx = generalBlock.indexOf("<DesktopSettings");
    const cIdx = generalBlock.indexOf("<Config");
    const mIdx = generalBlock.indexOf("<McpCenter");
    expect(uIdx).toBeGreaterThan(-1);
    expect(dIdx).toBeGreaterThan(uIdx);
    expect(cIdx).toBeGreaterThan(dIdx);
    expect(mIdx).toBeGreaterThan(cIdx);

    const tIdx = appearanceBlock.indexOf("{themeControls}");
    const wIdx = appearanceBlock.indexOf("<WidgetSettings");
    expect(tIdx).toBeGreaterThan(-1);
    expect(wIdx).toBeGreaterThan(tIdx);
  });

  it("formats in-app updater download progress and handles edge cases", () => {
    expect(formatUpdateProgress(null)).toBe("准备更新…");
    expect(
      formatUpdateProgress({ stage: "checking", downloaded: 0, total: null }),
    ).toBe("正在验证更新签名…");
    expect(
      formatUpdateProgress({
        stage: "downloading",
        downloaded: 2 * 1024 * 1024,
        total: 4 * 1024 * 1024,
      }),
    ).toBe("正在下载更新：50%（2.0 / 4.0 MB）");
    expect(
      formatUpdateProgress({
        stage: "downloading",
        downloaded: 6 * 1024 * 1024,
        total: 4 * 1024 * 1024,
      }),
    ).toBe("正在下载更新：100%（6.0 / 4.0 MB）");
    expect(
      formatUpdateProgress({
        stage: "downloading",
        downloaded: 1024 * 1024,
        total: 0,
      }),
    ).toBe("正在下载更新：1.0 MB");
    expect(
      formatUpdateProgress({
        stage: "downloading",
        downloaded: -100,
        total: -1,
      }),
    ).toBe("正在下载更新：0.0 MB");
    expect(
      formatUpdateProgress({ stage: "installing", downloaded: 0, total: null }),
    ).toBe("下载完成，正在启动安装器…");

    expect(
      getUpdateProgressPercent({ stage: "downloading", downloaded: 10, total: 0 }),
    ).toBeNull();
    expect(
      getUpdateProgressPercent({ stage: "downloading", downloaded: 150, total: 100 }),
    ).toBe(100);
    expect(
      getUpdateProgressPercent({ stage: "checking", downloaded: 50, total: 100 }),
    ).toBeNull();
  });

  it("derives UpdateSection state for installed, portable, missing-manifest, and installing flows", () => {
    const installedView = deriveUpdateSectionView(
      { ...hasUpdateResult, isInstalled: true, canInAppUpdate: true },
      false,
      false,
      null,
    );
    expect(installedView.canInApp).toBe(true);
    expect(installedView.showPortableNotice).toBe(false);
    expect(installedView.githubButtonPrimary).toBe(false);

    const portableView = deriveUpdateSectionView(
      { ...hasUpdateResult, isInstalled: false, canInAppUpdate: false },
      false,
      false,
      null,
    );
    expect(portableView.canInApp).toBe(false);
    expect(portableView.showPortableNotice).toBe(true);
    expect(portableView.githubButtonPrimary).toBe(true);

    const noManifestView = deriveUpdateSectionView(
      { ...hasUpdateResult, isInstalled: true, canInAppUpdate: false },
      false,
      false,
      null,
    );
    expect(noManifestView.canInApp).toBe(false);
    expect(noManifestView.showPortableNotice).toBe(false);
    expect(noManifestView.githubButtonPrimary).toBe(true);

    const installingView = deriveUpdateSectionView(
      { ...hasUpdateResult, isInstalled: true, canInAppUpdate: true },
      false,
      true,
      { stage: "downloading", downloaded: 50, total: 100 },
    );
    expect(installingView.progressPercent).toBe(50);
    expect(installingView.progressText).toContain("50%");

    // 确认安装状态提升至 App 顶层（切换子页不丢状态）且保留 GitHub 手动下载退路
    expect(mainSrc).toContain("installingUpdateRef");
    expect(mainSrc).toContain('listen<UpdateProgressEvent>("kedado://update-progress"');
    const updateSectionSrc = mainSrc.split("function UpdateSection")[1].split("function App")[0];
    expect(updateSectionSrc).not.toContain("useState");
    expect(updateSectionSrc).not.toContain("disabled={installing}\n                  onClick={() => openUrl");
  });

  it("validates tauri.conf.json updater/NSIS config and package-windows.mjs artifacts & stale manifest cleanup", () => {
    const tauriConf = JSON.parse(
      readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
    );
    const desktopPkg = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    const cargoToml = readFileSync(
      new URL("../src-tauri/Cargo.toml", import.meta.url),
      "utf8",
    );
    expect(tauriConf.version).toBe(desktopPkg.version);
    expect(cargoToml).toContain(`version="${tauriConf.version}"`);
    expect(tauriConf.bundle.active).toBe(true);
    expect(tauriConf.bundle.createUpdaterArtifacts).toBe(true);
    expect(tauriConf.bundle.targets).toContain("nsis");
    expect(tauriConf.bundle.windows.nsis.installMode).toBe("currentUser");
    expect(tauriConf.plugins.updater.pubkey.length).toBeGreaterThan(20);
    expect(tauriConf.plugins.updater.requireSignedVersion).toBe(true);
    expect(tauriConf.plugins.updater.endpoints).toContain(
      "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/latest/download/latest.json",
    );

    expect(escapePowerShellSingleQuoted("C:\\a'b\\c")).toBe("C:\\a''b\\c");
    expect(() =>
      buildLatestManifest({ version: "0.1.1", signature: "   ", setupName: "a.exe" }),
    ).toThrow();

    const dir = mkdtempSync(join(tmpdir(), "kedado-pkg-test-"));
    try {
      const nsisSrc = join(dir, "KedaDo_0.1.1_x64-setup.exe");
      const sigSrc = `${nsisSrc}.sig`;
      const binSrc = join(dir, "kedado.exe");
      const outDir = join(dir, "out");
      writeFileSync(nsisSrc, "fake-nsis");
      writeFileSync(sigSrc, "fake-signature\n");
      writeFileSync(binSrc, "bare-cargo-without-dist");

      // 裸 cargo build 缺少内嵌前端资源时必须拦截
      expect(() =>
        assertEmbeddedFrontendAssets(Buffer.from("bare-cargo-without-dist")),
      ).toThrow(/未内嵌前端静态资源/);
      expect(() =>
        packageWindowsArtifacts({
          version: "0.1.1",
          nsisSource: nsisSrc,
          sigSource: sigSrc,
          binarySource: binSrc,
          outDir,
        }),
      ).toThrow(/未内嵌前端静态资源/);

      writeFileSync(
        binSrc,
        "fake-exe index.html quick-add.html widget.html icon.png assets/main-123.js",
      );

      // 缺少安装包时报错
      expect(() =>
        packageWindowsArtifacts({
          version: "0.1.1",
          nsisSource: join(dir, "missing.exe"),
          sigSource: sigSrc,
          binarySource: binSrc,
          outDir,
        }),
      ).toThrow(/找不到 NSIS 安装包/);

      // 正常带签名打包 -> 生成 setup + portable zip + latest.json
      const withSig = packageWindowsArtifacts({
        version: "0.1.1",
        nsisSource: nsisSrc,
        sigSource: sigSrc,
        binarySource: binSrc,
        outDir,
      });
      expect(withSig.map((r) => r.file)).toHaveLength(3);
      // 验证便携版 zip 包含 KedaDo.exe 和说明文件，且绝不包含 uninstall.exe
      const portableZipBytes = readFileSync(
        join(outDir, "KedaDo-Desktop-v0.1.1-windows-x64-portable.zip"),
      );
      expect(portableZipBytes.includes(Buffer.from("KedaDo.exe"))).toBe(true);
      expect(portableZipBytes.includes(Buffer.from("uninstall.exe"))).toBe(false);
      const latestPath = join(outDir, "latest.json");
      const manifest = JSON.parse(readFileSync(latestPath, "utf8"));
      expect(manifest.version).toBe("0.1.1");
      expect(Date.parse(manifest.pub_date)).not.toBeNaN();
      expect(manifest.platforms["windows-x86_64"]).toEqual({
        signature: "fake-signature",
        url: "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.1.1/KedaDo-Desktop-v0.1.1-windows-x64-setup.exe",
      });

      // 缺失签名再次打包 -> 必须清理残留旧 latest.json
      rmSync(sigSrc);
      const withoutSig = packageWindowsArtifacts({
        version: "0.1.1",
        nsisSource: nsisSrc,
        sigSource: sigSrc,
        binarySource: binSrc,
        outDir,
      });
      expect(withoutSig).toHaveLength(2);
      expect(existsSync(latestPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it("validates macOS tauri config, package-macos.mjs artifacts, and multi-platform latest.json merge", () => {
    const tauriConf = JSON.parse(
      readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
    );
    const macosConf = JSON.parse(
      readFileSync(new URL("../src-tauri/tauri.macos.conf.json", import.meta.url), "utf8"),
    );
    expect(tauriConf.app.macOSPrivateApi).toBe(true);
    expect(tauriConf.bundle.icon).toContain("icons/icon.icns");
    expect(macosConf.bundle.targets).toEqual(["app", "dmg"]);
    expect(macosConf.bundle.macOS.signingIdentity).toBe("-");

    expect(() =>
      buildMacosManifest({
        version: "0.1.2",
        signature: "  ",
        updaterArchiveName: "a.app.tar.gz",
      }),
    ).toThrow();

    const dir = mkdtempSync(join(tmpdir(), "kedado-macos-pkg-test-"));
    try {
      const dmgSrc = join(dir, "KedaDo_0.1.2_aarch64.dmg");
      const tarSrc = join(dir, "KedaDo.app.tar.gz");
      const sigSrc = `${tarSrc}.sig`;
      const binSrc = join(dir, "kedado");
      const existingLatest = join(dir, "existing-latest.json");
      const outDir = join(dir, "out");

      writeFileSync(dmgSrc, "fake-dmg");
      writeFileSync(tarSrc, "fake-updater-tar-gz");
      writeFileSync(sigSrc, "macos-sig\n");
      writeFileSync(binSrc, "bare-binary");
      writeFileSync(
        existingLatest,
        JSON.stringify({
          version: "0.1.2",
          notes: "KedaDo v0.1.2 发布说明",
          pub_date: "2026-12-28T00:00:00.000Z",
          platforms: {
            "windows-x86_64": {
              signature: "win-sig",
              url: "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.1.2/KedaDo-Desktop-v0.1.2-windows-x64-setup.exe",
            },
          },
        }),
      );

      expect(() =>
        assertMacosEmbeddedAssets(Buffer.from("bare-binary")),
      ).toThrow(/未内嵌前端静态资源/);

      writeFileSync(
        binSrc,
        "fake-macho index.html quick-add.html widget.html icon.png assets/main-abc.js",
      );

      const withSig = packageMacosArtifacts({
        version: "0.1.2",
        dmgSource: dmgSrc,
        updaterArchiveSource: tarSrc,
        sigSource: sigSrc,
        binarySource: binSrc,
        existingLatestJsonPath: existingLatest,
        outDir,
      });
      expect(withSig).toHaveLength(5);
      const merged = JSON.parse(readFileSync(join(outDir, "latest.json"), "utf8"));
      expect(merged.version).toBe("0.1.2");
      expect(merged.notes).toBe("KedaDo v0.1.2 发布说明");
      expect(merged.platforms["windows-x86_64"].signature).toBe("win-sig");
      expect(merged.platforms["darwin-aarch64"]).toEqual({
        signature: "macos-sig",
        url: "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/download/v0.1.2/KedaDo-Desktop-v0.1.2-macos-arm64.app.tar.gz",
      });
      expect(existsSync(join(outDir, "SHA256SUMS-macos-arm64.txt"))).toBe(true);

      // 跨版本 existingManifest 不得污染当前版本 platforms
      const crossVer = buildMacosManifest({
        version: "0.1.3",
        signature: "macos-sig-next",
        updaterArchiveName: "KedaDo-Desktop-v0.1.3-macos-arm64.app.tar.gz",
        existingManifest: merged,
      });
      expect(crossVer.platforms["windows-x86_64"]).toBeUndefined();
      expect(crossVer.platforms["darwin-aarch64"].signature).toBe("macos-sig-next");

      // Windows 侧合并同版本已有 macOS 清单也不得丢弃 darwin-aarch64
      const winMerged = buildLatestManifest({
        version: "0.1.2",
        signature: "win-sig-2",
        setupName: "KedaDo-Desktop-v0.1.2-windows-x64-setup.exe",
        existingManifest: merged,
      });
      expect(winMerged.platforms["darwin-aarch64"].signature).toBe("macos-sig");
      expect(winMerged.platforms["windows-x86_64"].signature).toBe("win-sig-2");

      // 缺少签名时清理旧 latest.json / latest.macos.json / .app.tar.gz / .sig，只输出 DMG
      rmSync(sigSrc);
      const withoutSig = packageMacosArtifacts({
        version: "0.1.2",
        dmgSource: dmgSrc,
        updaterArchiveSource: tarSrc,
        sigSource: sigSrc,
        binarySource: binSrc,
        outDir,
      });
      expect(withoutSig).toHaveLength(1);
      expect(existsSync(join(outDir, "latest.json"))).toBe(false);
      expect(existsSync(join(outDir, "latest.macos.json"))).toBe(false);
      expect(
        existsSync(join(outDir, "KedaDo-Desktop-v0.1.2-macos-arm64.app.tar.gz")),
      ).toBe(false);
      expect(
        existsSync(
          join(outDir, "KedaDo-Desktop-v0.1.2-macos-arm64.app.tar.gz.sig"),
        ),
      ).toBe(false);
      expect(
        readFileSync(join(outDir, "SHA256SUMS-macos-arm64.txt"), "utf8"),
      ).not.toContain(".app.tar.gz");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
