use crate::{db, error, sync, Response, Store};
use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::State;

const CLIENTS: [&str; 6] = [
    "Claude Desktop",
    "Cursor",
    "Windsurf",
    "Codex",
    "Antigravity",
    "Claude Code",
];
const MASK: &str = "YOUR_KEDADO_API_KEY";
fn client_path(name: &str, roaming: &Path, home: &Path) -> Result<PathBuf> {
    Ok(match name {
        "Claude Desktop" => roaming.join("Claude/claude_desktop_config.json"),
        "Cursor" => home.join(".cursor/mcp.json"),
        "Windsurf" => home.join(".codeium/windsurf/mcp_config.json"),
        "Codex" => home.join(".codex/config.toml"),
        "Antigravity" => home.join(".gemini/antigravity/mcp_config.json"),
        "Claude Code" => home.join(".claude.json"),
        _ => anyhow::bail!("客户端不在白名单中"),
    })
}
fn path_for(name: &str) -> Result<PathBuf> {
    client_path(
        name,
        &dirs::data_dir().context("缺少应用目录")?,
        &dirs::home_dir().context("缺少用户目录")?,
    )
}
fn check_path(path: &Path) -> Result<()> {
    for part in path.ancestors() {
        match fs::symlink_metadata(part) {
            Ok(m) => {
                ensure!(!m.is_symlink(), "拒绝通过符号链接读写");
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    ensure!(m.file_attributes() & 0x400 == 0, "路径包含重解析点");
                }
                if part == path {
                    ensure!(
                        m.is_file() && m.len() <= 4 * 1024 * 1024,
                        "无效的客户端文件或文件过大"
                    );
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
fn bridge() -> Option<String> {
    // The workspace package exposes the kedado-mcp binary. In a source checkout use its local build.
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)?
        .join("packages/mcp-stdio-bridge/dist/index.js");
    if cfg!(debug_assertions) && path.is_file() {
        Some(path.to_string_lossy().into_owned())
    } else {
        None
    }
}
fn entry(mode: &str, url: &str, key: &str, script: Option<&str>) -> Result<V> {
    let headers = json!({"Authorization":format!("Bearer {key}")});
    Ok(match mode {
        "http" => json!({"url":format!("{url}/mcp"),"headers":headers}),
        "claude-code" => json!({"type":"http","url":format!("{url}/mcp"),"headers":headers}),
        "windsurf" => json!({"serverUrl":format!("{url}/mcp"),"headers":headers}),
        "stdio" => {
            json!({"command":if script.is_some(){"node"}else{"kedado-mcp"},"args":script.into_iter().collect::<Vec<_>>(),"env":{"KEDADO_SERVER_URL":url,"KEDADO_API_KEY":key}})
        }
        "openapi" => json!({"url":format!("{url}/api/v1/openapi.json"),"headers":headers}),
        _ => anyhow::bail!("未知配置类型"),
    })
}
fn client_mode(name: &str) -> &'static str {
    match name {
        "Claude Desktop" => "stdio",
        "Windsurf" | "Antigravity" => "windsurf",
        "Claude Code" => "claude-code",
        _ => "http",
    }
}
fn merged(mut doc: V, new: V) -> Result<V> {
    let servers = doc
        .as_object_mut()
        .context("配置根节点必须是 JSON 对象")?
        .entry("mcpServers")
        .or_insert(json!({}));
    servers
        .as_object_mut()
        .context("mcpServers 格式无效")?
        .insert("kedado".into(), new);
    Ok(doc)
}
fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    check_path(path)?;
    ensure!(
        path.parent().is_some_and(Path::is_dir),
        "未检测到客户端配置目录"
    );
    if !path.try_exists()? {
        return Ok(None);
    }
    Ok(Some(fs::read(path)?))
}
fn parse(bytes: Option<&[u8]>) -> Result<V> {
    match bytes {
        None => Ok(json!({})),
        Some(b) => serde_json::from_slice(b.strip_prefix(&[239, 187, 191]).unwrap_or(b))
            .map_err(|_| anyhow!("原配置不是有效 JSON，未做任何更改")),
    }
}
// Only a fixed summary of the old entry may cross IPC, never client secrets or other servers.
fn previous(doc: &V) -> V {
    match doc.get("mcpServers").and_then(|s| s.get("kedado")) {
        None => V::Null,
        Some(v) if v.get("command").is_some() => json!({"command":"[已隐藏]","env":"[已隐藏]"}),
        Some(v) if v.get("serverUrl").is_some() => {
            json!({"serverUrl":"[已隐藏]","headers":"[已隐藏]"})
        }
        Some(v) if v.get("type").is_some() => {
            json!({"type":"[已隐藏]","url":"[已隐藏]","headers":"[已隐藏]"})
        }
        Some(_) => json!({"url":"[已隐藏]","headers":"[已隐藏]"}),
    }
}

// Never serialize the edited document into the IPC response. Even comments can contain secrets.
fn codex_table(url: &str, key: &str) -> toml_edit::Table {
    let mut table = toml_edit::Table::new();
    table["url"] = toml_edit::value(format!("{url}/mcp"));
    let mut headers = toml_edit::InlineTable::new();
    headers.insert("Authorization", format!("Bearer {key}").into());
    table["http_headers"] = toml_edit::value(headers);
    table
}
fn codex_merge(original: Option<&[u8]>, url: &str, key: &str) -> Result<(bool, Vec<u8>)> {
    use toml_edit::{DocumentMut, Item, Table};
    let raw = original.unwrap_or_default();
    let bom = raw.starts_with(&[239, 187, 191]);
    let text = std::str::from_utf8(raw)
        .map_err(|_| anyhow!("Codex 配置必须使用 UTF-8"))?
        .trim_start_matches('\u{feff}');
    let mut doc = text
        .parse::<DocumentMut>()
        .map_err(|_| anyhow!("原配置不是有效 TOML，未做任何更改"))?;
    if !doc.contains_key("mcp_servers") {
        let mut servers = Table::new();
        servers.set_implicit(true);
        doc["mcp_servers"] = Item::Table(servers);
    }
    let servers = doc["mcp_servers"]
        .as_table_like_mut()
        .context("mcp_servers 必须为 TOML 表")?;
    let mut new = codex_table(url, key);
    let existed = servers.contains_key("kedado");
    if let Some(old) = servers.get("kedado") {
        let existing = old
            .as_table_like()
            .context("mcp_servers.kedado 必须为 TOML 表")?;
        if let Some(t) = old.as_table() {
            *new.decor_mut() = t.decor().clone();
            if let Some(pos) = t.position() {
                new.set_position(Some(pos));
            }
        }
        for field in ["url", "http_headers"] {
            if let Some(value) = existing.get(field).and_then(Item::as_value) {
                *new[field].as_value_mut().context("无效字段")?.decor_mut() = value.decor().clone();
            }
            if let Some(k) = existing.key(field) {
                *new.key_mut(field).context("无效键")?.leaf_decor_mut() = k.leaf_decor().clone();
            }
        }
    }
    servers.insert("kedado", Item::Table(new));
    let mut output = doc.to_string();
    if text.contains("\r\n") {
        output = output.replace("\r\n", "\n").replace('\n', "\r\n");
    }
    if bom {
        output.insert(0, '\u{feff}');
    }
    Ok((existed, output.into_bytes()))
}

fn preview_entry(
    client: &str,
    original: Option<&[u8]>,
    url: &str,
    script: Option<&str>,
) -> Result<V> {
    if client == "Codex" {
        let (exists, _) = codex_merge(original, url, MASK)?;
        let before = exists.then_some("[mcp_servers.kedado]\n# 原条目已隐藏");
        let after = format!("[mcp_servers.kedado]\n{}", codex_table(url, MASK));
        return Ok(json!({"before":before,"after":after,"client":client,"url":url}));
    }
    let doc = parse(original)?;
    let before = previous(&doc);
    let after = entry(client_mode(client), url, MASK, script)?;
    merged(doc, after.clone())?;
    Ok(json!({"before":before,"after":after,"client":client,"url":url}))
}
fn render(
    client: &str,
    original: Option<&[u8]>,
    url: &str,
    key: &str,
    script: Option<&str>,
) -> Result<Vec<u8>> {
    if client == "Codex" {
        return Ok(codex_merge(original, url, key)?.1);
    }
    let new = entry(client_mode(client), url, key, script)?;
    let mut bytes = serde_json::to_vec_pretty(&merged(parse(original)?, new)?)?;
    bytes.push(b'\n');
    Ok(bytes)
}

struct Plan {
    client: String,
    url: String,
    original: Option<Vec<u8>>,
    script: Option<String>,
}
#[derive(Default)]
pub struct Preview(Mutex<Option<Plan>>);

fn commit(path: &Path, original: Option<&[u8]>, content: &[u8]) -> Result<Option<PathBuf>> {
    let parent = path.parent().context("缺少目录")?;
    check_path(path)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(content)?;
    tmp.as_file().sync_all()?;
    ensure!(read(path)?.as_deref() == original, "配置已更改，请重新预览");
    if let Some(bytes) = original {
        let mut name = path.as_os_str().to_owned();
        name.push(format!(".bak.{}", db::now()));
        let backup = PathBuf::from(name);
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&backup)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        ensure!(read(path)?.as_deref() == original, "配置已更改，请重新预览");
        tmp.persist(path)
            .map_err(|_| anyhow!("写入失败，已保留备份"))?;
        Ok(Some(backup))
    } else {
        tmp.persist_noclobber(path)
            .map_err(|_| anyhow!("创建失败，请重新预览"))?;
        Ok(None)
    }
}
fn base(store: &Store) -> Result<String> {
    let db = store.lock()?;
    sync::endpoint(&db::meta(&db, "url")?).context("请先保存有效的同步地址")
}
fn secret(url: &str) -> Result<String> {
    sync::credential(url)?
        .get_password()
        .map_err(|_| anyhow!("无法读取系统凭据，请重新保存 API Key"))
}
#[tauri::command]
pub fn mcp_clients() -> Response<V> {
    (||->Result<V>{
 let mut clients=vec![];
 for name in CLIENTS{
 let path=path_for(name)?;
 let allowed=check_path(&path).is_ok();
 clients.push(json!({"name":name,"path":path,"available":allowed&&path.parent().is_some_and(Path::is_dir),"exists":allowed&&path.is_file()}));
 }
 Ok(json!({"clients":clients,"bridge":bridge()}))
 })().map_err(error)
}
#[tauri::command]
pub fn mcp_preview(state: State<Store>, preview: State<Preview>, client: String) -> Response<V> {
    (|| -> Result<V> {
        let url = base(&state)?;
        let original = read(&path_for(&client)?)?;
        let script = bridge();
        let result = preview_entry(&client, original.as_deref(), &url, script.as_deref())?;
        *preview.0.lock().map_err(|_| anyhow!("预览不可用"))? = Some(Plan {
            client,
            url,
            original,
            script,
        });
        Ok(result)
    })()
    .map_err(error)
}
#[tauri::command]
pub fn mcp_write(
    state: State<Store>,
    preview: State<Preview>,
    client: String,
    url: String,
) -> Response<V> {
    (|| -> Result<V> {
        let plan = preview
            .0
            .lock()
            .map_err(|_| anyhow!("预览不可用"))?
            .take()
            .context("请先预览")?;
        ensure!(
            plan.client == client && plan.url == url && base(&state)? == url,
            "同步地址或客户端已改变，请重新预览"
        );
        let path = path_for(&client)?;
        ensure!(read(&path)? == plan.original, "配置已更改，请重新预览");
        let bytes = render(
            &client,
            plan.original.as_deref(),
            &url,
            &secret(&url)?,
            plan.script.as_deref(),
        )?;
        let backup = commit(&path, plan.original.as_deref(), &bytes)?;
        Ok(json!({"backup":backup}))
    })()
    .map_err(error)
}
#[tauri::command]
pub fn mcp_copy(state: State<Store>, mode: String, url: String) -> Response<()> {
    (|| -> Result<()> {
        ensure!(base(&state)? == url, "同步地址已变更");
        ensure!(
            matches!(mode.as_str(), "http" | "stdio" | "openapi"),
            "无效模板"
        );
        let new = entry(&mode, &url, &secret(&url)?, bridge().as_deref())?;
        let content = if mode == "openapi" {
            new
        } else {
            json!({"mcpServers":{"kedado":new}})
        };
        arboard::Clipboard::new()
            .and_then(|mut c| c.set_text(content.to_string()))
            .map_err(|_| anyhow!("剪贴板不可用"))?;
        Ok(())
    })()
    .map_err(error)
}

