use base64::Engine;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const APP_NAME: &str = "OMP Studio";
pub const APP_VERSION: &str = "0.1.0";
pub const CREATOR_NAME: &str = "Duckware Foundation";
pub const CREATOR_URL: &str = "https://duckware.online";
pub const UNOFFICIAL_NOTICE: &str = "OMP Studio is an independent project by Duckware Foundation. It is not affiliated with, endorsed by, sponsored by, or supported by the oh-my-pi project or its maintainers. OMP and oh-my-pi are used only to describe compatibility.";

pub const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    ".zig-cache",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    ".cache",
];

pub const SKIP_TREE: &[&str] = &[
    ".git",
    "node_modules",
    "dist",
    "build",
    ".zig-cache",
    ".next",
    "__pycache__",
    ".venv",
    "venv",
    "target",
    ".cache",
];

pub const MAX_FILE_BYTES: u64 = 3 * 1024 * 1024;
pub const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;

pub fn is_record(value: &Value) -> bool {
    value.is_object()
}

pub fn as_string(value: &Value) -> Option<String> {
    value.as_str().map(|s| s.to_string())
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

pub fn expand_home(input: &str) -> PathBuf {
    if input == "~" {
        return home_dir();
    }
    if let Some(rest) = input.strip_prefix("~/").or_else(|| input.strip_prefix("~\\")) {
        return home_dir().join(rest);
    }
    PathBuf::from(input)
}

fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(part) => out.push(part),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

pub fn resolve_path<P: AsRef<Path>>(path: P) -> PathBuf {
    normalize_path(path.as_ref())
}

pub fn is_inside(root: &Path, candidate: &Path) -> bool {
    candidate == root || candidate.starts_with(root)
}

/// Resolve a user-supplied relative path inside root. Rejects escape attempts.
pub fn resolve_inside(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    if rel_path.contains('\0') {
        return Err("Invalid path".into());
    }
    let clean_root = normalize_path(root);
    let unix_rel = rel_path.replace('\\', "/");
    let trimmed = unix_rel.trim_start_matches('/');
    let target = normalize_path(&clean_root.join(trimmed));
    if !is_inside(&clean_root, &target) {
        return Err("Path escapes workspace".into());
    }
    Ok(target)
}

pub fn to_workspace_relative(root: &Path, target: &Path) -> String {
    let clean_root = normalize_path(root);
    let clean_target = normalize_path(target);
    match clean_target.strip_prefix(&clean_root) {
        Ok(rel) => rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("/"),
        Err(_) => clean_target.to_string_lossy().to_string(),
    }
}

fn is_private_use(c: char) -> bool {
    let u = c as u32;
    (0xE000..=0xF8FF).contains(&u)
        || (0xF0000..=0xFFFFD).contains(&u)
        || (0x100000..=0x10FFFD).contains(&u)
}

pub fn clean_title(title: &str) -> String {
    let mut out = String::with_capacity(title.len());
    for c in title.chars() {
        if is_private_use(c) || c == '\u{FE0F}' {
            continue;
        }
        out.push(c);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[derive(Default, Debug, Clone, PartialEq)]
pub struct SessionHead {
    pub id: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub timestamp: Option<String>,
    pub parent_session: Option<String>,
    pub version: Option<f64>,
}

fn parse_json_value(line: &str) -> Option<Value> {
    serde_json::from_str::<Value>(line).ok()
}

/// Parse the fixed-width title slot and leading session header from a session file head.
pub fn parse_session_head(buffer: &[u8]) -> SessionHead {
    let text = String::from_utf8_lossy(buffer);
    let mut out = SessionHead::default();
    for line in text.split('\n') {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Some(parsed) = parse_json_value(trimmed) else {
            continue;
        };
        if !is_record(&parsed) {
            continue;
        }
        let kind = as_string(parsed.get("type").unwrap_or(&Value::Null));
        if kind.as_deref() == Some("title") && out.title.is_none() {
            let cleaned = clean_title(
                parsed
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            );
            if !cleaned.is_empty() {
                out.title = Some(cleaned);
            }
            continue;
        }
        if kind.as_deref() == Some("session") {
            out.id = parsed.get("id").and_then(Value::as_str).map(str::to_string);
            out.cwd = parsed.get("cwd").and_then(Value::as_str).map(str::to_string);
            out.timestamp = parsed
                .get("timestamp")
                .and_then(Value::as_str)
                .map(str::to_string);
            out.parent_session = parsed
                .get("parentSession")
                .and_then(Value::as_str)
                .map(str::to_string);
            out.version = parsed.get("version").and_then(Value::as_f64);
            if out.title.is_none() {
                let header_title = clean_title(
                    parsed
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or(""),
                );
                if !header_title.is_empty() {
                    out.title = Some(header_title);
                }
            }
            break;
        }
    }
    out
}

/// Pull the first visible user text out of a session head for fallback titles.
pub fn first_user_snippet(buffer: &[u8], max: usize) -> String {
    let text = String::from_utf8_lossy(buffer);
    for line in text.split('\n') {
        if !line.contains("\"role\":\"user\"") {
            continue;
        }
        let Some(parsed) = parse_json_value(line) else {
            continue;
        };
        if !is_record(&parsed) || parsed.get("type").and_then(Value::as_str) != Some("message") {
            continue;
        }
        let Some(message) = parsed.get("message") else {
            continue;
        };
        if !is_record(message) || message.get("role").and_then(Value::as_str) != Some("user") {
            continue;
        }
        let mut value = String::new();
        match message.get("content") {
            Some(Value::String(s)) => value = s.clone(),
            Some(Value::Array(parts)) => {
                let mut texts = Vec::new();
                for block in parts {
                    if is_record(block)
                        && block.get("type").and_then(Value::as_str) == Some("text")
                    {
                        if let Some(t) = block.get("text").and_then(Value::as_str) {
                            texts.push(t.to_string());
                        }
                    }
                }
                value = texts.join(" ");
            }
            _ => {}
        }
        let cleaned = clean_title(&value);
        if !cleaned.is_empty() {
            let count = cleaned.chars().count();
            if count > max {
                if max == 0 {
                    return String::new();
                }
                let mut cut: String = cleaned.chars().take(max - 1).collect();
                cut.push('…');
                return cut;
            }
            return cleaned;
        }
    }
    String::new()
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GitFileStatus {
    pub path: String,
    pub status: String,
    pub staged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct GitStatusSummary {
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFileStatus>,
}

pub fn parse_porcelain_status(output: &str) -> GitStatusSummary {
    let mut result = GitStatusSummary {
        branch: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        files: Vec::new(),
    };
    for raw_line in output.split('\n') {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        if let Some(head) = line.strip_prefix("## ") {
            let (branch_part, meta) = if head.ends_with(']') {
                if let Some(idx) = head.rfind(" [") {
                    (&head[..idx], &head[idx + 2..head.len() - 1])
                } else {
                    (head, "")
                }
            } else {
                (head, "")
            };
            let mut parts = branch_part.splitn(2, "...");
            result.branch = parts
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            result.upstream = parts
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            result.ahead = find_after(meta, "ahead ").and_then(|s| s.parse().ok()).unwrap_or(0);
            result.behind = find_after(meta, "behind ").and_then(|s| s.parse().ok()).unwrap_or(0);
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        if chars.len() < 4 {
            continue;
        }
        let x = chars[0];
        let y = chars[1];
        let mut path: String = chars[3..].iter().collect::<String>().trim().to_string();
        if let Some(idx) = path.rfind(" -> ") {
            path = path[idx + 4..].trim().to_string();
        }
        if path.starts_with('"') && path.ends_with('"') && path.len() >= 2 {
            let unquoted: Option<String> = serde_json::from_str(&path).ok();
            path = unquoted.unwrap_or_else(|| path[1..path.len() - 1].to_string());
        }
        let untracked = x == '?' && y == '?';
        let status = if untracked {
            "?".to_string()
        } else if x == '!' && y == '!' {
            "!".to_string()
        } else if y != ' ' {
            y.to_string()
        } else {
            x.to_string()
        };
        let staged = !untracked && x != ' ' && x != '?' && x != '!';
        result.files.push(GitFileStatus {
            path,
            status,
            staged,
            untracked,
        });
    }
    result
}

fn find_after(text: &str, needle: &str) -> Option<String> {
    let idx = text.find(needle)? + needle.len();
    let digits: String = text[idx..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        Some(digits)
    }
}

pub fn mime_for(path: &str) -> &'static str {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "txt" => "text/plain; charset=utf-8",
        "md" => "text/markdown; charset=utf-8",
        "webmanifest" => "application/manifest+json",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

pub fn is_image_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".avif"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

pub fn is_probably_binary(buf: &[u8]) -> bool {
    let n = buf.len().min(8192);
    buf[..n].contains(&0)
}

pub fn language_for(path: &str) -> String {
    let p = Path::new(path);
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if p.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("dockerfile"))
        .unwrap_or(false)
    {
        return "Dockerfile".into();
    }
    let lang = match ext.as_str() {
        "ts" => "TypeScript",
        "tsx" => "TSX",
        "js" => "JavaScript",
        "jsx" => "JSX",
        "mjs" | "cjs" => "JavaScript",
        "json" => "JSON",
        "md" => "Markdown",
        "mdx" => "MDX",
        "css" => "CSS",
        "scss" => "SCSS",
        "html" => "HTML",
        "vue" => "Vue",
        "svelte" => "Svelte",
        "py" => "Python",
        "rs" => "Rust",
        "go" => "Go",
        "zig" => "Zig",
        "c" | "h" => "C",
        "cpp" | "hpp" => "C++",
        "java" => "Java",
        "kt" => "Kotlin",
        "rb" => "Ruby",
        "php" => "PHP",
        "sh" | "bash" | "zsh" => "Shell",
        "fish" => "Fish",
        "yml" | "yaml" => "YAML",
        "toml" => "TOML",
        "xml" => "XML",
        "sql" => "SQL",
        "lua" => "Lua",
        "swift" => "Swift",
        "dart" => "Dart",
        "nix" => "Nix",
        "dockerfile" => "Dockerfile",
        _ => {
            if ext.is_empty() {
                return "Text".into();
            }
            return ext.to_ascii_uppercase();
        }
    };
    lang.to_string()
}

#[derive(Debug, Clone)]
pub struct CommandResult {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    #[allow(dead_code)]
    pub timed_out: bool,
}

pub fn run_cmd(
    argv: &[String],
    cwd: Option<&Path>,
    timeout_ms: u64,
    stdin: Option<&str>,
) -> CommandResult {
    let Some((program, args)) = argv.split_first() else {
        return CommandResult {
            code: 127,
            stdout: String::new(),
            stderr: "Empty command".into(),
            timed_out: false,
        };
    };
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            return CommandResult {
                code: 127,
                stdout: String::new(),
                stderr: err.to_string(),
                timed_out: false,
            };
        }
    };
    if let Some(text) = stdin {
        if let Some(mut sink) = child.stdin.take() {
            let _ = sink.write_all(text.as_bytes());
        }
    }
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle = thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut out);
        }
        out
    });
    let stderr_handle = thread::spawn(move || {
        let mut err = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut err);
        }
        err
    });
    let wait_timeout = timeout_ms.max(100);
    let started = std::time::Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if started.elapsed() >= Duration::from_millis(wait_timeout) {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().ok();
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(_) => break None,
        }
    };
    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    let code = status.and_then(|s| s.code()).unwrap_or(0);
    CommandResult {
        code,
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
        timed_out,
    }
}

