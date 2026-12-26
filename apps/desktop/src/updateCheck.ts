export const AUTO_UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  status: string;
  isInstalled?: boolean;
  canInAppUpdate?: boolean;
}

export interface UpdateProgressEvent {
  stage: "checking" | "downloading" | "installing";
  downloaded: number;
  total: number | null;
}

export function formatUpdateProgress(p: UpdateProgressEvent | null): string {
  if (!p) return "准备更新…";
  if (p.stage === "checking") return "正在验证更新签名…";
  if (p.stage === "installing") return "下载完成，正在启动安装器…";
  const safeDownloaded =
    Number.isFinite(p.downloaded) && p.downloaded > 0 ? p.downloaded : 0;
  const mb = (safeDownloaded / (1024 * 1024)).toFixed(1);
  if (p.total !== null && Number.isFinite(p.total) && p.total > 0) {
    const pct = Math.min(100, Math.round((safeDownloaded / p.total) * 100));
    const totalMb = (p.total / (1024 * 1024)).toFixed(1);
    return `正在下载更新：${pct}%（${mb} / ${totalMb} MB）`;
  }
  return `正在下载更新：${mb} MB`;
}

export function getUpdateProgressPercent(
  p: UpdateProgressEvent | null,
): number | null {
  if (!p || p.stage !== "downloading") return null;
  if (p.total === null || !Number.isFinite(p.total) || p.total <= 0) {
    return null;
  }
  const safeDownloaded =
    Number.isFinite(p.downloaded) && p.downloaded > 0 ? p.downloaded : 0;
  return Math.min(100, Math.round((safeDownloaded / p.total) * 100));
}

export function deriveUpdateSectionView(
  info: UpdateCheckResult | null | undefined,
  manualChecked: boolean,
  installing: boolean,
  progress: UpdateProgressEvent | null,
) {
  const showPanel = shouldShowUpdatePanel(info, manualChecked);
  const updateAvailable = hasAvailableUpdate(info);
  const canInApp = Boolean(updateAvailable && info.canInAppUpdate);
  const showPortableNotice = Boolean(
    updateAvailable && info.isInstalled === false,
  );
  return {
    showPanel,
    updateAvailable,
    canInApp,
    showPortableNotice,
    githubButtonPrimary: updateAvailable && !canInApp,
    progressPercent: installing ? getUpdateProgressPercent(progress) : null,
    progressText: installing ? formatUpdateProgress(progress) : "",
  };
}

export function hasAvailableUpdate(
  info: UpdateCheckResult | null | undefined,
): info is UpdateCheckResult & { latestVersion: string } {
  return Boolean(info && info.hasUpdate && info.latestVersion);
}

export function shouldShowUpdatePanel(
  info: UpdateCheckResult | null | undefined,
  manualChecked: boolean,
): info is UpdateCheckResult {
  return Boolean(info && (manualChecked || hasAvailableUpdate(info)));
}

export interface AutoUpdateCheckerOptions {
  fetcher: () => Promise<UpdateCheckResult>;
  onState: (state: {
    checking: boolean;
    info: UpdateCheckResult | null;
    manualChecked: boolean;
  }) => void;
  onError: (message: string) => void;
  intervalMs?: number;
}

export class AutoUpdateChecker {
  private inFlightPromise: Promise<void> | null = null;
  private activeManual = false;
  private disposed = false;
  private info: UpdateCheckResult | null = null;
  private manualChecked = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: AutoUpdateCheckerOptions) {}

  start() {
    if (this.disposed || this.timer !== null) return;
    void this.check(true);
    this.timer = setInterval(
      () => {
        void this.check(true);
      },
      this.options.intervalMs ?? AUTO_UPDATE_CHECK_INTERVAL_MS,
    );
  }

  stop() {
    this.disposed = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private preservedUpdateInfo(): UpdateCheckResult | null {
    return hasAvailableUpdate(this.info) ? this.info : null;
  }

  check(silent: boolean): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.inFlightPromise) {
      if (!silent) {
        this.activeManual = true;
        this.manualChecked = false;
        this.options.onState({
          checking: true,
          info: this.preservedUpdateInfo(),
          manualChecked: false,
        });
      }
      return this.inFlightPromise;
    }

    this.activeManual = !silent;
    if (!silent) {
      this.manualChecked = false;
      this.options.onState({
        checking: true,
        info: this.preservedUpdateInfo(),
        manualChecked: false,
      });
    }

    this.inFlightPromise = (async () => {
      try {
        const res = await this.options.fetcher();
        if (this.disposed) return;
        this.info = res;
        if (this.activeManual) {
          this.manualChecked = true;
        }
        this.options.onState({
          checking: false,
          info: this.info,
          manualChecked: this.manualChecked,
        });
      } catch (e) {
        if (this.disposed) return;
        if (this.activeManual) {
          this.manualChecked = false;
          this.options.onError("检查更新失败：" + String(e));
          this.options.onState({
            checking: false,
            info: this.preservedUpdateInfo(),
            manualChecked: false,
          });
        }
      } finally {
        this.inFlightPromise = null;
        this.activeManual = false;
      }
    })();

    return this.inFlightPromise;
  }
}
