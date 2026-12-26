export const AUTO_UPDATE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  notes: string;
  status: string;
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
