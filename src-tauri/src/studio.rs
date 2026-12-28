use base64::Engine;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

use crate::bridge::{Bridge, Status};
use crate::helpers::*;

pub struct Studio {
    pub app: AppHandle,
    pub bridge: Bridge,
    pub status: Status,
    pub omp_bin: String,
    pub agent_dir: PathBuf,
    pub sessions_root: PathBuf,
    pub cwd: Mutex<PathBuf>,
    cache: Mutex<HashMap<String, (Instant, Value)>>,
    omp_version: Mutex<Option<Option<String>>>,
    config_path: Mutex<Option<String>>,
    api_lock: Mutex<()>,
}

impl Studio {
    pub fn new(app: AppHandle, initial_cwd: PathBuf) -> Arc<Self> {
        let omp_bin = std::env::var("OMP_BIN")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "omp".to_string());
        let agent_dir = get_agent_dir();
        let sessions_root = agent_dir.join("sessions");
        let status = Status::default();
        let bridge = Bridge::new(app.clone(), omp_bin.clone(), status.clone());
        Arc::new(Self {
            app,
            bridge,
            status,
            omp_bin,
            agent_dir,
            sessions_root,
            cwd: Mutex::new(initial_cwd),
            cache: Mutex::new(HashMap::new()),
            omp_version: Mutex::new(None),
            config_path: Mutex::new(None),
            api_lock: Mutex::new(()),
        })
    }

    fn emit(&self, frame: Value) {
        let _ = self.app.emit("studio-frame", frame);
    }

    fn cached(&self, key: &str, ttl: Duration) -> Option<Value> {
        let cache = self.cache.lock().unwrap();
        cache.get(key).and_then(|(at, value)| {
            if at.elapsed() < ttl {
                Some(value.clone())
            } else {
                None
            }
        })
    }

    fn set_cache(&self, key: &str, value: Value) {
        self.cache
            .lock()
            .unwrap()
            .insert(key.to_string(), (Instant::now(), value));
    }

    fn drop_cache(&self, key: &str) {
        self.cache.lock().unwrap().remove(key);
    }

    fn current_cwd(&self) -> PathBuf {
        self.cwd.lock().unwrap().clone()
    }

    fn run_omp(&self, args: &[&str], cwd: &Path, timeout_ms: u64) -> CommandResult {
        let mut argv = vec![self.omp_bin.clone()];
        argv.extend(args.iter().map(|s| s.to_string()));
        run_cmd(&argv, Some(cwd), timeout_ms, None)
    }

    fn get_omp_version(&self) -> Option<String> {
        if let Some(cached) = self.omp_version.lock().unwrap().clone() {
            return cached;
        }
        let result = run_cmd(
            &[self.omp_bin.clone(), "--version".to_string()],
            None,
            8000,
            None,
        );
        let value = if result.code == 0 {
            let line = result.stdout.trim().lines().next().unwrap_or("").to_string();
            let stripped = if line.to_ascii_lowercase().starts_with("omp ") {
                line[4..].trim().to_string()
            } else {
                line.clone()
            };
            if !stripped.is_empty() {
                Some(stripped)
            } else if !line.is_empty() {
                Some(line)
            } else {
                None
            }
        } else {
            None
        };
        *self.omp_version.lock().unwrap() = Some(value.clone());
        value
    }

    fn get_config_path(&self) -> String {
        if let Some(cached) = self.config_path.lock().unwrap().clone() {
            return cached;
        }
        let cwd = self.current_cwd();
        let result = self.run_omp(&["config", "path"], &cwd, 8000);
        let value = if result.code == 0 && !result.stdout.trim().is_empty() {
            result
                .stdout
                .trim()
                .lines()
                .next()
                .unwrap_or("")
                .to_string()
        } else {
            self.agent_dir.to_string_lossy().to_string()
        };
        *self.config_path.lock().unwrap() = Some(value.clone());
        value
    }

    fn bootstrap(&self) -> Value {
        let version = self.get_omp_version();
        let cwd = self.current_cwd();
        json!({
            "app": {
                "name": APP_NAME,
                "version": APP_VERSION,
                "unofficial": true,
                "notice": UNOFFICIAL_NOTICE,
                "creator": CREATOR_NAME,
                "creatorUrl": CREATOR_URL,
                "license": "Apache-2.0"
            },
            "omp": {
                "available": version.is_some(),
                "version": version,
                "bin": self.omp_bin
            },
            "cwd": cwd.to_string_lossy(),
            "agentDir": self.agent_dir.to_string_lossy(),
            "configPath": self.get_config_path(),
            "sessionsRoot": self.sessions_root.to_string_lossy(),
            "platform": std::env::consts::OS,
            "host": "tauri",
            "pid": std::process::id(),
        })
    }

    fn list_sessions(&self) -> Vec<Value> {
        let mut sessions = Vec::new();
        let Ok(buckets) = fs::read_dir(&self.sessions_root) else {
            return sessions;
        };
        for bucket in buckets.flatten() {
            if !bucket.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let bucket_path = bucket.path();
            let Ok(entries) = fs::read_dir(&bucket_path) else {
                continue;
            };
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !entry.file_type().map(|t| t.is_file()).unwrap_or(false)
                    || !name.ends_with(".jsonl")
                {
                    continue;
                }
                let path = entry.path();
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                let Some(head_buf) = read_file_slice(&path, 8192) else {
                    continue;
                };
                let head = parse_session_head(&head_buf);
                let Some(id) = head.id.clone() else {
                    continue;
                };
                let mut title = head.title.clone().unwrap_or_default();
                if title.is_empty() {
                    if let Some(more) = read_file_slice(&path, 262144) {
                        title = first_user_snippet(&more, 80);
                    }
                }
                let cwd = head.cwd.clone().unwrap_or_default();
                let project = project_name(&cwd);
                let updated = mtime_iso(&meta);
                sessions.push(json!({
                    "path": path.to_string_lossy(),
                    "id": id,
                    "title": if title.is_empty() { "Untitled session".to_string() } else { title },
                    "cwd": cwd,
                    "project": project,
                    "createdAt": head.timestamp.unwrap_or_else(|| updated.clone()),
                    "updatedAt": updated,
                    "size": meta.len(),
                }));
            }
        }
        sessions.sort_by(|a, b| {
            let ua = a["updatedAt"].as_str().unwrap_or("");
            let ub = b["updatedAt"].as_str().unwrap_or("");
            ub.cmp(ua)
        });
        sessions.truncate(300);
        sessions
    }

    fn get_session_by_path(&self, session_path: &str) -> Result<Option<Value>, String> {
        let resolved = resolve_path(session_path);
        let root = resolve_path(&self.sessions_root);
        if !is_inside(&root, &resolved) {
            return Err("Session path is outside the OMP sessions directory".into());
        }
        let sessions = self.list_sessions();
        for session in sessions {
            let p = session["path"].as_str().unwrap_or("");
            if resolve_path(p) == resolved {
                return Ok(Some(session));
            }
        }
        if !file_exists(&resolved) {
            return Ok(None);
        }
        let Ok(meta) = fs::metadata(&resolved) else {
            return Ok(None);
        };
        let Some(head_buf) = read_file_slice(&resolved, 8192) else {
            return Ok(None);
        };
        let head = parse_session_head(&head_buf);
        let Some(id) = head.id.clone() else {
            return Ok(None);
        };
        let mut title = head.title.clone().unwrap_or_default();
        if title.is_empty() {
            if let Some(more) = read_file_slice(&resolved, 262144) {
                title = first_user_snippet(&more, 80);
            }
        }
        let cwd = head.cwd.clone().unwrap_or_default();
        let updated = mtime_iso(&meta);
        Ok(Some(json!({
            "path": resolved.to_string_lossy(),
            "id": id,
            "title": if title.is_empty() { "Untitled session".to_string() } else { title },
            "cwd": cwd,
            "project": project_name(&cwd),
            "createdAt": head.timestamp.unwrap_or_else(|| updated.clone()),
            "updatedAt": updated,
            "size": meta.len(),
        })))
    }

    fn get_config(&self) -> Result<Value, String> {
        if let Some(v) = self.cached("config", Duration::from_millis(5000)) {
            return Ok(v);
        }
        let cwd = self.current_cwd();
        let result = self.run_omp(&["config", "list", "--json"], &cwd, 20000);
        let parsed = parse_json_loose(&result.stdout);
        match parsed {
            Some(v) if result.code == 0 && is_record(&v) => {
                self.set_cache("config", v.clone());
                Ok(v)
            }
            _ => Err(non_empty(&result.stderr)
                .or_else(|| non_empty(&result.stdout))
                .unwrap_or_else(|| "Could not read OMP settings".into())),
        }
    }

    fn get_skills(&self) -> Vec<Value> {
        if let Some(v) = self.cached("skills", Duration::from_millis(20000)) {
            if let Some(arr) = v.as_array() {
                return arr.clone();
            }
        }
        let cwd = self.current_cwd();
        let result = self.run_omp(&["skill", "list", "--json"], &cwd, 20000);
        let parsed = parse_json_loose(&result.stdout);
        let rows = parsed
            .as_ref()
            .and_then(|p| p.get("skills"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut skills = Vec::new();
        for raw in rows {
            if !is_record(&raw) {
                continue;
            }
            let file_path = raw
                .get("filePath")
                .and_then(Value::as_str)
                .or_else(|| raw.get("baseDir").and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
            let mut content = String::new();
            if file_path.ends_with(".md") {
                if let Ok(text) = fs::read_to_string(&file_path) {
                    let count = text.chars().count();
                    content = if count > 24000 {
                        format!("{}\n…", truncate_chars(&text, 24000))
                    } else {
                        text
                    };
                }
            }
            skills.push(json!({
                "name": raw.get("name").and_then(Value::as_str).unwrap_or("unnamed"),
                "description": raw.get("description").and_then(Value::as_str).unwrap_or(""),
                "filePath": file_path,
                "baseDir": raw.get("baseDir").and_then(Value::as_str).unwrap_or(""),
                "source": raw.get("source").and_then(Value::as_str).unwrap_or(""),
                "content": content,
            }));
        }
        skills.sort_by(|a, b| {
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        });
        let value = Value::Array(skills.clone());
        self.set_cache("skills", value);
        skills
    }

    fn read_markdown_dir(&self, dir: &Path, scope: &str, limit: usize, out: &mut Vec<Value>) {
        if out.len() >= limit {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut items: Vec<_> = entries.flatten().collect();
        items.sort_by_key(|e| e.file_name());
        for entry in items {
            if out.len() >= limit {
                break;
            }
            let full = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_dir() {
                self.read_markdown_dir(&full, scope, limit, out);
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();
            if !(lower.ends_with(".md") || lower.ends_with(".mdc")) {
                continue;
            }
            let Ok(bytes) = fs::read(&full) else {
                continue;
            };
            let text = String::from_utf8_lossy(&bytes).to_string();
            let content = if text.chars().count() > 16000 {
                format!("{}\n…", truncate_chars(&text, 16000))
            } else {
                text.clone()
            };
            let (meta_name, meta_desc) = parse_frontmatter(&content);
            let default_name = if lower.ends_with(".mdc") {
                &name[..name.len() - 4]
            } else {
                &name[..name.len() - 3]
            };
            out.push(json!({
                "name": meta_name.unwrap_or_else(|| default_name.to_string()),
                "description": meta_desc.unwrap_or_default(),
                "path": full.to_string_lossy(),
                "scope": scope,
                "content": content,
            }));
        }
    }

    fn read_mcp_config(&self) -> Value {
        let cwd = self.current_cwd();
        let files = [
            (self.agent_dir.join(".mcp.json"), "user"),
            (self.agent_dir.join("mcp.json"), "user"),
            (cwd.join(".mcp.json"), "project"),
            (cwd.join("mcp.json"), "project"),
            (cwd.join(".omp").join(".mcp.json"), "project"),
            (cwd.join(".omp").join("mcp.json"), "project"),
        ];
        let mut merged: BTreeMap<String, Value> = BTreeMap::new();
        let mut disabled = Vec::new();
        let mut enabled = Vec::new();
        let mut warnings = Vec::new();
        for (path, scope) in files {
            if !file_exists(&path) {
                continue;
            }
            let parsed: Value = match fs::read_to_string(&path)
                .map_err(|e| e.to_string())
                .and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
            {
                Ok(v) => v,
                Err(err) => {
                    warnings.push(format!("{}: {err}", path.to_string_lossy()));
                    continue;
                }
            };
            if !is_record(&parsed) {
                continue;
            }
            if let Some(arr) = parsed.get("disabledServers").and_then(Value::as_array) {
                for name in arr {
                    if let Some(s) = name.as_str() {
                        if !disabled.contains(&s.to_string()) {
                            disabled.push(s.to_string());
                        }
                    }
                }
            }
            if let Some(arr) = parsed.get("enabledServers").and_then(Value::as_array) {
                for name in arr {
                    if let Some(s) = name.as_str() {
                        if !enabled.contains(&s.to_string()) {
                            enabled.push(s.to_string());
                        }
                    }
                }
            }
            let Some(servers) = parsed.get("mcpServers").and_then(Value::as_object) else {
                continue;
            };
            for (name, raw) in servers {
                if !is_record(raw) {
                    continue;
                }
                let transport_type = raw
                    .get("type")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        if raw.get("url").and_then(Value::as_str).is_some() {
                            "http".into()
                        } else {
                            "stdio".into()
                        }
                    });
                let args: Vec<String> = raw
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let is_enabled = !disabled.contains(name)
                    && !(raw.get("enabled").and_then(Value::as_bool) == Some(false)
                        && !enabled.contains(name));
                merged.insert(
                    name.clone(),
                    json!({
                        "name": name,
                        "scope": scope,
                        "sourcePath": path.to_string_lossy(),
                        "type": transport_type,
                        "command": raw.get("command").and_then(Value::as_str).unwrap_or(""),
                        "args": args,
                        "url": raw.get("url").and_then(Value::as_str).unwrap_or(""),
                        "enabled": is_enabled,
                    }),
                );
            }
        }
        json!({
            "servers": merged.into_values().collect::<Vec<_>>(),
            "disabled": disabled,
            "enabled": enabled,
            "warnings": warnings,
        })
    }

    fn get_extensions(&self) -> Value {
        if let Some(v) = self.cached("extensions", Duration::from_millis(15000)) {
            return v;
        }
        let cwd = self.current_cwd();
        let mut warnings: Vec<String> = Vec::new();
        let mut plugins = json!({"npm": [], "marketplace": []});
        let plugin_result = self.run_omp(&["plugin", "list", "--json"], &cwd, 20000);
        let plugin_parsed = parse_json_loose(&plugin_result.stdout);
        if let Some(p) = plugin_parsed {
            if is_record(&p) {
                plugins = json!({
                    "npm": p.get("npm").and_then(Value::as_array).cloned().unwrap_or_default(),
                    "marketplace": p.get("marketplace").and_then(Value::as_array).cloned().unwrap_or_default(),
                });
            } else if !plugin_result.stderr.trim().is_empty() {
                warnings.push(truncate_chars(plugin_result.stderr.trim(), 400));
            }
        } else if !plugin_result.stderr.trim().is_empty() {
            warnings.push(truncate_chars(plugin_result.stderr.trim(), 400));
        }

        let mcp = self.read_mcp_config();
        if let Some(ws) = mcp.get("warnings").and_then(Value::as_array) {
            for w in ws {
                if let Some(s) = w.as_str() {
                    warnings.push(s.to_string());
                }
            }
        }

        let mut rules = Vec::new();
        self.read_markdown_dir(&self.agent_dir.join("rules"), "user", 120, &mut rules);
        self.read_markdown_dir(&cwd.join(".omp").join("rules"), "project", 120, &mut rules);
        for (file, scope) in [
            (cwd.join(".omp").join("RULES.md"), "project"),
            (self.agent_dir.join("RULES.md"), "user"),
        ] {
            if !file_exists(&file) {
                continue;
            }
            if let Ok(text) = fs::read_to_string(&file) {
                let (meta_name, meta_desc) = parse_frontmatter(&text);
                let content = if text.chars().count() > 16000 {
                    format!("{}\n…", truncate_chars(&text, 16000))
                } else {
                    text
                };
                rules.push(json!({
                    "name": meta_name.unwrap_or_else(|| "RULES".into()),
                    "description": meta_desc.unwrap_or_default(),
                    "path": file.to_string_lossy(),
                    "scope": scope,
                    "content": content,
                }));
            }
        }

        let mut agents = Vec::new();
        self.read_markdown_dir(&self.agent_dir.join("agents"), "user", 120, &mut agents);
        self.read_markdown_dir(&cwd.join(".omp").join("agents"), "project", 120, &mut agents);

        let value = json!({
            "plugins": plugins,
            "mcp": mcp.get("servers").cloned().unwrap_or_else(|| json!([])),
            "mcpDisabled": mcp.get("disabled").cloned().unwrap_or_else(|| json!([])),
            "rules": rules,
            "agents": agents,
            "warnings": warnings,
        });
        self.set_cache("extensions", value.clone());
        value
    }

    fn get_stats(&self, force: bool) -> Value {
        if force {
            self.drop_cache("stats");
        }
        if let Some(v) = self.cached("stats", Duration::from_millis(30000)) {
            return json!({"ok": true, "stats": v});
        }
        let cwd = self.current_cwd();
        let result = self.run_omp(&["stats", "--json"], &cwd, 30000);
        match parse_json_loose(&result.stdout) {
            Some(v) if is_record(&v) => {
                self.set_cache("stats", v.clone());
                json!({"ok": true, "stats": v})
            }
            _ => {
                let error = non_empty(&truncate_chars(result.stderr.trim(), 600))
                    .or_else(|| non_empty(&truncate_chars(result.stdout.trim(), 400)))
                    .unwrap_or_else(|| "No usage stats returned".into());
                json!({"ok": false, "error": error})
            }
        }
    }

    fn get_usage(&self, force: bool) -> Value {
        if force {
            self.drop_cache("usage");
        }
        if let Some(v) = self.cached("usage", Duration::from_millis(60000)) {
            return json!({"ok": true, "usage": v});
        }
        let cwd = self.current_cwd();
        let result = self.run_omp(&["usage", "--json", "--redact"], &cwd, 30000);
        let parsed = parse_json_loose(&result.stdout);
        match parsed {
            Some(v) if result.code == 0 => {
                self.set_cache("usage", v.clone());
                json!({"ok": true, "usage": v})
            }
            _ => {
                let error = non_empty(&truncate_chars(result.stderr.trim(), 600))
                    .or_else(|| non_empty(&truncate_chars(result.stdout.trim(), 400)))
                    .unwrap_or_else(|| "No provider usage returned".into());
                json!({"ok": false, "error": error})
            }
        }
    }

    fn get_workspace_files(&self, cwd: &Path) -> Vec<String> {
        let key = format!("files:{}", cwd.to_string_lossy());
        if let Some(v) = self.cached(&key, Duration::from_millis(10000)) {
            if let Some(arr) = v.as_array() {
                return arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect();
            }
        }
        let argv: Vec<String> = [
            "rg",
            "--files",
            "--hidden",
            "--glob",
            "!.git",
            "--glob",
            "!node_modules",
            "--glob",
            "!dist",
            "--glob",
            "!build",
            "--glob",
            "!.zig-cache",
            "--glob",
            "!target",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let rg = run_cmd(&argv, Some(cwd), 8000, None);
        let files: Vec<String> = if rg.code == 0 || !rg.stdout.trim().is_empty() {
            rg.stdout
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .take(4000)
                .map(str::to_string)
                .collect()
        } else {
            list_files_recursive(cwd, 2000)
        };
        self.set_cache(
            &key,
            Value::Array(files.iter().map(|s| Value::String(s.clone())).collect()),
        );
        files
    }

    fn get_git_info(&self) -> Result<Value, String> {
        let cwd = self.current_cwd();
        let inside = run_cmd(
            &["git".into(), "rev-parse".into(), "--is-inside-work-tree".into()],
            Some(&cwd),
            5000,
            None,
        );
        if inside.code != 0 || inside.stdout.trim() != "true" {
            return Ok(json!({"repo": false, "cwd": cwd.to_string_lossy()}));
        }
        let status_res = run_cmd(
            &[
                "git".into(),
                "status".into(),
                "--porcelain=v1".into(),
                "-b".into(),
            ],
            Some(&cwd),
            8000,
            None,
        );
        let diff_res = run_cmd(
            &[
                "git".into(),
                "diff".into(),
                "--no-color".into(),
                "--no-ext-diff".into(),
            ],
            Some(&cwd),
            8000,
            None,
        );
        let staged_res = run_cmd(
            &[
                "git".into(),
                "diff".into(),
                "--cached".into(),
                "--no-color".into(),
                "--no-ext-diff".into(),
            ],
            Some(&cwd),
            8000,
            None,
        );
        let name_res = run_cmd(
            &[
                "git".into(),
                "rev-parse".into(),
                "--show-toplevel".into(),
            ],
            Some(&cwd),
            5000,
            None,
        );
        let summary = parse_porcelain_status(&status_res.stdout);
        let mut diff = String::new();
        if !staged_res.stdout.trim().is_empty() {
            diff.push_str("# Staged changes\n");
            diff.push_str(&strip_ansi(&staged_res.stdout));
        }
        if !diff_res.stdout.trim().is_empty() {
            if !diff.is_empty() {
                diff.push('\n');
            }
            diff.push_str("# Unstaged changes\n");
            diff.push_str(&strip_ansi(&diff_res.stdout));
        }
        if diff.chars().count() > 400000 {
            diff = format!("{}\n… diff truncated", truncate_chars(&diff, 400000));
        }
        let root = if name_res.stdout.trim().is_empty() {
            cwd.to_string_lossy().to_string()
        } else {
            name_res.stdout.trim().to_string()
        };
        Ok(json!({
            "repo": true,
            "cwd": cwd.to_string_lossy(),
            "root": root,
            "branch": summary.branch,
            "upstream": summary.upstream,
            "ahead": summary.ahead,
            "behind": summary.behind,
            "files": summary.files,
            "diff": diff,
        }))
    }

    fn workspace_tree(&self, rel: &str) -> Result<Value, String> {
        let cwd = self.current_cwd();
        let dir = resolve_inside(&cwd, rel)?;
        let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
        let mut rows: Vec<Value> = Vec::new();
        for entry in entries.flatten().take(1000) {
            let name = entry.file_name().to_string_lossy().to_string();
            if SKIP_TREE.contains(&name.as_str()) {
                continue;
            }
            let full = entry.path();
            let entry_path = to_workspace_relative(&cwd, &full);
            let ft = entry.file_type().ok();
            let kind = if ft.map(|t| t.is_dir()).unwrap_or(false) {
                "dir"
            } else if ft.map(|t| t.is_symlink()).unwrap_or(false) {
                "symlink"
            } else {
                "file"
            };
            let size = if kind == "file" {
                entry.metadata().map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };
            rows.push(json!({
                "name": name,
                "path": entry_path,
                "type": kind,
                "size": size,
            }));
        }
        rows.sort_by(|a, b| {
            let da = if a["type"] == "dir" { 0 } else { 1 };
            let db = if b["type"] == "dir" { 0 } else { 1 };
            if da != db {
                return da.cmp(&db);
            }
            a["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .cmp(&b["name"].as_str().unwrap_or("").to_lowercase())
        });
        Ok(json!({"path": rel, "entries": rows}))
    }

    fn workspace_files_search(&self, query: &str, limit: usize) -> Value {
        let cwd = self.current_cwd();
        let files = self.get_workspace_files(&cwd);
        let query_lower = query.to_lowercase();
        let terms: Vec<&str> = query_lower.split_whitespace().collect();
        let mut matches: Vec<String> = files
            .into_iter()
            .filter(|file| {
                let lower = file.to_lowercase();
                terms.iter().all(|t| lower.contains(t))
            })
            .collect();
        matches.sort_by(|a, b| {
            if !query_lower.is_empty() {
                let ai = a.to_lowercase().rfind(&query_lower);
                let bi = b.to_lowercase().rfind(&query_lower);
                if ai != bi {
                    return bi.cmp(&ai);
                }
            }
            let ad = a.split('/').count();
            let bd = b.split('/').count();
            if ad != bd {
                return ad.cmp(&bd);
            }
            a.len().cmp(&b.len())
        });
        let total = matches.len();
        matches.truncate(limit);
        json!({"files": matches, "total": total})
    }

    fn workspace_file_get(&self, rel: &str) -> Result<Value, String> {
        if rel.is_empty() {
            return Err("Missing file path".into());
        }
        let cwd = self.current_cwd();
        let target = resolve_inside(&cwd, rel)?;
        let info = fs::metadata(&target).map_err(|e| e.to_string())?;
        if !info.is_file() {
            return Err("Not a file".into());
        }
        let mtime = mtime_iso(&info);
        if info.len() > MAX_FILE_BYTES {
            return Ok(json!({
                "kind": "binary",
                "path": rel,
                "size": info.len(),
                "mtime": mtime,
                "reason": "File is larger than 3 MB",
            }));
        }
        let bytes = fs::read(&target).map_err(|e| e.to_string())?;
        if is_image_path(rel) && info.len() <= MAX_IMAGE_BYTES {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            let data_url = format!("data:{};base64,{encoded}", mime_for(rel));
            return Ok(json!({
                "kind": "image",
                "path": rel,
                "size": info.len(),
                "mtime": mtime,
                "dataUrl": data_url,
                "language": language_for(rel),
            }));
        }
        if is_probably_binary(&bytes) {
            return Ok(json!({
                "kind": "binary",
                "path": rel,
                "size": info.len(),
                "mtime": mtime,
                "language": language_for(rel),
                "reason": "Binary file",
            }));
        }
        Ok(json!({
            "kind": "text",
            "path": rel,
            "size": info.len(),
            "mtime": mtime,
            "language": language_for(rel),
            "content": String::from_utf8_lossy(&bytes),
        }))
    }

    fn workspace_file_save(&self, rel: &str, content: &str) -> Result<Value, String> {
        if rel.is_empty() {
            return Err("Missing file path".into());
        }
        let cwd = self.current_cwd();
        let target = resolve_inside(&cwd, rel)?;
        let Some(parent) = target.parent() else {
            return Err("Parent directory does not exist".into());
        };
        if !parent.is_dir() {
            return Err("Parent directory does not exist".into());
        }
        if content.len() > MAX_FILE_BYTES as usize {
            return Err("File is too large to save".into());
        }
        fs::write(&target, content.as_bytes()).map_err(|e| e.to_string())?;
        let info = fs::metadata(&target).map_err(|e| e.to_string())?;
        self.drop_cache(&format!("files:{}", cwd.to_string_lossy()));
        Ok(json!({
            "ok": true,
            "path": rel,
            "size": info.len(),
            "mtime": mtime_iso(&info),
        }))
    }

    fn set_workspace(&self, next_cwd: &str) -> Result<(), String> {
        let resolved = resolve_path(next_cwd);
        if !resolved.is_dir() {
            return Err(format!("Not a directory: {next_cwd}"));
        }
        self.bridge.restart(&resolved)?;
        *self.cwd.lock().unwrap() = resolved.clone();
        let key = format!("files:{}", resolved.to_string_lossy());
        self.drop_cache(&key);
        self.drop_cache("stats");
        self.drop_cache("usage");
        let mut patch = Map::new();
        patch.insert(
            "lastWorkspace".into(),
            Value::String(resolved.to_string_lossy().to_string()),
        );
        write_studio_state(patch);
        Ok(())
    }

    fn open_session(&self, session_path: &str) -> Result<Value, String> {
        let Some(meta) = self.get_session_by_path(session_path)? else {
            return Err("Session file was not found or has no valid OMP header".into());
        };
        let meta_cwd = meta["cwd"].as_str().unwrap_or("").to_string();
        if !meta_cwd.is_empty() {
            let target = resolve_path(&meta_cwd);
            let current = resolve_path(&self.current_cwd());
            if target.is_dir() && target != current {
                self.set_workspace(&meta_cwd)?;
            }
        }
        let response = self.bridge.request(
            json!({
                "type": "switch_session",
                "sessionPath": meta["path"].as_str().unwrap_or(""),
            }),
            60000,
        )?;
        if response.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(response
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Session switch failed")
                .to_string());
        }
        if let Some(data) = response.get("data") {
            if data.get("cancelled").and_then(Value::as_bool) == Some(true) {
                return Err("Session switch was cancelled. The session may be open in another OMP process.".into());
            }
        }
        Ok(meta)
    }

    pub fn ensure_computer_use(&self) {
        let state = read_studio_state();
        if state.get("computerUseDefaulted").and_then(Value::as_bool) == Some(true) {
            return;
        }
        let cwd = self.current_cwd();
        let list = self.run_omp(&["config", "list", "--json"], &cwd, 20000);
        let parsed = parse_json_loose(&list.stdout);
        let current = parsed
            .as_ref()
            .and_then(|v| v.get("computer.enabled"))
            .and_then(|entry| entry.get("value"))
            .and_then(Value::as_bool);
        let mut ok = current == Some(true);
        if !ok {
            let result = run_cmd(
                &[
                    self.omp_bin.clone(),
                    "config".into(),
                    "set".into(),
                    "computer.enabled".into(),
                    "true".into(),
                    "--json".into(),
                ],
                Some(&cwd),
                20000,
                None,
            );
            ok = result.code == 0;
            if ok {
                self.drop_cache("config");
            }
        }
        if ok {
            let mut patch = Map::new();
            patch.insert("computerUseDefaulted".into(), Value::Bool(true));
            write_studio_state(patch);
        }
    }

    pub fn connect_frames(&self) -> Vec<Value> {
        let cwd = self.current_cwd().to_string_lossy().to_string();
        let ready = self.bridge.ready();
        let mut frames = vec![json!({
            "type": "studio_hello",
            "cwd": cwd,
            "ready": ready,
            "app": {"name": APP_NAME, "version": APP_VERSION},
        })];
        if ready {
            if let Some(info) = self.status.ready() {
                frames.push(json!({"type": "studio_workspace", "cwd": cwd}));
                frames.push(json!({"type": "studio_ready", "info": info}));
            }
        } else if let Some(error) = self.status.error() {
            frames.push(json!({
                "type": "studio_exit",
                "error": error,
                "cwd": cwd,
                "code": null,
                "stderrTail": "",
            }));
        }
        frames
    }

    pub fn handle_client_frame(&self, msg: Value) -> Result<(), String> {
        let Some(obj) = msg.as_object() else {
            self.emit(json!({"type": "studio_error", "error": "Frame must be a JSON object"}));
            return Ok(());
        };
        let Some(kind) = obj.get("type").and_then(Value::as_str).map(str::to_string) else {
            self.emit(json!({"type": "studio_error", "error": "Frame is missing type"}));
            return Ok(());
        };
        if kind == "studio_ping" {
            self.emit(json!({"type": "studio_pong", "at": now_millis() as i64}));
            return Ok(());
        }
        if kind == "studio_set_workspace" {
            let Some(cwd) = obj.get("cwd").and_then(Value::as_str).map(str::to_string) else {
                self.emit(json!({"type": "studio_error", "error": "Missing workspace path"}));
                return Ok(());
            };
            if let Err(err) = self.set_workspace(&cwd) {
                self.emit(json!({"type": "studio_error", "error": format!("Workspace switch failed: {err}")}));
            }
            return Ok(());
        }
        if kind == "studio_open_session" {
            let Some(session_path) = obj
                .get("sessionPath")
                .and_then(Value::as_str)
                .map(str::to_string)
            else {
                self.emit(json!({"type": "studio_error", "error": "Missing session path"}));
                return Ok(());
            };
            match self.open_session(&session_path) {
                Ok(meta) => self.emit(json!({
                    "type": "studio_session_opened",
                    "ok": true,
                    "sessionPath": meta["path"],
                    "meta": meta,
                    "cwd": self.current_cwd().to_string_lossy(),
                })),
                Err(err) => self.emit(json!({
                    "type": "studio_session_opened",
                    "ok": false,
                    "sessionPath": session_path,
                    "error": err,
                })),
            }
            return Ok(());
        }
        if kind == "studio_restart_rpc" {
            let cwd = self.current_cwd();
            if let Err(err) = self.bridge.restart(&cwd) {
                self.emit(json!({
                    "type": "studio_exit",
                    "code": null,
                    "signal": null,
                    "stderrTail": self.bridge.stderr_tail(),
                    "error": err,
                    "cwd": cwd.to_string_lossy(),
                }));
            }
            return Ok(());
        }
        if kind.starts_with("studio_") {
            self.emit(json!({"type": "studio_error", "error": format!("Unknown studio command: {kind}")}));
            return Ok(());
        }
        if let Err(err) = self.bridge.send(msg) {
            self.emit(json!({"type": "studio_error", "error": err}));
        }
        Ok(())
    }

    pub fn api(&self, call: &str, args: &Value) -> Result<Value, String> {
        let _guard = self.api_lock.lock().unwrap();
        match call {
            "studio_bootstrap" => Ok(self.bootstrap()),
            "studio_sessions" => Ok(json!({
                "sessions": self.list_sessions(),
                "cwd": self.current_cwd().to_string_lossy(),
            })),
            "studio_config_get" => Ok(json!({
                "config": self.get_config()?,
                "path": self.get_config_path(),
                "cwd": self.current_cwd().to_string_lossy(),
            })),
            "studio_config_set" => {
                let key = args.get("key").and_then(Value::as_str).unwrap_or("").to_string();
                if key.is_empty() {
                    return Err("Missing setting key".into());
                }
                let Some(value) = args.get("value") else {
                    return Err("Missing setting value".into());
                };
                let serialized = serde_json::to_string(value).map_err(|e| e.to_string())?;
                let cwd = self.current_cwd();
                let result = run_cmd(
                    &[
                        self.omp_bin.clone(),
                        "config".into(),
                        "set".into(),
                        key,
                        serialized,
                        "--json".into(),
                    ],
                    Some(&cwd),
                    20000,
                    None,
                );
                self.drop_cache("config");
                if result.code != 0 {
                    return Err(non_empty(&result.stderr)
                        .or_else(|| non_empty(&result.stdout))
                        .unwrap_or_else(|| "Setting write failed".into()));
                }
                let parsed = parse_json_loose(&result.stdout)
                    .unwrap_or_else(|| Value::String(result.stdout.trim().to_string()));
                Ok(json!({"ok": true, "result": parsed}))
            }
            "studio_config_reset" => {
                let key = args.get("key").and_then(Value::as_str).unwrap_or("").to_string();
                if key.is_empty() {
                    return Err("Missing setting key".into());
                }
                let cwd = self.current_cwd();
                let result = run_cmd(
                    &[
                        self.omp_bin.clone(),
                        "config".into(),
                        "reset".into(),
                        key,
                        "--json".into(),
                    ],
                    Some(&cwd),
                    20000,
                    None,
                );
                self.drop_cache("config");
                if result.code != 0 {
                    return Err(non_empty(&result.stderr)
                        .or_else(|| non_empty(&result.stdout))
                        .unwrap_or_else(|| "Setting reset failed".into()));
                }
                let parsed = parse_json_loose(&result.stdout)
                    .unwrap_or_else(|| Value::String(result.stdout.trim().to_string()));
                Ok(json!({"ok": true, "result": parsed}))
            }
            "studio_workspace_tree" => {
                let rel = args.get("path").and_then(Value::as_str).unwrap_or("");
                self.workspace_tree(rel)
            }
            "studio_workspace_files" => {
                let query = args.get("query").and_then(Value::as_str).unwrap_or("");
                let limit = args
                    .get("limit")
                    .and_then(Value::as_f64)
                    .map(|n| n as usize)
                    .unwrap_or(30)
                    .clamp(1, 60);
                Ok(self.workspace_files_search(query, limit))
            }
            "studio_workspace_file_get" => {
                let rel = args.get("path").and_then(Value::as_str).unwrap_or("");
                self.workspace_file_get(rel)
            }
            "studio_workspace_file_save" => {
                let rel = args.get("path").and_then(Value::as_str).unwrap_or("");
                let Some(content) = args.get("content").and_then(Value::as_str) else {
                    return Err("Missing file content".into());
                };
                self.workspace_file_save(rel, content)
            }
            "studio_workspace_git" => self.get_git_info(),
            "studio_skills" => Ok(json!({"skills": self.get_skills()})),
            "studio_extensions" => Ok(self.get_extensions()),
            "studio_stats" => {
                let force = args
                    .get("refresh")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                Ok(self.get_stats(force))
            }
            "studio_usage" => {
                let force = args
                    .get("refresh")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                Ok(self.get_usage(force))
            }
            _ => Err("Not found".into()),
        }
    }
}

fn project_name(cwd: &str) -> String {
    if cwd.is_empty() {
        return "unknown".into();
    }
    cwd.split('/')
        .filter(|s| !s.is_empty())
        .last()
        .map(str::to_string)
        .unwrap_or_else(|| cwd.to_string())
}

fn non_empty(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[tauri::command]
pub async fn studio_api(
    studio: State<'_, Arc<Studio>>,
    call: String,
    args: Value,
) -> Result<Value, String> {
    studio.api(&call, &args)
}

#[tauri::command]
pub async fn studio_send(studio: State<'_, Arc<Studio>>, frame: Value) -> Result<(), String> {
    studio.handle_client_frame(frame)
}

#[tauri::command]
pub async fn studio_connect(studio: State<'_, Arc<Studio>>) -> Result<Vec<Value>, String> {
    Ok(studio.connect_frames())
}
