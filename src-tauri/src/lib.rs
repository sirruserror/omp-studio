mod bridge;
mod helpers;
mod studio;

use std::path::PathBuf;
use std::sync::Arc;
use studio::Studio;
use tauri::Manager;

fn arg_value(args: &[String], flag: &str) -> Option<String> {
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if arg == flag {
            return args.get(index + 1).cloned();
        }
        if let Some(rest) = arg.strip_prefix(&format!("{flag}=")) {
            return Some(rest.to_string());
        }
        index += 1;
    }
    None
}

fn initial_workspace() -> PathBuf {
    let args: Vec<String> = std::env::args().collect();
    let state = helpers::read_studio_state();
    let saved = state
        .get("lastWorkspace")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let env_workspace = std::env::var("OMP_STUDIO_WORKSPACE").ok();
    let chosen = arg_value(&args, "--cwd")
        .or(env_workspace)
        .or(saved)
        .or_else(|| std::env::current_dir().ok().map(|p| p.to_string_lossy().to_string()))
        .unwrap_or_else(|| helpers::home_dir().to_string_lossy().to_string());
    let resolved = helpers::resolve_path(&chosen);
    if resolved.is_dir() {
        resolved
    } else {
        helpers::home_dir()
    }
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let cwd = initial_workspace();
            let studio = Studio::new(handle, cwd.clone());
            app.manage(studio.clone());
            {
                let studio = studio.clone();
                let cwd = cwd.clone();
                std::thread::spawn(move || {
                    studio.ensure_computer_use();
                    if let Err(err) = studio.bridge.start(&cwd) {
                        *studio.status.runtime_error.lock().unwrap() = Some(err);
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            studio::studio_api,
            studio::studio_send,
            studio::studio_connect
        ])
        .build(tauri::generate_context!())
        .expect("error while running OMP Studio")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(studio) = app.try_state::<Arc<Studio>>() {
                    studio.bridge.stop();
                }
            }
        });
}