pub fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(n) = chars.next() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// Parse JSON even when a CLI prints progress lines before the payload.
pub fn parse_json_loose(text: &str) -> Option<Value> {
    let clean = strip_ansi(text);
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Some(v);
    }
    let bytes = clean.as_bytes();
    let mut starts = Vec::new();
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'{' || *b == b'[' {
            starts.push(i);
        }
    }
    for &idx in starts.iter().rev() {
        if let Ok(v) = serde_json::from_str::<Value>(&clean[idx..]) {
            return Some(v);
        }
    }
    None
}

struct ActiveChunks {
    chunk_id: String,
    count: i64,
    byte_length: i64,
    parts: Vec<Vec<u8>>,
    next: i64,
}

pub struct ChunkAssembler {
    active: Option<ActiveChunks>,
    max_bytes: usize,
}

impl ChunkAssembler {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            active: None,
            max_bytes,
        }
    }

    pub fn push(&mut self, frame: &Value) -> Result<Option<Value>, String> {
        let Some(obj) = frame.as_object() else {
            self.active = None;
            return Err("Malformed rpc_chunk frame".into());
        };
        let chunk_id = obj.get("chunkId").and_then(Value::as_str);
        let index = obj.get("index").and_then(Value::as_i64);
        let count = obj.get("count").and_then(Value::as_i64);
        let byte_length = obj.get("byteLength").and_then(Value::as_i64);
        let data = obj.get("data").and_then(Value::as_str);
        let (Some(chunk_id), Some(index), Some(count), Some(byte_length), Some(data)) =
            (chunk_id, index, count, byte_length, data)
        else {
            self.active = None;
            return Err("Malformed rpc_chunk frame".into());
        };
        if count < 1 || index < 0 || index >= count || byte_length < 0 {
            self.active = None;
            return Err("Malformed rpc_chunk frame".into());
        }
        if byte_length as usize > self.max_bytes {
            self.active = None;
            return Err("rpc_chunk sequence exceeds reassembly limit".into());
        }
        if self.active.is_none() {
            if index != 0 {
                return Err("rpc_chunk sequence does not start at index 0".into());
            }
            self.active = Some(ActiveChunks {
                chunk_id: chunk_id.to_string(),
                count,
                byte_length,
                parts: Vec::new(),
                next: 0,
            });
        }
        let active = self.active.as_mut().unwrap();
        if active.chunk_id != chunk_id || active.count != count || active.byte_length != byte_length {
            self.active = None;
            return Err("Interleaved rpc_chunk sequences".into());
        }
        if index != active.next {
            self.active = None;
            return Err("Out-of-order rpc_chunk sequence".into());
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "Malformed rpc_chunk data".to_string())?;
        active.parts.push(decoded);
        active.next += 1;
        if active.next < active.count {
            return Ok(None);
        }
        let done = self.active.take().unwrap();
        let mut raw = Vec::new();
        for part in done.parts {
            raw.extend(part);
        }
        if raw.len() as i64 != done.byte_length {
            return Err("rpc_chunk byteLength mismatch".into());
        }
        let text = String::from_utf8(raw).map_err(|_| "rpc_chunk payload is not UTF-8".to_string())?;
        let value: Value =
            serde_json::from_str(&text).map_err(|e| format!("rpc_chunk payload is invalid JSON: {e}"))?;
        Ok(Some(value))
    }
}

