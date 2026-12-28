use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use crate::helpers::{is_record, ChunkAssembler};

const INTERNAL_PREFIX: &str = "__studio_";
const READY_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Clone, Default)]
pub struct Status {
    pub last_ready: Arc<Mutex<Option<Value>>>,
    pub runtime_error: Arc<Mutex<Option<String>>>,
}

impl Status {
    pub fn set_ready(&self, info: Value) {
        *self.last_ready.lock().unwrap() = Some(info);
        *self.runtime_error.lock().unwrap() = None;
    }

    pub fn clear_ready(&self, error: Option<String>) {
        *self.last_ready.lock().unwrap() = None;
        *self.runtime_error.lock().unwrap() = error;
    }

    pub fn ready(&self) -> Option<Value> {
        self.last_ready.lock().unwrap().clone()
    }

    pub fn error(&self) -> Option<String> {
        self.runtime_error.lock().unwrap().clone()
    }
}

struct Runtime {
    id: u64,
    cwd: PathBuf,
    stdin: Mutex<Option<ChildStdin>>,
    ready: AtomicBool,
    closing: AtomicBool,
    exited: AtomicBool,
    stderr_tail: Mutex<String>,
    pid: u32,
    ready_tx: Mutex<Option<SyncSender<Result<Value, String>>>>,
}

impl Runtime {
    fn stderr_snapshot(&self) -> String {
        self.stderr_tail.lock().unwrap().clone()
    }

    fn append_stderr(&self, text: &str) {
        let mut tail = self.stderr_tail.lock().unwrap();
        tail.push_str(text);
        if tail.len() > 6000 {
            let mut cut = tail.len() - 6000;
            while cut < tail.len() && !tail.is_char_boundary(cut) {
                cut += 1;
            }
            *tail = tail[cut..].to_string();
        }
    }
}

struct Inner {
    app: AppHandle,
    bin: String,
    status: Status,
    runtime: Mutex<Option<Arc<Runtime>>>,
    pending: Mutex<HashMap<String, SyncSender<Result<Value, String>>>>,
    assembler: Mutex<ChunkAssembler>,
    seq: AtomicU64,
    last_cwd: Mutex<PathBuf>,
    last_failure: Mutex<Option<String>>,
    lifecycle: Mutex<()>,
    lifecycle_cv: Condvar,
    active_lifecycle: AtomicBool,
}

#[derive(Clone)]
pub struct Bridge {
    inner: Arc<Inner>,
}

impl Bridge {
    pub fn new(app: AppHandle, bin: String, status: Status) -> Self {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
        Self {
            inner: Arc::new(Inner {
                app,
                bin,
                status,
                runtime: Mutex::new(None),
                pending: Mutex::new(HashMap::new()),
                assembler: Mutex::new(ChunkAssembler::new(64 * 1024 * 1024)),
                seq: AtomicU64::new(0),
                last_cwd: Mutex::new(cwd),
                last_failure: Mutex::new(None),
                lifecycle: Mutex::new(()),
                lifecycle_cv: Condvar::new(),
                active_lifecycle: AtomicBool::new(false),
            }),
        }
    }

    fn emit(&self, frame: Value) {
        let _ = self.inner.app.emit("studio-frame", frame);
    }

    fn lock_lifecycle(&self) {
        let mut guard = self.inner.lifecycle.lock().unwrap();
        while self.inner.active_lifecycle.load(Ordering::SeqCst) {
            guard = self.inner.lifecycle_cv.wait(guard).unwrap();
        }
        self.inner.active_lifecycle.store(true, Ordering::SeqCst);
    }

    fn unlock_lifecycle(&self) {
        self.inner.active_lifecycle.store(false, Ordering::SeqCst);
        self.inner.lifecycle_cv.notify_one();
    }


    pub fn ready(&self) -> bool {
        self.inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .map(|r| r.ready.load(Ordering::SeqCst))
            .unwrap_or(false)
    }

    pub fn stderr_tail(&self) -> String {
        self.inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .map(|r| r.stderr_snapshot())
            .unwrap_or_default()
    }

    pub fn start(&self, cwd: &Path) -> Result<Value, String> {
        self.lock_lifecycle();
        let result = self.start_inner(cwd);
        self.unlock_lifecycle();
        result
    }

