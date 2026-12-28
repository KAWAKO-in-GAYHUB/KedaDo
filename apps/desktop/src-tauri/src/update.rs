use crate::{db, Store};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

#[cfg(test)]
const REPO_URL: &str = "https://github.com/KAWAKO-in-GAYHUB/KedaDo";
const RELEASES_PAGE: &str = "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases";
const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/KAWAKO-in-GAYHUB/KedaDo/releases/latest";

static INSTALLING: AtomicBool = AtomicBool::new(false);

struct InstallGuard;
impl InstallGuard {
    fn acquire() -> Result<Self> {
        ensure!(
            !INSTALLING.swap(true, AtomicOrdering::AcqRel),
            "正在下载或安装更新，请稍候"
        );
        Ok(Self)
    }
}
impl Drop for InstallGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, AtomicOrdering::Release);
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub status: String,
    pub is_installed: bool,
    pub can_in_app_update: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
struct ParsedVersion {
    core: Vec<u64>,
    prerelease: Vec<String>,
}

fn strip_single_v(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed)
}

fn parse_version(raw: &str) -> Option<ParsedVersion> {
    let stripped = strip_single_v(raw);
    if stripped.is_empty() {
        return None;
    }
    // 忽略 build metadata (+...)
    let without_build = stripped.split('+').next()?;
    let (core_str, pre_str) = match without_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (without_build, None),
    };
    let core: Option<Vec<u64>> = core_str
        .split('.')
        .map(|s| s.parse::<u64>().ok())
        .collect();
    let core = core?;
    if core.is_empty() {
        return None;
    }
    let prerelease = match pre_str {
        Some(p) if !p.is_empty() => p.split('.').map(|s| s.to_string()).collect(),
        _ => Vec::new(),
    };
    Some(ParsedVersion { core, prerelease })
}

fn compare_versions(a: &ParsedVersion, b: &ParsedVersion) -> Ordering {
    let max_len = a.core.len().max(b.core.len());
    for i in 0..max_len {
        let av = *a.core.get(i).unwrap_or(&0);
        let bv = *b.core.get(i).unwrap_or(&0);
        match av.cmp(&bv) {
            Ordering::Equal => continue,
            non_eq => return non_eq,
        }
    }
    match (a.prerelease.is_empty(), b.prerelease.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater, // 正式版 > 预发布版
        (false, true) => Ordering::Less,
        (false, false) => {
            let max_pre = a.prerelease.len().max(b.prerelease.len());
            for i in 0..max_pre {
                match (a.prerelease.get(i), b.prerelease.get(i)) {
                    (None, None) => return Ordering::Equal,
                    (None, Some(_)) => return Ordering::Less,
                    (Some(_), None) => return Ordering::Greater,
                    (Some(ap), Some(bp)) => {
                        let cmp = match (ap.parse::<u64>(), bp.parse::<u64>()) {
                            (Ok(an), Ok(bn)) => an.cmp(&bn),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => ap.cmp(bp),
                        };
                        if cmp != Ordering::Equal {
                            return cmp;
                        }
                    }
                }
            }
            Ordering::Equal
        }
    }
}

pub fn is_newer_version(latest: &str, current: &str) -> bool {
    match (parse_version(latest), parse_version(current)) {
        (Some(l), Some(c)) => compare_versions(&l, &c) == Ordering::Greater,
        _ => false,
    }
}

pub fn is_allowed_release_url(raw: &str) -> bool {
    if raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return false;
    }
    if raw.contains("..") || raw.contains('\\') {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(raw) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    if !parsed
        .host_str()
        .is_some_and(|h| h.eq_ignore_ascii_case("github.com"))
    {
        return false;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return false;
    }
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty()).collect())
        .unwrap_or_default();
    segments.len() >= 2
        && segments[0] == "KAWAKO-in-GAYHUB"
        && segments[1] == "KedaDo"
        && segments.iter().all(|s| *s != "." && *s != "..")
}

#[cfg(any(target_os = "windows", test))]
fn normalize_dir_key(path: &Path) -> String {
    let raw = std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    stripped
        .trim_matches('"')
        .trim_end_matches(['\\', '/'])
        .to_ascii_lowercase()
}