pub fn list_files_recursive(root: &Path, limit: usize) -> Vec<String> {
    let mut results = Vec::new();
    fn walk(root: &Path, dir: &Path, limit: usize, results: &mut Vec<String>) {
        if results.len() >= limit {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut items: Vec<_> = entries.flatten().collect();
        items.sort_by_key(|e| e.file_name());
        for entry in items {
            if results.len() >= limit {
                return;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            let file_type = entry.file_type().ok();
            let is_dir = file_type.map(|t| t.is_dir()).unwrap_or(false);
            if name.starts_with('.') && name != ".omp" && is_dir {
                continue;
            }
            if is_dir {
                if SKIP_DIRS.contains(&name.as_str()) {
                    continue;
                }
                walk(root, &path, limit, results);
            } else if file_type.map(|t| t.is_file()).unwrap_or(false) {
                results.push(to_workspace_relative(root, &path));
            }
        }
    }
    walk(root, root, limit, &mut results);
    results.sort();
    results
}

pub fn get_agent_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("PI_CODING_AGENT_DIR") {
        if !dir.is_empty() {
            return expand_home(&dir);
        }
    }
    let profile = std::env::var("OMP_PROFILE")
        .ok()
        .or_else(|| std::env::var("PI_PROFILE").ok())
        .unwrap_or_default();
    let trimmed = profile.trim();
    if !trimmed.is_empty() && trimmed != "default" {
        return home_dir().join(".omp").join("profiles").join(trimmed).join("agent");
    }
    home_dir().join(".omp").join("agent")
}

pub fn get_state_file() -> PathBuf {
    let base = std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".config"));
    base.join("omp-studio").join("state.json")
}