    fn start_inner(&self, cwd: &Path) -> Result<Value, String> {
        if let Some(runtime) = self.inner.runtime.lock().unwrap().as_ref().cloned() {
            if runtime.ready.load(Ordering::SeqCst) && runtime.cwd == cwd {
                return Ok(ready_snapshot(cwd));
            }
        }
        self.stop_internal();
        self.launch(cwd)
    }

    pub fn restart(&self, cwd: &Path) -> Result<Value, String> {
        self.lock_lifecycle();
        let result = {
            self.stop_internal();
            self.launch(cwd)
        };
        self.unlock_lifecycle();
        result
    }

    pub fn stop(&self) {
        self.lock_lifecycle();
        self.stop_internal();
        self.unlock_lifecycle();
    }

    fn launch(&self, cwd: &Path) -> Result<Value, String> {
        *self.inner.last_failure.lock().unwrap() = None;
        *self.inner.last_cwd.lock().unwrap() = cwd.to_path_buf();
        let mut cmd = Command::new(&self.inner.bin);
        cmd.args(["--mode", "rpc-ui", "--cwd"])
            .arg(cwd)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(err) => {
                let message = format!("Could not start OMP: {err}");
                *self.inner.last_failure.lock().unwrap() = Some(message.clone());
                return Err(message);
            }
        };
        let pid = child.id();
        let stdin = child.stdin.take();
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<Value, String>>(1);
        let id = self
            .inner
            .seq
            .fetch_add(1, Ordering::SeqCst)
            .wrapping_add(1);
        let runtime = Arc::new(Runtime {
            id,
            cwd: cwd.to_path_buf(),
            stdin: Mutex::new(stdin),
            ready: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            exited: AtomicBool::new(false),
            stderr_tail: Mutex::new(String::new()),
            pid,
            ready_tx: Mutex::new(Some(ready_tx)),
        });
        *self.inner.runtime.lock().unwrap() = Some(runtime.clone());