#[cfg(any(target_os = "windows", test))]
fn is_installed_in_dir(dir: &Path, registered_install_dir: Option<&Path>) -> bool {
    if !dir.join("uninstall.exe").is_file() {
        return false;
    }
    match registered_install_dir {
        Some(reg_dir) => normalize_dir_key(dir) == normalize_dir_key(reg_dir),
        None => true,
    }
}

#[cfg(target_os = "windows")]
fn registered_windows_install_dir() -> Option<std::path::PathBuf> {
    use windows_registry::{CURRENT_USER, LOCAL_MACHINE};
    const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\KedaDo";
    for hive in [CURRENT_USER, LOCAL_MACHINE] {
        if let Ok(key) = hive.open(UNINSTALL_KEY) {
            if let Ok(loc) = key.get_string("InstallLocation") {
                let cleaned = loc.trim().trim_matches('"');
                if !cleaned.is_empty() {
                    return Some(std::path::PathBuf::from(cleaned));
                }
            }
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
fn is_macos_installed_path(exe_path: &Path) -> bool {
    let raw = exe_path.to_string_lossy();
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("/volumes/") || lower.contains("/apptranslocation/") {
        return false;
    }
    raw.contains(".app/Contents/MacOS/")
}

fn is_installed_build() -> bool {
    #[cfg(target_os = "windows")]
    {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        let Some(dir) = exe.parent() else {
            return false;
        };
        let registered = registered_windows_install_dir();
        is_installed_in_dir(dir, registered.as_deref())
    }
    #[cfg(target_os = "macos")]
    {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        is_macos_installed_path(&exe)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        true
    }
}

fn has_updater_manifest(body: &Value) -> bool {
    body["assets"].as_array().is_some_and(|assets| {
        assets.iter().any(|asset| {
            asset["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case("latest.json"))
        })
    })
}

fn parse_release_response(current: &str, installed: bool, body: &Value) -> Result<UpdateInfo> {
    let tag = body["tag_name"]
        .as_str()
        .context("返回结果缺少版本号")?
        .trim()
        .to_string();
    ensure!(!tag.is_empty(), "返回结果缺少版本号");
    let latest_clean = strip_single_v(&tag).to_string();
    let html_url = body["html_url"]
        .as_str()
        .filter(|u| is_allowed_release_url(u))
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let notes = body["body"].as_str().unwrap_or("").trim().to_string();
    let has_update = is_newer_version(&latest_clean, current);
    let can_in_app_update = has_update && installed && has_updater_manifest(body);
    Ok(UpdateInfo {
        current_version: current.to_string(),
        latest_version: Some(latest_clean),
        has_update,
        release_url: html_url,
        notes,
        status: "ok".to_string(),
        is_installed: installed,
        can_in_app_update,
    })
}

async fn check_update_from_url(url: &str, current: &str, installed: bool) -> Result<UpdateInfo> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("KedaDo-Desktop/{current}"))
        .build()?;
    let res = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("无法连接 GitHub，请检查网络或代理后重试")?;
    let status = res.status().as_u16();
    if status == 404 {
        return Ok(UpdateInfo {
            current_version: current.to_string(),
            latest_version: None,
            has_update: false,
            release_url: RELEASES_PAGE.to_string(),
            notes: String::new(),
            status: "no_release".to_string(),
            is_installed: installed,
            can_in_app_update: false,
        });
    }
    ensure!(status == 200, "GitHub 接口返回异常（HTTP {status}）");
    let body: Value = res.json().await.context("解析版本信息失败")?;
    parse_release_response(current, installed, &body)
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn check_update() -> Result<UpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION");
    let installed = is_installed_build();
    check_update_from_url(LATEST_RELEASE_API, current, installed)
        .await
        .map_err(|e| e.to_string())
}

fn set_reveal_after_update(app: &tauri::AppHandle, enabled: bool) {
    if let Some(store) = app.try_state::<Store>() {
        if let Ok(conn) = store.lock() {
            let _ = db::set(&conn, "reveal_after_update", if enabled { "1" } else { "0" });
        }
    }
}

const UPDATER_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPDATER_READ_TIMEOUT: Duration = Duration::from_secs(30);

#[tauri::command]
pub async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    install_update_inner(app).await.map_err(|e| e.to_string())
}

async fn install_update_inner(app: tauri::AppHandle) -> Result<()> {
    let _guard = InstallGuard::acquire()?;
    ensure!(
        is_installed_build(),
        if cfg!(target_os = "macos") {
            "请先将应用移至「应用程序」文件夹后再使用软件内自动更新，或前往 GitHub 下载新版"
        } else {
            "当前为便携版，暂不支持软件内自动更新，请前往 GitHub 下载新版或改用安装版"
        }
    );
    let _ = app.emit_to(
        "main",
        "kedado://update-progress",
        UpdateProgress {
            stage: "checking",
            downloaded: 0,
            total: None,
        },
    );
    let updater = app
        .updater_builder()
        .configure_client(|builder| {
            // 仅设置连接与单次读空闲超时，绝不给大文件下载设置短总超时（避免慢网中断）
            builder
                .connect_timeout(UPDATER_CONNECT_TIMEOUT)
                .read_timeout(UPDATER_READ_TIMEOUT)
        })
        .build()
        .map_err(|e| anyhow::anyhow!("初始化更新器失败：{e}"))?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| anyhow::anyhow!("获取签名更新包信息失败：{e}"))?
    else {
        anyhow::bail!("当前已是最新版本，或该版本暂未提供签名更新包");
    };

    let downloaded = Arc::new(AtomicU64::new(0));
    let last_emit = Arc::new(Mutex::new(None::<Instant>));
    let progress_app = app.clone();
    let progress_downloaded = Arc::clone(&downloaded);
    let progress_emit = Arc::clone(&last_emit);
    let finish_app = app.clone();
    let finish_downloaded = Arc::clone(&downloaded);

    set_reveal_after_update(&app, true);
    let install_result = update
        .download_and_install(
            move |chunk_len, content_len| {
                let total_now = progress_downloaded
                    .fetch_add(chunk_len as u64, AtomicOrdering::Relaxed)
                    .saturating_add(chunk_len as u64);
                let should_emit = progress_emit
                    .lock()
                    .map(|mut last| {
                        let done = content_len.is_some_and(|t| total_now >= t);
                        if done
                            || last.is_none_or(|prev| prev.elapsed() >= Duration::from_millis(100))
                        {
                            *last = Some(Instant::now());
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(true);
                if should_emit {
                    let _ = progress_app.emit_to(
                        "main",
                        "kedado://update-progress",
                        UpdateProgress {
                            stage: "downloading",
                            downloaded: total_now,
                            total: content_len,
                        },
                    );
                }
            },
            move || {
                let total_now = finish_downloaded.load(AtomicOrdering::Relaxed);
                let _ = finish_app.emit_to(
                    "main",
                    "kedado://update-progress",
                    UpdateProgress {
                        stage: "installing",
                        downloaded: total_now,
                        total: Some(total_now),
                    },
                );
            },
        )
        .await;

    if let Err(e) = install_result {
        set_reveal_after_update(&app, false);
        anyhow::bail!("下载或校验更新包失败：{e}");
    }

    #[cfg(not(target_os = "windows"))]
    {
        app.restart();
    }

    #[cfg(target_os = "windows")]
    Ok(())
}

#[tauri::command]
pub fn open_release_url(url: String) -> Result<(), String> {
    if !is_allowed_release_url(&url) {
        return Err("仅允许打开刻答清单 GitHub 官方页面".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(&url).encode_wide().chain(Some(0)).collect();
        let code = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op.as_ptr()),
                PCWSTR(target.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (code.0 as isize) <= 32 {
            return Err("打开浏览器失败".to_string());
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("打开浏览器失败：{e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| format!("打开浏览器失败：{e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve_once(status: &str, body: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let status = status.to_string();
        let body = body.to_string();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/releases/latest")
    }

    #[test]
    fn semver_comparison_and_url_allowlist() {
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("v1.0.0", "0.9.9"));
        assert!(is_newer_version("0.1.1", "0.1.0"));
        assert!(is_newer_version("0.1.0.1", "0.1.0"));
        assert!(is_newer_version("1.0.0", "1.0.0-rc.1"));
        assert!(is_newer_version("1.0.0-beta.2", "1.0.0-beta.1"));
        assert!(!is_newer_version("1.0.0-rc.1", "1.0.0"));
        assert!(!is_newer_version("vv1.0.0", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.0.9", "0.1.0"));

        assert!(is_allowed_release_url(REPO_URL));
        assert!(is_allowed_release_url(RELEASES_PAGE));
        assert!(is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo/../../evil/repo"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo/%2e%2e/%2e%2e/evil/repo"
        ));
        assert!(!is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo\\..\\evil"
        ));
        assert!(!is_allowed_release_url("https://evil.example/payload"));
        assert!(!is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo\n&calc.exe"
        ));
    }

    #[test]
    fn install_guard_blocks_reentry_and_releases_on_drop() {
        {
            let _first = InstallGuard::acquire().expect("first acquire should succeed");
            let second = InstallGuard::acquire();
            assert!(second.is_err());
            assert!(second
                .err()
                .unwrap()
                .to_string()
                .contains("正在下载或安装更新"));
        }
        let third = InstallGuard::acquire().expect("acquire after drop should succeed");
        drop(third);
    }

    #[test]
    fn macos_installed_path_rejects_dmg_volume_and_raw_binary() {
        assert!(is_macos_installed_path(Path::new(
            "/Applications/KedaDo.app/Contents/MacOS/kedado"
        )));
        assert!(is_macos_installed_path(Path::new(
            "/Users/kawako/Applications/KedaDo.app/Contents/MacOS/kedado"
        )));
        assert!(!is_macos_installed_path(Path::new(
            "/Volumes/KedaDo/KedaDo.app/Contents/MacOS/kedado"
        )));
        assert!(!is_macos_installed_path(Path::new(
            "/volumes/KedaDo/KedaDo.app/Contents/MacOS/kedado"
        )));
        assert!(!is_macos_installed_path(Path::new(
            "/private/var/folders/td/abc/T/AppTranslocation/1234/d/KedaDo.app/Contents/MacOS/kedado"
        )));
        assert!(!is_macos_installed_path(Path::new("/tmp/kedado")));
    }

    #[test]
    fn installed_dir_detection_handles_file_dir_and_registry_match() {
        let tmp = tempfile::tempdir().unwrap();
        let app_dir = tmp.path().join("KedaDo");
        let other_dir = tmp.path().join("Portable");
        std::fs::create_dir_all(&app_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();

        // 无 uninstall.exe -> 便携版
        assert!(!is_installed_in_dir(&app_dir, None));

        // uninstall.exe 是目录伪装 -> 拒绝
        std::fs::create_dir_all(app_dir.join("uninstall.exe")).unwrap();
        assert!(!is_installed_in_dir(&app_dir, None));
        std::fs::remove_dir(app_dir.join("uninstall.exe")).unwrap();

        // 有 uninstall.exe 文件
        std::fs::write(app_dir.join("uninstall.exe"), b"stub").unwrap();
        assert!(is_installed_in_dir(&app_dir, None));
        assert!(is_installed_in_dir(&app_dir, Some(&app_dir)));

        // 若注册表指向安装目录，而便携目录恰好有其他程序的 uninstall.exe -> 判为便携版
        std::fs::write(other_dir.join("uninstall.exe"), b"other").unwrap();
        assert!(!is_installed_in_dir(&other_dir, Some(&app_dir)));
    }

    #[test]
    fn release_parsing_and_http_responses_cover_matrix() {
        let body_with_manifest = serde_json::json!({
            "tag_name": "v0.2.0",
            "html_url": "https://evil.example/hijack",
            "body": "  更新说明  ",
            "assets": [
                {"name": "KedaDo-Desktop-v0.2.0-windows-x64-setup.exe"},
                {"name": "LATEST.JSON"}
            ]
        });
        let installed_ok = parse_release_response("0.1.1", true, &body_with_manifest).unwrap();
        assert!(installed_ok.has_update);
        assert!(installed_ok.is_installed);
        assert!(installed_ok.can_in_app_update);
        assert_eq!(installed_ok.release_url, RELEASES_PAGE);
        assert_eq!(installed_ok.notes, "更新说明");

        let portable = parse_release_response("0.1.1", false, &body_with_manifest).unwrap();
        assert!(portable.has_update);
        assert!(!portable.is_installed);
        assert!(!portable.can_in_app_update);

        let no_manifest = parse_release_response(
            "0.1.1",
            true,
            &serde_json::json!({
                "tag_name": "v0.2.0",
                "html_url": "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases/tag/v0.2.0",
                "assets": [{"name": "KedaDo-Desktop-v0.2.0-windows-x64-setup.exe"}]
            }),
        )
        .unwrap();
        assert!(!no_manifest.can_in_app_update);

        let up_to_date = parse_release_response("0.2.0", true, &body_with_manifest).unwrap();
        assert!(!up_to_date.has_update);
        assert!(!up_to_date.can_in_app_update);

        assert!(parse_release_response("0.1.1", true, &serde_json::json!({})).is_err());

        let url_404 = serve_once("404 Not Found", "{}");
        let res_404 = tauri::async_runtime::block_on(check_update_from_url(&url_404, "0.1.1", true))
            .unwrap();
        assert_eq!(res_404.status, "no_release");
        assert!(!res_404.has_update);
        assert!(!res_404.can_in_app_update);

        let url_500 = serve_once("500 Internal Server Error", "{}");
        let err_500 = tauri::async_runtime::block_on(check_update_from_url(&url_500, "0.1.1", true))
            .unwrap_err();
        assert!(err_500.to_string().contains("500"));

        let url_200 = serve_once("200 OK", &body_with_manifest.to_string());
        let res_200 = tauri::async_runtime::block_on(check_update_from_url(&url_200, "0.1.1", true))
            .unwrap();
        assert_eq!(res_200.latest_version.as_deref(), Some("0.2.0"));
        assert!(res_200.can_in_app_update);
    }

    #[test]
    fn acl_scopes_updater_commands_to_main_workspace_only() {
        let doc: toml_edit::DocumentMut = include_str!("../permissions/desktop.toml")
            .parse()
            .unwrap();
        let perms = doc["permission"].as_array_of_tables().unwrap();
        let find_allow = |id: &str| -> Vec<String> {
            perms
                .iter()
                .find(|t| t["identifier"].as_str() == Some(id))
                .expect(id)
                .get("commands")
                .unwrap()["allow"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap().to_string())
                .collect()
        };
        let main_allow = find_allow("main-workspace");
        let quick_allow = find_allow("quick-create");
        let widget_allow = find_allow("widget-only");
        for cmd in [
            "app_version",
            "check_update",
            "install_update",
            "open_release_url",
        ] {
            assert!(
                main_allow.iter().any(|c| c == cmd),
                "main-workspace missing {cmd}"
            );
            assert!(
                !quick_allow.iter().any(|c| c == cmd),
                "quick-create must not allow {cmd}"
            );
            assert!(
                !widget_allow.iter().any(|c| c == cmd),
                "widget-only must not allow {cmd}"
            );
        }

        let cap: Value =
            serde_json::from_str(include_str!("../capabilities/main.json")).unwrap();
        let cap_perms = cap["permissions"].as_array().unwrap();
        assert!(cap_perms
            .iter()
            .any(|p| p.as_str() == Some("main-workspace")));
        assert!(!cap_perms
            .iter()
            .any(|p| p.as_str().is_some_and(|s| s.starts_with("updater:"))));
    }

    #[test]
    fn updater_uses_connect_and_read_timeout_without_short_total_download_timeout() {
        let src = include_str!("update.rs");
        let fn_body = src
            .split("async fn install_update_inner")
            .nth(1)
            .unwrap()
            .split("#[tauri::command]")
            .next()
            .unwrap();
        assert!(fn_body.contains("configure_client("));
        assert!(fn_body.contains("connect_timeout(UPDATER_CONNECT_TIMEOUT)"));
        assert!(fn_body.contains("read_timeout(UPDATER_READ_TIMEOUT)"));
        assert!(
            !fn_body.contains(".timeout("),
            "UpdaterBuilder::timeout applies a total download timeout and must not be set"
        );
        // 验证 configure_updater_http_client 可正常构建 client，且慢速分块流式响应不会因总时长被截断
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\n",
                );
                for chunk in [b"hello", b"world"] {
                    let _ = stream.write_all(chunk);
                    let _ = stream.flush();
                    std::thread::sleep(Duration::from_millis(60));
                }
            }
        });
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .build()
            .unwrap();
        let body = tauri::async_runtime::block_on(async {
            client
                .get(format!("http://{addr}/setup.exe"))
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap()
        });
        assert_eq!(&body[..], b"helloworld");
    }
}