async fn diagnose(url: String, key: String) -> Result<V> {
    let start = Instant::now();
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .build()?;
    let mut protocol = "2025-06-18".to_owned();
    let mut session = None;
    let mut count = 0;
    for (i,body) in [
 json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":protocol,"capabilities":{},"clientInfo":{"name":"KedaDo Desktop","version":env!("CARGO_PKG_VERSION")}}}),
 json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
 json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}})
 ].into_iter().enumerate(){
 let mut request=http.post(format!("{url}/mcp")).bearer_auth(&key).header("Accept","application/json, text/event-stream").json(&body);
 if i!=0{request=request.header("MCP-Protocol-Version",&protocol);}
 if let Some(id)=&session{request=request.header("Mcp-Session-Id",id);}
 let res=request.send().await.map_err(|e|if e.is_timeout(){anyhow!("MCP 连接超时")}else{anyhow!("无法连接 MCP 服务，请检查地址和证书")})?;
 ensure!(res.status().is_success(),"MCP 请求失败 HTTP {}",res.status().as_u16());
 if i==1{continue}
 if i==0{session=res.headers().get("Mcp-Session-Id").cloned();}
 let rpc=res.json::<V>().await.context("MCP 响应格式错误")?;
 ensure!(rpc["jsonrpc"]=="2.0"&&rpc["id"]==if i==0{1}else{2}&&rpc.get("error").is_none(),"MCP 协议返回错误");
 if i==0{
 let version=rpc["result"]["protocolVersion"].as_str().context("未返回协议版本")?;
 ensure!(chrono::NaiveDate::parse_from_str(version,"%Y-%m-%d").is_ok(),"协议版本格式错误");
 protocol=version.to_owned();
 }else{count=rpc["result"]["tools"].as_array().context("未返回工具列表")?.len();}
 }
    Ok(json!({"protocol":protocol,"tools":count,"ms":start.elapsed().as_millis()}))
}
#[tauri::command]
pub async fn mcp_diagnose(state: State<'_, Store>) -> Response<V> {
    let url = base(&state).map_err(error)?;
    let key = secret(&url).map_err(error)?;
    diagnose(url, key).await.map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_are_fixed_and_redacted() -> Result<()> {
        let root = Path::new("users");
        for key in ["../Cursor", "cursor", "C:\\file.json", ""] {
            assert!(client_path(key, root, root).is_err())
        }
        for name in CLIENTS {
            assert!(client_path(name, root, root)?.starts_with(root))
        }
        let old = json!({"mcpServers":{"kedado":{"url":"https://private","headers":{"Authorization":"SECRET"}},"other":{"env":{"KEY":"SECRET"}}}});
        assert!(!previous(&old).to_string().contains("SECRET"));
        assert!(entry("stdio", "https://example.test", MASK, None)?
            .to_string()
            .contains(MASK));
        Ok(())
    }
    #[test]
    fn atomic_merge_backup_and_conflict() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = fs::canonicalize(dir.path())?;
        let path = root.join("client.json");
        let raw = br#"{"custom":[1,2],"mcpServers":{"other":{"x":42},"kedado":{"url":"old"}}}"#;
        fs::write(&path, raw)?;
        let doc = merged(parse(Some(raw))?, json!({"url":"new"}))?;
        assert_eq!(doc["custom"], json!([1, 2]));
        assert_eq!(doc["mcpServers"]["other"]["x"], 42);
        let backup = commit(&path, Some(raw), &serde_json::to_vec_pretty(&doc)?)?.unwrap();
        assert_eq!(fs::read(backup)?, raw);
        assert_eq!(parse(Some(&fs::read(&path)?))?, doc);
        assert!(commit(&path, Some(raw), &serde_json::to_vec_pretty(&doc)?).is_err());
        assert!(merged(json!({"mcpServers":[]}), V::Null).is_err());
        assert!(parse(Some(b"bad")).is_err());
        Ok(())
    }

    #[test]
    fn local_handshake_and_tool_count() -> Result<()> {
        use std::{
            io::{BufRead, BufReader, Read},
            net::TcpListener,
        };
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let url = format!("http://{}", listener.local_addr()?);
        let server = std::thread::spawn(move || -> Result<()> {
            for i in 0..3 {
                let (mut socket, _) = listener.accept()?;
                socket.set_read_timeout(Some(Duration::from_secs(5)))?;
                let mut reader = BufReader::new(&socket);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    ensure!(reader.read_line(&mut headers)? > 0, "incomplete request");
                }
                let headers = headers.to_ascii_lowercase();
                ensure!(
                    headers.starts_with("post /mcp ")
                        && headers.contains("authorization: bearer mock-key"),
                    "invalid request"
                );
                if i != 0 {
                    ensure!(
                        headers.contains("mcp-session-id: sample")
                            && headers.contains("mcp-protocol-version: 2025-03-26"),
                        "negotiation failed"
                    );
                }
                let len: usize = headers
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: "))
                    .context("length")?
                    .parse()?;
                let mut bytes = vec![0; len];
                reader.read_exact(&mut bytes)?;
                let body: V = serde_json::from_slice(&bytes)?;
                ensure!(
                    body["method"] == ["initialize", "notifications/initialized", "tools/list"][i],
                    "wrong method"
                );
                let response=match i{
 0=>json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}).to_string(),
 1=>String::new(),
 _=>json!({"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"one"},{"name":"two"}]}}).to_string()
 };
                write!(socket,"HTTP/1.1 {}\r\nContent-Type: application/json\r\nMcp-Session-Id: sample\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",if i==1{"202 Accepted"}else{"200 OK"},response.len(),response)?;
            }
            Ok(())
        });
        let result = tauri::async_runtime::block_on(diagnose(url, "mock-key".into()))?;
        server.join().unwrap()?;
        assert_eq!(result["tools"], 2);
        assert_eq!(result["protocol"], "2025-03-26");
        Ok(())
    }
}