        if let Some(pipe) = stdout {
            let bridge = self.clone();
            let rt = runtime.clone();
            thread::spawn(move || {
                let reader = BufReader::new(pipe);
                for line in reader.lines() {
                    match line {
                        Ok(line) => {
                            let trimmed = line.trim();
                            if !trimmed.is_empty() {
                                bridge.consume_line(&rt, trimmed);
                            }
                        }
                        Err(_) => break,
                    }
                }
            });
        }
        if let Some(mut pipe) = stderr {
            let rt = runtime.clone();
            thread::spawn(move || {
                let mut buf = [0u8; 4096];
                loop {
                    match pipe.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let text = String::from_utf8_lossy(&buf[..n]).to_string();
                            rt.append_stderr(&text);
                            if !text.trim().is_empty() {
                                eprint!("[omp] {text}");
                            }
                        }
                        Err(_) => break,
                    }
                }
            });
        }
        {
            let bridge = self.clone();
            let rt = runtime.clone();
            thread::spawn(move || {
                let code = child.wait().ok().and_then(|s| s.code());
                rt.exited.store(true, Ordering::SeqCst);
                bridge.handle_exit(&rt, code);
            });
        }

        match ready_rx.recv_timeout(READY_TIMEOUT) {
            Ok(result) => result,
            Err(_) => Err("Timed out waiting for OMP RPC ready frame".into()),
        }
    }

    fn consume_line(&self, runtime: &Arc<Runtime>, line: &str) {
        let parsed: Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => {
                self.emit(json!({"type": "studio_error", "error": "OMP emitted invalid JSON on stdout"}));
                return;
            }
        };
        if parsed.get("type").and_then(Value::as_str) == Some("rpc_chunk") {
            let assembled = {
                let mut assembler = self.inner.assembler.lock().unwrap();
                assembler.push(&parsed)
            };
            match assembled {
                Ok(Some(frame)) => self.route_frame(runtime, frame),
                Ok(None) => {}
                Err(err) => self.emit(json!({"type": "studio_error", "error": err})),
            }
            return;
        }
        if !is_record(&parsed) {
            self.emit(json!({"type": "studio_error", "error": "OMP emitted a non-object frame"}));
            return;
        }
        self.route_frame(runtime, parsed);
    }

    fn route_frame(&self, runtime: &Arc<Runtime>, frame: Value) {
        let current = self
            .inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .map(|r| r.id)
            .unwrap_or(0);
        if current != runtime.id {
            return;
        }
        let kind = frame
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if kind.is_empty() {
            self.emit(json!({"type": "studio_error", "error": "OMP emitted a frame without a type"}));
            return;
        }
        if kind == "ready" {
            let bridge = self.clone();
            let rt = runtime.clone();
            thread::spawn(move || bridge.handle_ready(&rt, frame));
            return;
        }
        if kind == "response" {
            if let Some(id) = frame.get("id").and_then(Value::as_str) {
                if id.starts_with(INTERNAL_PREFIX) {
                    let sender = self.inner.pending.lock().unwrap().remove(id);
                    if let Some(tx) = sender {
                        let _ = tx.send(Ok(frame));
                    }
                    return;
                }
            }
        }
        self.emit(frame);
    }

    fn handle_ready(&self, runtime: &Arc<Runtime>, frame: Value) {
        if runtime.ready.load(Ordering::SeqCst) {
            return;
        }
        let supported: Vec<f64> = frame
            .get("supportedProtocolVersions")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(Value::as_f64).collect())
            .unwrap_or_default();
        let mut protocol_version = 1;
        if supported.contains(&2.0) {
            let response = self.internal_request(
                runtime,
                json!({"type": "negotiate_protocol", "protocolVersion": 2}),
                5000,
            );
            if let Ok(resp) = response {
                if resp.get("success").and_then(Value::as_bool) == Some(true) {
                    protocol_version = 2;
                }
            }
        }
        runtime.ready.store(true, Ordering::SeqCst);
        *self.inner.last_failure.lock().unwrap() = None;
        let bridge = self.clone();
        let rt = runtime.clone();
        thread::spawn(move || {
            let _ = bridge.internal_request(
                &rt,
                json!({"type": "set_ask_dialog", "enabled": true}),
                5000,
            );
            let _ = bridge.internal_request(
                &rt,
                json!({"type": "set_subagent_subscription", "level": "progress"}),
                5000,
            );
        });
        let info = json!({
            "protocolVersion": protocol_version,
            "supportedProtocolVersions": if supported.is_empty() { vec![1] } else { supported.iter().map(|v| *v as i64).collect::<Vec<_>>() },
            "maxFrameBytes": frame.get("maxFrameBytes").cloned(),
            "maxReassembledFrameBytes": frame.get("maxReassembledFrameBytes").cloned(),
            "supportsBashExcludeFromContext": frame.get("supportsBashExcludeFromContext").and_then(Value::as_bool).unwrap_or(false),
            "cwd": runtime.cwd.to_string_lossy(),
        });
        self.inner.status.set_ready(info.clone());
        if let Some(tx) = runtime.ready_tx.lock().unwrap().take() {
            let _ = tx.send(Ok(info.clone()));
        }
        let cwd = runtime.cwd.to_string_lossy().to_string();
        self.emit(json!({"type": "studio_workspace", "cwd": cwd}));
        self.emit(json!({"type": "studio_ready", "info": info}));
    }

    fn internal_request(
        &self,
        runtime: &Arc<Runtime>,
        mut frame: Value,
        timeout_ms: u64,
    ) -> Result<Value, String> {
        let id = format!(
            "{}{}",
            INTERNAL_PREFIX,
            self.inner.seq.fetch_add(1, Ordering::SeqCst) + 1
        );
        if let Some(obj) = frame.as_object_mut() {
            obj.insert("id".into(), Value::String(id.clone()));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        self.inner.pending.lock().unwrap().insert(id.clone(), tx);
        let result = match self.write_frame(runtime, &frame) {
            Ok(()) => match rx.recv_timeout(Duration::from_millis(timeout_ms)) {
                Ok(res) => res,
                Err(_) => Err(format!(
                    "OMP did not answer {}",
                    frame.get("type").and_then(Value::as_str).unwrap_or("request")
                )),
            },
            Err(err) => Err(err),
        };
        self.inner.pending.lock().unwrap().remove(&id);
        result
    }

    pub fn request(&self, frame: Value, timeout_ms: u64) -> Result<Value, String> {
        let runtime = self
            .inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .cloned()
            .ok_or_else(|| "OMP runtime is not ready".to_string())?;
        if !runtime.ready.load(Ordering::SeqCst) {
            return Err("OMP runtime is not ready".into());
        }
        self.internal_request(&runtime, frame, timeout_ms)
    }

    pub fn send(&self, frame: Value) -> Result<(), String> {
        let runtime = self
            .inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .cloned()
            .ok_or_else(|| "OMP runtime is not ready".to_string())?;
        if !runtime.ready.load(Ordering::SeqCst) {
            return Err("OMP runtime is not ready".into());
        }
        self.write_frame(&runtime, &frame)
    }

    fn write_frame(&self, runtime: &Arc<Runtime>, frame: &Value) -> Result<(), String> {
        let text = serde_json::to_string(frame).map_err(|e| e.to_string())?;
        let mut guard = runtime.stdin.lock().unwrap();
        let Some(sink) = guard.as_mut() else {
            return Err("OMP stdin is not writable".into());
        };
        sink.write_all(text.as_bytes())
            .and_then(|_| sink.write_all(b"\n"))
            .and_then(|_| sink.flush())
            .map_err(|err| format!("Could not write to OMP: {err}"))
    }

    fn handle_exit(&self, runtime: &Arc<Runtime>, code: Option<i32>) {
        let current = self
            .inner
            .runtime
            .lock()
            .unwrap()
            .as_ref()
            .map(|r| r.id)
            .unwrap_or(0);
        if current != runtime.id {
            return;
        }
        if runtime.closing.load(Ordering::SeqCst) {
            return;
        }
        runtime.closing.store(true, Ordering::SeqCst);
        runtime.ready.store(false, Ordering::SeqCst);
        let was_ready = runtime.ready.load(Ordering::SeqCst);
        let code_label = code
            .map(|c| c.to_string())
            .unwrap_or_else(|| "null".to_string());
        let message = format!("OMP exited with code {code_label}");
        if let Some(tx) = runtime.ready_tx.lock().unwrap().take() {
            let _ = tx.send(Err(message.clone()));
        }
        let stderr_tail = runtime.stderr_snapshot();
        let failure = if stderr_tail.trim().is_empty() {
            message.clone()
        } else {
            format!("{message}\n{}", stderr_tail.trim())
        };
        *self.inner.last_failure.lock().unwrap() = Some(failure.clone());
        let pending: Vec<_> = self
            .inner
            .pending
            .lock()
            .unwrap()
            .drain()
            .map(|(_, tx)| tx)
            .collect();
        for tx in pending {
            let _ = tx.send(Err(message.clone()));
        }
        let _ = was_ready;
        let runtime_error = failure;
        self.inner.status.clear_ready(Some(runtime_error.clone()));
        self.emit(json!({
            "type": "studio_exit",
            "code": code,
            "signal": null,
            "stderrTail": stderr_tail,
            "error": runtime_error,
            "cwd": runtime.cwd.to_string_lossy(),
        }));
    }

    fn stop_internal(&self) {
        let Some(runtime) = self.inner.runtime.lock().unwrap().take() else {
            return;
        };
        runtime.closing.store(true, Ordering::SeqCst);
        if let Some(mut sink) = runtime.stdin.lock().unwrap().take() {
            let _ = sink.flush();
        }
        let deadline = Instant::now() + Duration::from_millis(1800);
        while !runtime.exited.load(Ordering::SeqCst) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        if !runtime.exited.load(Ordering::SeqCst) {
            unsafe {
                libc::kill(runtime.pid as i32, libc::SIGKILL);
            }
            let kill_deadline = Instant::now() + Duration::from_millis(2000);
            while !runtime.exited.load(Ordering::SeqCst) && Instant::now() < kill_deadline {
                thread::sleep(Duration::from_millis(10));
            }
        }
        let pending: Vec<_> = self
            .inner
            .pending
            .lock()
            .unwrap()
            .drain()
            .map(|(_, tx)| tx)
            .collect();
        for tx in pending {
            let _ = tx.send(Err("OMP runtime restarted".into()));
        }
    }
}

fn ready_snapshot(cwd: &Path) -> Value {
    json!({
        "protocolVersion": 2,
        "supportedProtocolVersions": [1, 2],
        "cwd": cwd.to_string_lossy(),
    })
}