pub fn read_studio_state() -> Map<String, Value> {
    let Ok(raw) = fs::read_to_string(get_state_file()) else {
        return Map::new();
    };
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

pub fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub fn format_iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let mut month = mp + if mp < 10 { 3 } else { -9 };
    if month <= 2 {
        year += 1;
    }
    if month < 1 {
        month += 12;
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, month, day, hour, minute, second, millis
    )
}

pub fn now_iso() -> String {
    format_iso(now_millis() as i64)
}

pub fn mtime_iso(meta: &fs::Metadata) -> String {
    let ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    format_iso(ms)
}

pub fn write_studio_state(patch: Map<String, Value>) {
    let mut current = read_studio_state();
    for (k, v) in patch {
        current.insert(k, v);
    }
    current.insert("updatedAt".into(), Value::String(now_iso()));
    let file = get_state_file();
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(text) = serde_json::to_string_pretty(&Value::Object(current)) {
        let _ = fs::write(file, format!("{text}\n"));
    }
}

pub fn file_exists(path: &Path) -> bool {
    path.exists()
}

pub fn read_file_slice(path: &Path, max_bytes: usize) -> Option<Vec<u8>> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = vec![0u8; max_bytes];
    let mut total = 0;
    loop {
        match file.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                if total >= max_bytes {
                    break;
                }
            }
            Err(_) => return None,
        }
    }
    buf.truncate(total);
    Some(buf)
}

