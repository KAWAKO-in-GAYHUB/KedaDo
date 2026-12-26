use anyhow::{ensure, Context, Result};
use serde::Serialize;
use serde_json::Value;
use std::cmp::Ordering;
use std::time::Duration;

#[cfg(test)]
const REPO_URL: &str = "https://github.com/KAWAKO-in-GAYHUB/KedaDo";
const RELEASES_PAGE: &str = "https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases";
const LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/KAWAKO-in-GAYHUB/KedaDo/releases/latest";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub status: String,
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
    // 拒绝原始字符串中的相对路径穿越段
    if raw.contains("..") {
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
    segments.len() >= 2 && segments[0] == "KAWAKO-in-GAYHUB" && segments[1] == "KedaDo"
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub async fn check_update() -> Result<UpdateInfo, String> {
    check_update_inner().await.map_err(|e| e.to_string())
}

async fn check_update_inner() -> Result<UpdateInfo> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent(format!("KedaDo-Desktop/{current}"))
        .build()?;
    let res = client
        .get(LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .context("无法连接 GitHub，请检查网络或代理后重试")?;
    let status = res.status().as_u16();
    if status == 404 {
        return Ok(UpdateInfo {
            current_version: current,
            latest_version: None,
            has_update: false,
            release_url: RELEASES_PAGE.to_string(),
            notes: String::new(),
            status: "no_release".to_string(),
        });
    }
    ensure!(status == 200, "GitHub 接口返回异常（HTTP {status}）");
    let body: Value = res.json().await.context("解析版本信息失败")?;
    let tag = body["tag_name"]
        .as_str()
        .context("返回结果缺少版本号")?
        .trim()
        .to_string();
    let latest_clean = strip_single_v(&tag).to_string();
    let html_url = body["html_url"]
        .as_str()
        .filter(|u| is_allowed_release_url(u))
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let notes = body["body"].as_str().unwrap_or("").trim().to_string();
    let has_update = is_newer_version(&latest_clean, &current);
    Ok(UpdateInfo {
        current_version: current,
        latest_version: Some(latest_clean),
        has_update,
        release_url: html_url,
        notes,
        status: "ok".to_string(),
    })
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
        assert!(!is_allowed_release_url("https://evil.example/payload"));
        assert!(!is_allowed_release_url(
            "https://github.com/KAWAKO-in-GAYHUB/KedaDo\n&calc.exe"
        ));

        let acl = include_str!("../permissions/desktop.toml");
        for cmd in ["app_version", "check_update", "open_release_url"] {
            assert!(acl.contains(&format!("\"{cmd}\"")), "missing ACL for {cmd}");
        }
    }
}
