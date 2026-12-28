# OMP Studio

> **Unofficial build. Not affiliated with oh-my-pi or the OMP maintainers.**
> Built by [Duckware Foundation](https://duckware.online). Apache-2.0.

OMP Studio is a desktop graphical interface for the
[oh-my-pi](https://github.com/can1357/oh-my-pi) (`omp`) coding agent harness.
It is written in Rust with [Tauri](https://tauri.app) and talks to your
installed `omp` binary over the harness's RPC protocol, so sessions,
credentials, models, tools, skills, MCP servers, and settings stay in your
normal OMP profile.

## What it does

- Streams agent replies, thinking blocks, tool calls, and tool output over OMP RPC v2.
- Creates, renames, resumes, forks, compacts, and exports OMP sessions.
- Runs prompts with model, thinking level, plan mode, attachments, queued follow-ups, and steering.
- Shows queued messages, todo plans, goals, context usage, session cost, and subagents.
- Handles OMP extension dialogs: approval prompts, selects, confirmations, inputs, `ask` forms, and OAuth login links.
- Includes a workspace browser with file editor, git changes/diff, and a terminal that runs through OMP's `bash` tool with context exclusion.
- Manages model selection, provider sign-in/out, available models, skills, commands, MCP servers, plugins, rules, settings, and usage stats.
- Uses light and dark themes, keyboard navigation, reduced-motion support, and a command palette.

## Requirements

- Rust 1.80 or newer
- Tauri 2 Linux dependencies (`webkit2gtk-4.1`, `gtk+-3.0`, `libsoup-3.0`)
- `omp` 19.8 or newer on `PATH` (or set `OMP_BIN`)
- At least one model provider configured in OMP, or a local provider

## Install

- **Linux (generic):** `curl -fsSL https://raw.githubusercontent.com/sirruserror/omp-studio/main/scripts/install-linux.sh | bash`
- **Arch:** `cd packaging/arch && makepkg -si`
- **Debian/Ubuntu:** build with `./packaging/debian/build-deb.sh 0.1.0 amd64` then `sudo dpkg -i dist/*.deb`
- **Fedora/RPM:** `packaging/rpm/omp-studio.spec`
- **Nix:** `nix run github:sirruserror/omp-studio` (flake in `packaging/nix`)
- **Windows:** `irm https://raw.githubusercontent.com/sirruserror/omp-studio/main/packaging/windows/install.ps1 | iex`
- **macOS:** `curl -fsSL https://raw.githubusercontent.com/sirruserror/omp-studio/main/packaging/macos/install.sh | bash`

Release artifacts are built by GitHub Actions (`.github/workflows/release.yml`) on tag push.

## Run

```sh
cd src-tauri
cargo run -- --cwd /path/to/project

# Release build
cargo build --release
```

The workspace can also be set with `--cwd`, `OMP_STUDIO_WORKSPACE`, or the
last workspace saved in `~/.config/omp-studio/state.json`. The app binds no
network port; the Rust backend runs as a Tauri command/event bridge.

## Development

```sh
cd src-tauri
cargo test
cargo build
```

No frontend build step. Tauri loads `web/` directly. `web/` contains ES modules
and plain CSS. The frontend uses the global Tauri API (`window.__TAURI__`) to
call Rust commands and listen for OMP frames.

## How it works

```text
Web UI (web/)  <--Tauri events + commands-->  Rust backend (src-tauri/src/)
                                                   |
                                                   +-- spawns `omp --mode rpc-ui --cwd <workspace>`
                                                   +-- JSONL stdin/stdout, protocol v2 chunk reassembly
                                                   +-- reads session files, config, skills, git, workspace files
```

One OMP RPC process is active per app instance. Opening a session from a
different working directory restarts the process in that directory, then opens
the session. Changing workspace similarly starts a fresh session there.

## Files

| Path | Purpose |
| --- | --- |
| `src-tauri/src/bridge.rs` | OMP process lifecycle, RPC v2 framing, Tauri event bridge |
| `src-tauri/src/studio.rs` | Tauri commands, sessions, workspace, config, git, extensions |
| `src-tauri/src/helpers.rs` | Path safety, session parsing, git, config, skills helpers |
| `src-tauri/src/lib.rs` | Tauri app setup and workspace selection |
| `web/` | UI, styles, markdown renderer, icons |
| `src-tauri/capabilities/` | Tauri window permissions |

## Trademark and affiliation

OMP Studio is an independent project by Duckware Foundation (duckware.online).
It is not affiliated with, endorsed by, sponsored by, or supported by the
oh-my-pi project or its maintainers. "oh-my-pi" and "OMP" are used only to
describe compatibility with the harness. See [NOTICE](NOTICE).

## License

Apache License 2.0. See [LICENSE](LICENSE).