#[cfg(test)]
mod client_tests {
    use super::*;
    const URL: &str = "https://example.test";
    fn preview(name: &str, bytes: &[u8]) -> Result<V> {
        let p = preview_entry(name, Some(bytes), URL, None)?;
        let text = p.to_string();
        assert!(!text.contains("PRIVATE") && !text.contains("other"));
        assert!(text.contains(MASK));
        Ok(p)
    }
    #[test]
    fn codex_preserves_comments_tables_and_backup() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = fs::canonicalize(dir.path())?;
        let path = client_path("Codex", &root, &root)?;
        assert_eq!(path, root.join(".codex/config.toml"));
        fs::create_dir_all(path.parent().unwrap())?;
        let raw = br#"# PRIVATE user comment
model = 'keep' # keep this
[mcp_servers.other]
command = "PRIVATE"
# keep header
[mcp_servers.kedado] # keep section
# endpoint
url = 'PRIVATE' # keep suffix
http_headers = { Authorization = 'PRIVATE' }
[projects.example]
trust_level = "trusted"
"#;
        fs::write(&path, raw)?;
        let p = preview("Codex", raw)?;
        assert!(p["after"]
            .as_str()
            .unwrap()
            .starts_with("[mcp_servers.kedado]"));
        let bytes = render("Codex", Some(raw), URL, "test-token", None)?;
        let text = std::str::from_utf8(&bytes)?;
        for line in [
            "# PRIVATE user comment",
            "model = 'keep' # keep this",
            "# keep header",
            "[mcp_servers.kedado] # keep section",
            "# endpoint",
            "# keep suffix",
            "[projects.example]",
        ] {
            assert!(text.contains(line), "lost {line}");
        }
        let doc = text.parse::<toml_edit::DocumentMut>()?;
        assert_eq!(
            doc["mcp_servers"]["other"]["command"].as_str(),
            Some("PRIVATE")
        );
        assert_eq!(
            doc["projects"]["example"]["trust_level"].as_str(),
            Some("trusted")
        );
        let server = &doc["mcp_servers"]["kedado"];
        assert_eq!(server["url"].as_str(), Some("https://example.test/mcp"));
        assert_eq!(
            server["http_headers"]["Authorization"].as_str(),
            Some("Bearer test-token")
        );
        let backup = commit(&path, Some(raw), &bytes)?.unwrap();
        assert_eq!(fs::read(backup)?, raw);
        assert!(commit(&path, Some(raw), &bytes).is_err());
        assert_eq!(fs::read(path)?, bytes);
        Ok(())
    }
    #[test]
    fn codex_rejects_bad_input_without_echoing_content() -> Result<()> {
        for raw in [
            "bad = PRIVATE",
            "mcp_servers = 'PRIVATE'",
            "[mcp_servers]\nkedado = 'PRIVATE'",
        ] {
            let err = preview_entry("Codex", Some(raw.as_bytes()), URL, None).unwrap_err();
            assert!(!err.to_string().contains("PRIVATE"));
            assert!(render("Codex", Some(raw.as_bytes()), URL, "test-token", None).is_err());
        }
        for raw in [
            "",
            "model = 'keep'\r\n",
            "mcp_servers = { other = { command = 'PRIVATE' } }",
        ] {
            let p = preview("Codex", raw.as_bytes())?;
            assert!(p["before"].is_null());
            let bytes = render("Codex", Some(raw.as_bytes()), URL, "quote\"test", None)?;
            let doc = std::str::from_utf8(&bytes)?.parse::<toml_edit::DocumentMut>()?;
            assert_eq!(
                doc["mcp_servers"]["kedado"]["http_headers"]["Authorization"].as_str(),
                Some("Bearer quote\"test")
            );
        }
        Ok(())
    }
    #[test]
    fn json_client_paths_merge_masks_and_backups() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = fs::canonicalize(dir.path())?;
        for (name, relative, key) in [
            (
                "Antigravity",
                ".gemini/antigravity/mcp_config.json",
                "serverUrl",
            ),
            ("Claude Code", ".claude.json", "url"),
        ] {
            let path = client_path(name, &root, &root)?;
            assert_eq!(path, root.join(relative));
            fs::create_dir_all(path.parent().unwrap())?;
            let raw=br#"{"projects":{"PRIVATE":true},"mcpServers":{"other":{"key":"PRIVATE"},"kedado":{"headers":{"Authorization":"PRIVATE"},"url":"PRIVATE"}}}"#;
            fs::write(&path, raw)?;
            let p = preview(name, raw)?;
            assert_eq!(p["after"][key], "https://example.test/mcp");
            let bytes = render(name, Some(raw), URL, "test-token", None)?;
            let backup = commit(&path, Some(raw), &bytes)?.unwrap();
            assert_eq!(fs::read(backup)?, raw);
            let doc = parse(Some(&fs::read(&path)?))?;
            assert_eq!(doc["mcpServers"]["other"]["key"], "PRIVATE");
            assert_eq!(doc["projects"]["PRIVATE"], true);
            let entry = &doc["mcpServers"]["kedado"];
            assert_eq!(entry[key], "https://example.test/mcp");
            assert_eq!(entry["headers"]["Authorization"], "Bearer test-token");
            if name == "Claude Code" {
                assert_eq!(entry["type"], "http");
            } else {
                assert!(entry.get("url").is_none());
            }
            assert!(commit(&path, Some(raw), &bytes).is_err());
            assert_eq!(fs::read(path)?, bytes);
        }
        Ok(())
    }
}