pub fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).collect()
}

pub fn parse_frontmatter(text: &str) -> (Option<String>, Option<String>) {
    if !text.starts_with("---") {
        return (None, None);
    }
    let Some(end) = text[3..].find("\n---").map(|i| i + 3) else {
        return (None, None);
    };
    let head = &text[3..end];
    let mut buckets: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut current_key: Option<String> = None;
    for line in head.split('\n') {
        let trimmed = line.trim();
        if let Some(colon) = line.find(':') {
            let key = &line[..colon];
            if !key.is_empty()
                && key
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                let rest = line[colon + 1..].trim();
                buckets.insert(key.to_string(), vec![rest.to_string()]);
                current_key = Some(key.to_string());
                continue;
            }
        }
        if let Some(key) = &current_key {
            if line.starts_with(char::is_whitespace) {
                buckets.entry(key.clone()).or_default().push(trimmed.to_string());
            }
        }
    }
    let clean = |key: &str| -> Option<String> {
        let raw = buckets.get(key)?;
        let joined = raw.join(" ");
        let trimmed = joined.trim();
        let mut s = trimmed
            .strip_prefix('>')
            .or_else(|| trimmed.strip_prefix('|'))
            .unwrap_or(trimmed)
            .trim()
            .to_string();
        if (s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')) {
            if s.len() >= 2 {
                s = s[1..s.len() - 1].to_string();
            }
        }
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    };
    (clean("name"), clean("description"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_inside_rejects_escapes() {
        let root = Path::new("/tmp/project");
        assert_eq!(
            resolve_inside(root, "src/index.ts").unwrap(),
            PathBuf::from("/tmp/project/src/index.ts")
        );
        assert_eq!(
            resolve_inside(root, "./a/../b.txt").unwrap(),
            PathBuf::from("/tmp/project/b.txt")
        );
        assert!(resolve_inside(root, "../secret.txt").is_err());
        assert_eq!(
            resolve_inside(root, "/etc/passwd").unwrap(),
            PathBuf::from("/tmp/project/etc/passwd")
        );
        assert!(resolve_inside(root, "a/../../secret").is_err());
        assert!(resolve_inside(root, "bad\0path").is_err());
    }

    #[test]
    fn parses_session_head_and_snippet() {
        let title_line = serde_json::json!({
            "type": "title",
            "v": 1,
            "title": "\u{F0A07} GUI: Build studio",
            "source": "auto"
        });
        let header_line = serde_json::json!({
            "type": "session",
            "version": 3,
            "id": "019c-test",
            "cwd": "/tmp/demo",
            "timestamp": "2026-12-28T10:00:00.000Z"
        });
        let text = format!("{title_line}\n{header_line}\n");
        let head = parse_session_head(text.as_bytes());
        assert_eq!(head.title.as_deref(), Some("GUI: Build studio"));
        assert_eq!(head.id.as_deref(), Some("019c-test"));
        assert_eq!(head.cwd.as_deref(), Some("/tmp/demo"));
        assert_eq!(head.version, Some(3.0));
        assert_eq!(clean_title("  \u{E000} Hello   world  "), "Hello world");
        let line = serde_json::json!({
            "type": "message",
            "message": {"role": "user", "content": [{"type": "text", "text": "Fix the failing build please"}]}
        })
        .to_string();
        assert_eq!(first_user_snippet(line.as_bytes(), 12), "Fix the fai…");
    }

    #[test]
    fn parses_git_porcelain() {
        let parsed = parse_porcelain_status(&[
            "## main...origin/main [ahead 2, behind 1]",
            " M src/server.ts",
            "M  README.md",
            "?? notes/todo.md",
            "R  old.ts -> new.ts",
        ]
        .join("\n"));
        assert_eq!(parsed.branch.as_deref(), Some("main"));
        assert_eq!(parsed.upstream.as_deref(), Some("origin/main"));
        assert_eq!(parsed.ahead, 2);
        assert_eq!(parsed.behind, 1);
        assert_eq!(parsed.files[0].path, "src/server.ts");
        assert_eq!(parsed.files[0].status, "M");
        assert!(!parsed.files[0].staged);
        assert!(parsed.files[1].staged);
        assert!(parsed.files[2].untracked);
        assert_eq!(parsed.files[3].path, "new.ts");
    }

    #[test]
    fn assembles_chunks() {
        let logical = serde_json::json!({"type":"response","id":"req","success":true,"data":{"text":"x".repeat(3000)}});
        let bytes = logical.to_string().into_bytes();
        let count = 3usize;
        let size = (bytes.len() + count - 1) / count;
        let mut assembler = ChunkAssembler::new(64 * 1024 * 1024);
        let mut result = None;
        for i in 0..count {
            let start = i * size;
            let end = ((i + 1) * size).min(bytes.len());
            let slice = &bytes[start..end];
            let frame = serde_json::json!({
                "type": "rpc_chunk",
                "chunkId": "rpc-1",
                "index": i,
                "count": count,
                "byteLength": bytes.len(),
                "data": base64::engine::general_purpose::STANDARD.encode(slice)
            });
            result = assembler.push(&frame).unwrap();
            if i < count - 1 {
                assert!(result.is_none());
            }
        }
        assert_eq!(result.unwrap(), logical);
    }

    #[test]
    fn rejects_out_of_order_chunks() {
        let mut assembler = ChunkAssembler::new(1024);
        let frame = serde_json::json!({
            "type": "rpc_chunk",
            "chunkId": "rpc-1",
            "index": 1,
            "count": 2,
            "byteLength": 10,
            "data": "e30="
        });
        assert!(assembler.push(&frame).unwrap_err().contains("index 0"));
    }

    #[test]
    fn loose_json_skips_progress_lines() {
        let parsed = parse_json_loose(
            "Syncing session files...\nSynced 2 new entries\n\n{\"overall\":{\"totalRequests\":42}}\n",
        )
        .unwrap();
        assert_eq!(parsed["overall"]["totalRequests"], 42);
    }
}
