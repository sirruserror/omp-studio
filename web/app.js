import { icon, logoMark, logoWordmark } from "./icons.js";
import { escapeHtml, renderMarkdown, stripFrontmatter } from "./markdown.js";
import { RpcClient, RpcError } from "./rpc.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const esc = escapeHtml;
const escAttr = escapeHtml;
const isObj = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || "");
const MOD = IS_MAC ? "⌘" : "Ctrl";

const VIEW_LABELS = {
  chat: "Chat",
  workspace: "Workspace",
  models: "Models",
  extensions: "Extensions",
  usage: "Usage",
  settings: "Settings",
};

const state = {
  view: "chat",
  cwd: "",
  appInfo: null,
  ompInfo: null,
  agentDir: "",
  configPath: "",
  readyInfo: null,
  wsConnected: false,
  rpcReady: false,
  runtimeStarting: true,
  runtimeError: null,
  rpcState: null,
  sessionStats: null,
  messages: [],
  messagesLoaded: false,
  visibleLimit: 140,
  toolStates: new Map(),
  optimistic: [],
  activePrompts: new Map(),
  sessionEpoch: 0,
  queue: { steering: [], followUp: [] },
  streaming: false,
  agentActive: false,
  compacting: false,
  subagents: new Map(),
  goalState: null,
  commands: [],
  loginProviders: [],
  picker: null,
  autoTitleTried: false,
  sessions: [],
  sessionSearch: "",
  sessionFilter: "all",
  currentSessionPath: null,
  pendingSessionOpen: null,
  modelsData: { loaded: false, loading: false, error: null, models: [] },
  configStore: { loaded: false, loading: false, error: null, data: null, path: "" },
  workspace: {
    loaded: false,
    loading: false,
    error: null,
    tree: new Map(),
    expanded: new Set([""]),
    openFile: null,
    activeTab: "editor",
    git: null,
    gitLoading: false,
    terminal: { lines: [], history: [], index: -1, running: false, currentId: null, currentCommand: "" },
  },
  extensions: { loaded: false, loading: false, error: null, data: null, tab: "skills", search: "" },
  usage: {
    loaded: false,
    loading: false,
    error: null,
    stats: null,
    limits: null,
    limitsLoading: false,
    limitsError: null,
  },
  settings: { category: "appearance", search: "", limit: 40 },
  composer: { text: "", attachments: [], popup: null, popupIndex: 0, popupToken: 0 },
  popover: null,
  modelMenuSearch: "",
  palette: { query: "", index: 0 },
  uiDialogs: [],
  modal: null,
  confirmResolver: null,
  toasts: [],
  loginFlow: null,
  sidebarOpen: window.innerWidth >= 1000,
  rightPanelOpen: window.innerWidth >= 1220,
  theme: normalizeTheme(localStorage.getItem("omp-studio-theme")),
};

const THEME_PRESETS = [
  { id: "titanium", label: "Titanium", desc: "omp default: brushed metal, electric blue", icon: "moon" },
  { id: "midnight", label: "Midnight", desc: "omp dark-midnight: black, blue glow", icon: "sparkles" },
  { id: "light", label: "Daylight", desc: "omp light: paper white, teal accent", icon: "sun" },
  { id: "system", label: "System", desc: "Follow OS appearance", icon: "settings" },
];

function normalizeTheme(value) {
  if (["titanium", "midnight", "light", "system"].includes(value)) return value;
  if (value === "dark") return "titanium";
  if (value === "daylight") return "light";
  return "titanium";
}

let ws = null;
let wsReconnectTimer = null;
let pingTimer = null;
let rpc = null;
let chatRenderQueued = false;
let chatRenderQueuedTimer = null;
let toastSeq = 0;

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

function fmtTokens(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return "0";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function fmtCost(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function fmtBytes(value) {
  const n = Number(value || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtDuration(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1000) return `${Math.round(n)}ms`;
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}s`;
}

function fmtClock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function shortPath(path) {
  if (!path) return "";
  return String(path).replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+)/, "~");
}

function baseName(path) {
  const parts = String(path || "").split("/").filter(Boolean);
  return parts[parts.length - 1] || path || "";
}

function cleanDisplayTitle(title) {
  return String(title || "")
    .replace(/[\u{E000}-\u{F8FF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/gu, "")
    .replace(/\uFE0F/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Math.max(0, Date.now() - t);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

function errorMessage(err) {
  if (!err) return "Something went wrong";
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (isObj(err) && typeof err.error === "string") return err.error;
  return String(err);
}

function toast(message, tone = "info", timeout = 4500) {
  const text = String(message || "").trim();
  if (!text) return;
  const id = ++toastSeq;
  state.toasts.push({ id, text, tone });
  if (state.toasts.length > 5) state.toasts.shift();
  renderToasts();
  if (timeout > 0) {
    setTimeout(() => {
      state.toasts = state.toasts.filter((t) => t.id !== id);
      renderToasts();
    }, timeout);
  }
}

function renderToasts() {
  const root = $("#toast-root");
  if (!root) return;
  root.innerHTML = state.toasts
    .map((t) => {
      const iconName = t.tone === "error" ? "circleAlert" : t.tone === "success" ? "checkCircle" : "info";
      return `<div class="toast toast-${escAttr(t.tone)}" role="${t.tone === "error" ? "alert" : "status"}">
        ${icon(iconName, 16)}
        <span class="toast-text">${esc(t.text)}</span>
        <button class="icon-btn toast-close" type="button" data-action="dismiss-toast" data-id="${t.id}" aria-label="Dismiss notification">${icon("x", 14)}</button>
      </div>`;
    })
    .join("");
}

async function copyText(text, label = "Copied") {
  try {
    await navigator.clipboard.writeText(String(text ?? ""));
    toast(label, "success", 2200);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = String(text ?? "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      toast(label, "success", 2200);
    } catch {
      toast("Clipboard is not available", "error");
    }
    ta.remove();
  }
}

async function openExternalUrl(url) {
  const target = String(url || "").trim();
  if (!target) return;
  try {
    const t = window.__TAURI__;
    if (t?.shell?.open) { await t.shell.open(target); return; }
    if (t?.opener?.openUrl) { await t.opener.openUrl(target); return; }
    if (t?.opener?.open) { await t.opener.open(target); return; }
    if (t?.core?.invoke) {
      try { await t.core.invoke("plugin:opener|open_url", { url: target }); return; } catch {}
      try { await t.core.invoke("plugin:shell|open", { path: target }); return; } catch {}
    }
  } catch {}
  window.open(target, "_blank", "noopener,noreferrer");
}

async function api(path, options = {}) {
  const url = new URL(path, "http://local");
  const method = (options.method || "GET").toUpperCase();
  const query = Object.fromEntries(url.searchParams.entries());
  const body = options.body || {};
  let call = "";
  let args = {};
  switch (url.pathname) {
    case "/api/bootstrap":
      call = "studio_bootstrap";
      break;
    case "/api/sessions":
      call = "studio_sessions";
      break;
    case "/api/config":
      call = "studio_config_get";
      break;
    case "/api/config/set":
      call = "studio_config_set";
      args = { key: body.key, value: body.value };
      break;
    case "/api/config/reset":
      call = "studio_config_reset";
      args = { key: body.key };
      break;
    case "/api/workspace/tree":
      call = "studio_workspace_tree";
      args = { path: query.path || "" };
      break;
    case "/api/workspace/files":
      call = "studio_workspace_files";
      args = { query: query.query || "", limit: Number(query.limit || 30) || 30 };
      break;
    case "/api/workspace/file":
      if (method === "POST") {
        call = "studio_workspace_file_save";
        args = { path: body.path, content: body.content };
      } else {
        call = "studio_workspace_file_get";
        args = { path: query.path || "" };
      }
      break;
    case "/api/workspace/git":
      call = "studio_workspace_git";
      break;
    case "/api/skills":
      call = "studio_skills";
      break;
    case "/api/extensions":
      call = "studio_extensions";
      break;
    case "/api/stats":
      call = "studio_stats";
      args = { refresh: query.refresh === "1" };
      break;
    case "/api/usage":
      call = "studio_usage";
      args = { refresh: query.refresh === "1" };
      break;
    default:
      throw new Error("Not found");
  }
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) throw new Error("Tauri bridge is not available");
  let data;
  try {
    data = await invoke("studio_api", { call, args });
  } catch (err) {
    throw err instanceof Error ? err : new Error(errorMessage(err));
  }
  if (isObj(data) && typeof data.error === "string") throw new Error(data.error);
  return data;
}

/* ------------------------------------------------------------------ */
/* Rendering utilities                                                 */
/* ------------------------------------------------------------------ */

function setHTML(el, html, preserveFocus = false) {
  if (!el) return;
  let activeId = null;
  let selStart = null;
  let selEnd = null;
  let hadFocus = false;
  if (preserveFocus) {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA") && active.id) {
      activeId = active.id;
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
      hadFocus = true;
    }
  }
  el.innerHTML = html;
  if (hadFocus && activeId) {
    const next = document.getElementById(activeId);
    if (next && typeof next.focus === "function") {
      next.focus();
      try {
        if (selStart !== null && typeof next.setSelectionRange === "function") {
          next.setSelectionRange(selStart, selEnd ?? selStart);
        }
      } catch {
        // range not supported for this input type
      }
    }
  }
}

function notifyError(err) {
  toast(errorMessage(err), "error", 6500);
}

/* ------------------------------------------------------------------ */
/* Shell                                                               */
/* ------------------------------------------------------------------ */

let shellMounted = false;

function mountShell() {
  if (shellMounted) return;
  shellMounted = true;
  const app = $("#app");
  app.innerHTML = `
    <div class="app-shell" id="app-shell">
      <div class="sidebar-backdrop" data-action="close-sidebar"></div>
      <aside class="sidebar" id="sidebar" aria-label="Sessions and navigation">
        <div id="sidebar-top"></div>
        <nav class="side-nav" id="side-nav" aria-label="Views"></nav>
        <div class="sessions-head" id="sessions-head"></div>
        <div class="session-list" id="session-list"></div>
        <div class="sidebar-foot" id="sidebar-foot"></div>
      </aside>
      <div class="main-col">
        <header class="topbar" id="topbar"></header>
        <div class="body-row">
          <main class="view-host" id="view-host">
            <section class="view chat-view" id="view-chat" aria-label="Chat">
              <div class="chat-scroll" id="chat-scroll" tabindex="-1">
                <div class="chat-inner" id="messages"></div>
              </div>
              <div class="composer-wrap" id="composer-wrap"></div>
            </section>
            <section class="view simple-view" id="view-workspace" hidden></section>
            <section class="view simple-view" id="view-models" hidden></section>
            <section class="view simple-view" id="view-extensions" hidden></section>
            <section class="view simple-view" id="view-usage" hidden></section>
            <section class="view simple-view" id="view-settings" hidden></section>
          </main>
          <aside class="right-panel" id="right-panel" aria-label="Session details"></aside>
        </div>
      </div>
      <div id="popover-root"></div>
      <div id="modal-root"></div>
      <div id="toast-root" class="toast-root" aria-live="polite"></div>
    </div>`;
}

function renderShellState() {
  const shell = $("#app-shell");
  if (!shell) return;
  shell.classList.toggle("sidebar-collapsed", !state.sidebarOpen);
  shell.classList.toggle("right-collapsed", !state.rightPanelOpen);
  shell.classList.toggle("sidebar-overlay", state.sidebarOpen && window.innerWidth < 900);
}

function renderSidebarTop() {
  const el = $("#sidebar-top");
  if (!el) return;
  el.innerHTML = `
    <div class="brand-row">
      <button class="brand" type="button" data-action="set-view" data-view="chat" aria-label="OMP Studio home">
        ${logoMark(30)}
        <span class="brand-text">
          <span class="brand-name">OMP Studio</span>
          <span class="brand-tag">omp desktop</span>
        </span>
      </button>
      <button class="icon-btn" type="button" data-action="toggle-sidebar" aria-label="Hide sidebar" title="Hide sidebar (${MOD}+B)">
        ${icon("panelLeft", 16)}
      </button>
    </div>
    <button class="new-session-btn" type="button" data-action="new-session">
      ${icon("plus", 16)}
      <span>New session</span>
      <kbd>${MOD} ⇧ O</kbd>
    </button>
    <label class="sidebar-search">
      <span class="sr-only">Search sessions</span>
      ${icon("search", 14)}
      <input id="session-search" type="search" placeholder="Search sessions" value="${escAttr(state.sessionSearch)}" autocomplete="off" />
    </label>`;
}

const NAV_ITEMS = [
  { view: "chat", label: "Chat", icon: "message" },
  { view: "workspace", label: "Workspace", icon: "folder" },
  { view: "models", label: "Models", icon: "cpu" },
  { view: "extensions", label: "Extensions", icon: "blocks" },
  { view: "usage", label: "Usage", icon: "chart" },
  { view: "settings", label: "Settings", icon: "settings" },
];

function renderSideNav() {
  const el = $("#side-nav");
  if (!el) return;
  el.innerHTML = NAV_ITEMS.map(
    (item) => `<button class="nav-btn${state.view === item.view ? " active" : ""}" type="button" data-action="set-view" data-view="${item.view}">
      ${icon(item.icon, 16)}
      <span>${item.label}</span>
    </button>`,
  ).join("");
}

function renderSessionsHead() {
  const el = $("#sessions-head");
  if (!el) return;
  const filtered = state.sessionFilter === "workspace";
  el.innerHTML = `
    <span class="sessions-label">Recent sessions</span>
    <button class="text-btn" type="button" data-action="toggle-session-filter" title="Filter sessions">
      ${icon("filter", 12)}
      <span>${filtered ? "This workspace" : "All workspaces"}</span>
    </button>`;
}

function sessionGroup(dateStr) {
  const d = new Date(dateStr);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - 86400000) return "Yesterday";
  if (t >= startOfToday - 7 * 86400000) return "Previous 7 days";
  return "Older";
}

function renderSessionList() {
  const el = $("#session-list");
  if (!el) return;
  const terms = state.sessionSearch.toLowerCase().split(/\s+/).filter(Boolean);
  const currentPath = state.currentSessionPath || state.rpcState?.sessionFile || null;
  const sessions = state.sessions.filter((s) => {
    if (state.sessionFilter === "workspace" && s.cwd !== state.cwd) return false;
    if (!terms.length) return true;
    const hay = `${s.title} ${s.cwd} ${s.project} ${s.id}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  if (!sessions.length) {
    el.innerHTML = `<div class="empty-note">${state.sessions.length ? "No sessions match this filter." : "No saved sessions yet. Start one above."}</div>`;
    return;
  }
  const groups = new Map();
  for (const session of sessions) {
    const group = sessionGroup(session.updatedAt);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(session);
  }
  let html = "";
  for (const [group, rows] of groups) {
    html += `<div class="session-group-label">${group}</div>`;
    for (const s of rows) {
      const active = currentPath && s.path === currentPath;
      const title = cleanDisplayTitle(s.title) || "Untitled session";
      html += `<button class="session-item${active ? " active" : ""}" type="button" data-action="open-session" data-path="${escAttr(s.path)}" title="${escAttr(title)}">
        <span class="session-title">${esc(title)}</span>
        <span class="session-meta">
          <span class="session-project">${esc(s.project || "workspace")}</span>
          <span class="session-dot">·</span>
          <span>${esc(timeAgo(s.updatedAt))}</span>
        </span>
      </button>`;
    }
  }
  el.innerHTML = html;
}

function renderSidebarFoot() {
  const el = $("#sidebar-foot");
  if (!el) return;
  const connected = state.wsConnected && state.rpcReady;
  el.innerHTML = `
    <div class="sidebar-foot-row">
      <a href="https://duckware.online" target="_blank" rel="noopener noreferrer">Duckware Foundation</a>
      <span class="foot-sep">·</span>
      <span>Apache 2.0</span>
      <span class="runtime-dot ${connected ? "online" : "offline"}" title="${connected ? "OMP runtime connected" : "OMP runtime offline"}"></span>
    </div>`;
}

function currentSessionTitle() {
  const name = cleanDisplayTitle(state.rpcState?.sessionName || "");
  if (name) return name;
  const meta = state.sessions.find((s) => s.path === (state.currentSessionPath || state.rpcState?.sessionFile));
  if (meta) return cleanDisplayTitle(meta.title) || "Untitled session";
  return "New session";
}

function renderTopbar() {
  const el = $("#topbar");
  if (!el) return;
  const isChat = state.view === "chat";
  const title = isChat ? currentSessionTitle() : VIEW_LABELS[state.view] || "OMP Studio";
  const kicker = isChat ? "Session" : "OMP Studio";
  const cwd = state.cwd || "No workspace";
  el.innerHTML = `
    <button class="icon-btn topbar-menu" type="button" data-action="toggle-sidebar" aria-label="Toggle sidebar" title="Toggle sidebar (${MOD}+B)">
      ${icon("menu", 17)}
    </button>
    <div class="topbar-title">
      <span class="topbar-kicker">${kicker}</span>
      <span class="topbar-name">${esc(title)}</span>
    </div>
    <button class="cwd-pill" type="button" data-action="open-workspace-modal" title="Switch workspace">
      ${icon("folder", 14)}
      <span>${esc(shortPath(cwd))}</span>
      ${icon("chevronDown", 12)}
    </button>
    <div class="topbar-actions">
      <button class="cmd-trigger" type="button" data-action="open-palette" aria-label="Open command palette" title="Command palette (${MOD}+K)">
        ${icon("search", 15)}
        <span>Command</span>
        <kbd>${MOD} K</kbd>
      </button>
      <button class="icon-btn" type="button" data-action="toggle-theme" aria-label="Toggle theme" title="Toggle theme">
        ${icon(resolvedTheme() === "light" ? "moon" : "sun", 16)}
      </button>
      <button class="icon-btn${state.rightPanelOpen ? " active" : ""}" type="button" data-action="toggle-right" aria-label="Toggle details panel" title="Toggle details panel (${MOD}+J)">
        ${icon("panelRight", 16)}
      </button>
    </div>`;
}

function renderAll() {
  renderShellState();
  renderSidebarTop();
  renderSideNav();
  renderSessionsHead();
  renderSessionList();
  renderSidebarFoot();
  renderTopbar();
  renderRightPanel();
  renderCurrentView();
  renderModalRoot();
  renderPopover();
}

/* ------------------------------------------------------------------ */
/* Right panel                                                         */
/* ------------------------------------------------------------------ */

function statusBadgeForGit(status) {
  const label = { M: "M", A: "A", D: "D", R: "R", C: "C", U: "U", "?": "U", "!": "!" }[status] || status || "M";
  const cls = status === "?" ? "untracked" : status === "D" ? "deleted" : status === "A" ? "added" : "modified";
  return `<span class="git-badge ${cls}">${esc(label)}</span>`;
}

function renderRightPanel() {
  const el = $("#right-panel");
  if (!el) return;
  const st = state.rpcState || {};
  const stats = state.sessionStats || {};
  const usage = st.contextUsage || stats.contextUsage || null;
  const percent = usage && usage.contextWindow ? Math.min(100, Number(usage.percent || (usage.tokens / usage.contextWindow) * 100) || 0) : 0;
  const ringRadius = 22;
  const circumference = 2 * Math.PI * ringRadius;
  const dash = (percent / 100) * circumference;
  const modelName = st.model ? modelDisplayName(st.model) : "No model";
  const provider = st.model?.provider || "";
  const modePills = [];
  if (st.planModeEnabled) modePills.push('<span class="pill amber">Plan</span>');
  if (st.goal) modePills.push('<span class="pill violet">Goal</span>');
  if (st.fastModeEnabled || st.fastModeActive) modePills.push('<span class="pill green">Fast</span>');
  if (st.slowModeEnabled) modePills.push('<span class="pill blue">Slow</span>');
  if (st.advisorEnabled) modePills.push('<span class="pill muted">Advisor</span>');
  if (state.streaming || state.agentActive) modePills.push('<span class="pill amber live"><span class="pulse-dot"></span>Working</span>');

  const todos = Array.isArray(st.todoPhases) ? st.todoPhases : [];
  const allTasks = todos.flatMap((phase) => (Array.isArray(phase.tasks) ? phase.tasks : []));
  const doneTasks = allTasks.filter((t) => t.status === "completed").length;
  const todoHtml = allTasks.length
    ? `<div class="todo-progress"><div class="progress-track"><span style="width:${Math.round((doneTasks / Math.max(1, allTasks.length)) * 100)}%"></span></div><span>${doneTasks}/${allTasks.length}</span></div>
       ${todos
         .map(
           (phase) => `<div class="todo-phase"><div class="todo-phase-name">${esc(phase.name || "Tasks")}</div>${(phase.tasks || [])
             .map((task) => {
               const status = task.status || "pending";
               const mark = status === "completed" ? icon("checkCircle", 14) : status === "in_progress" ? icon("loader", 14, "spin") : status === "abandoned" ? icon("x", 14) : icon("circle", 14);
               return `<div class="todo-item ${escAttr(status)}">${mark}<span>${esc(task.content || "")}</span></div>`;
             })
             .join("")}</div>`,
         )
         .join("")}`
    : `<div class="empty-note small">No plan yet. Ask for a plan or turn on Plan mode.</div>`;

  const goal = st.goal || (state.goalState && state.goalState.goal) || null;
  const goalStatus = String(goal?.status || state.goalState?.state?.status || "").toLowerCase();
  const goalHtml = goal
    ? `<div class="goal-card">
        <div class="goal-objective">${esc(goal.objective || goal.text || "Active goal")}</div>
        <div class="goal-meta">
          <span class="pill ${goalStatus === "paused" ? "muted" : "violet"}">${esc(goalStatus || "active")}</span>
          ${goal.tokenBudget ? `<span class="mono-dim">${fmtTokens(goal.tokensUsed || 0)} / ${fmtTokens(goal.tokenBudget)} tokens</span>` : ""}
        </div>
        <div class="goal-actions">
          ${goalStatus === "paused" ? `<button class="btn small" type="button" data-action="goal-resume">${icon("play", 12)} Resume</button>` : `<button class="btn small" type="button" data-action="goal-pause">${icon("pause", 12)} Pause</button>`}
          <button class="btn small ghost danger" type="button" data-action="goal-drop">${icon("trash", 12)} Drop</button>
        </div>
      </div>`
    : `<button class="btn small block" type="button" data-action="goal-open">${icon("target", 13)} Set a goal</button>`;

  const subagents = Array.from(state.subagents.values());
  const subagentHtml = subagents.length
    ? `<div class="subagent-list">${subagents
        .map(
          (agent) => `<div class="subagent-row">
            <div class="subagent-main">
              <span class="subagent-name">${esc(agent.name || agent.id || "subagent")}</span>
              <span class="subagent-status ${escAttr(agent.status || "running")}">${esc(agent.status || "running")}</span>
            </div>
            <div class="subagent-actions">
              <button class="icon-btn tiny" type="button" data-action="subagent-steer" data-id="${escAttr(agent.id)}" title="Steer subagent">${icon("message", 13)}</button>
              <button class="icon-btn tiny" type="button" data-action="subagent-cancel" data-id="${escAttr(agent.id)}" title="Cancel subagent">${icon("x", 13)}</button>
            </div>
          </div>`,
        )
        .join("")}</div>`
    : `<div class="empty-note small">No subagents running.</div>`;

  const git = state.workspace.git;
  const changed = git && git.repo && Array.isArray(git.files) ? git.files : null;
  const gitHtml = changed
    ? changed.length
      ? `<div class="changed-list">${changed
          .slice(0, 8)
          .map(
            (file) => `<button class="changed-row" type="button" data-action="open-workspace-file" data-path="${escAttr(file.path)}" title="${escAttr(file.path)}">
              ${statusBadgeForGit(file.status)}
              <span class="changed-path">${esc(file.path)}</span>
            </button>`,
          )
          .join("")}</div>
        ${changed.length > 8 ? `<button class="text-btn" type="button" data-action="open-changes">${changed.length - 8} more changed files ${icon("arrowRight", 12)}</button>` : `<button class="text-btn" type="button" data-action="open-changes">Open changes ${icon("arrowRight", 12)}</button>`}`
      : `<div class="empty-note small">${icon("check", 12)} Clean working tree</div>`
    : `<div class="empty-note small">${state.workspace.gitLoading ? "Reading git status…" : "Not a git repository."}</div>`;

  const fastSupported = st.fastModeSupported === true;
  const slowSupported = st.slowModeSupported === true;
  const fastActive = st.fastModeEnabled === true || st.fastModeActive === true;
  const slowActive = st.slowModeEnabled === true;
  const modeToggles =
    fastSupported || slowSupported
      ? `<div class="mode-toggle-row">
          ${fastSupported ? `<button class="toggle-chip${fastActive ? " active" : ""}" type="button" data-action="toggle-fast" aria-pressed="${fastActive}">${icon("zap", 13)} Fast</button>` : ""}
          ${slowSupported ? `<button class="toggle-chip${slowActive ? " active" : ""}" type="button" data-action="toggle-slow" aria-pressed="${slowActive}">${icon("clock", 13)} Slow</button>` : ""}
        </div>`
      : "";

  const sessionId = st.sessionId || stats.sessionId || "";
  el.innerHTML = `
    <div class="right-head">
      <span class="right-title">Session</span>
      <button class="icon-btn tiny" type="button" data-action="toggle-right" aria-label="Close details panel">${icon("x", 14)}</button>
    </div>
    <div class="right-scroll">
      <section class="side-card context-card">
        <div class="context-top">
          <div class="context-ring-wrap" aria-label="Context usage ${percent.toFixed(1)} percent">
            <svg viewBox="0 0 56 56" width="56" height="56" aria-hidden="true">
              <circle cx="28" cy="28" r="${ringRadius}" class="ring-track"/>
              <circle cx="28" cy="28" r="${ringRadius}" class="ring-value" stroke-dasharray="${dash.toFixed(1)} ${(circumference - dash).toFixed(1)}" transform="rotate(-90 28 28)"/>
            </svg>
            <span class="context-ring-label">${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%</span>
          </div>
          <div class="context-meta">
            <div class="context-model" title="${escAttr(provider ? `${provider}/${st.model?.id || ""}` : modelName)}">${esc(modelName)}</div>
            <div class="context-sub">${usage ? `${fmtTokens(usage.tokens)} / ${fmtTokens(usage.contextWindow)} tokens` : "Context usage unavailable"}</div>
            <div class="context-badges">
              <span class="pill">${esc(st.configuredThinkingLevel || st.thinkingLevel || "auto")}</span>
              ${modePills.join("")}
            </div>
          </div>
        </div>
        ${modeToggles}
      </section>

      <section class="side-grid">
        <div class="mini-stat"><span class="mini-label">Messages</span><span class="mini-value">${stats.totalMessages ?? st.messageCount ?? 0}</span></div>
        <div class="mini-stat"><span class="mini-label">Tool calls</span><span class="mini-value">${stats.toolCalls ?? 0}</span></div>
        <div class="mini-stat"><span class="mini-label">Cost</span><span class="mini-value">${fmtCost(stats.cost || 0)}</span></div>
        <div class="mini-stat"><span class="mini-label">Speed</span><span class="mini-value">${st.tokensPerSecond ? `${Math.round(st.tokensPerSecond)} t/s` : "—"}</span></div>
      </section>

      <section class="side-section">
        <div class="side-section-head"><span>Plan</span><span class="side-count">${allTasks.length || ""}</span></div>
        ${todoHtml}
      </section>

      <section class="side-section">
        <div class="side-section-head"><span>Goal</span></div>
        ${goalHtml}
      </section>

      <section class="side-section">
        <div class="side-section-head"><span>Subagents</span><span class="side-count">${subagents.length || ""}</span></div>
        ${subagentHtml}
      </section>

      <section class="side-section">
        <div class="side-section-head"><span>Changed files</span>${changed && changed.length ? `<span class="side-count">${changed.length}</span>` : ""}</div>
        ${gitHtml}
      </section>

      <section class="side-section session-actions">
        <div class="side-section-head"><span>Session actions</span></div>
        <div class="action-grid">
          <button class="btn small" type="button" data-action="compact-session" ${state.streaming ? "disabled" : ""}>${icon("layers", 13)} Compact</button>
          <button class="btn small" type="button" data-action="fork-session">${icon("gitBranch", 13)} Fork</button>
          <button class="btn small" type="button" data-action="export-session">${icon("download", 13)} Export</button>
          <button class="btn small" type="button" data-action="rename-session">${icon("edit", 13)} Rename</button>
        </div>
      </section>

      <section class="side-section runtime-card">
        <div class="runtime-row">
          <span class="runtime-dot ${state.rpcReady ? "online" : "offline"}"></span>
          <span>${state.rpcReady ? "OMP RPC connected" : "OMP RPC offline"}</span>
        </div>
        <div class="runtime-row mono-dim">
          <span>OMP ${esc(state.ompInfo?.version || "—")}</span>
          <span>·</span>
          <span>protocol v${state.readyInfo?.protocolVersion || "?"}</span>
        </div>
        ${sessionId ? `<div class="session-id-row"><span class="mono-dim" title="${escAttr(sessionId)}">${esc(sessionId.slice(0, 18))}${sessionId.length > 18 ? "…" : ""}</span><button class="icon-btn tiny" type="button" data-action="copy-session-id" title="Copy session ID">${icon("copy", 12)}</button></div>` : ""}
      </section>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* Model helpers                                                       */
/* ------------------------------------------------------------------ */

function modelDisplayName(meta) {
  if (!meta) return "No model";
  const id = meta.id || meta.model || "";
  const provider = meta.provider || "";
  const fromModels = state.modelsData.models.find((m) => m.id === id && (!provider || m.provider === provider));
  if (fromModels?.name) return fromModels.name;
  const pickerRow = state.picker?.rows?.find((r) => r.id === id && (!provider || r.provider === provider));
  if (pickerRow?.name) return pickerRow.name;
  return id || provider || "No model";
}

function modelFullId(meta) {
  if (!meta) return "";
  return `${meta.provider || ""}/${meta.id || meta.model || ""}`.replace(/^\//, "");
}

/* ------------------------------------------------------------------ */
/* Chat rendering                                                      */
/* ------------------------------------------------------------------ */

function blocksFromContent(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.filter((b) => isObj(b));
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  const blocks = blocksFromContent(content);
  const parts = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "thinking" && typeof block.thinking === "string") parts.push(block.thinking);
    else if (block.type === "toolCall") parts.push(`[tool ${block.name || "call"}]`);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n");
}

function imageSrc(block) {
  if (!isObj(block)) return "";
  if (typeof block.data === "string" && typeof block.mimeType === "string") {
    return `data:${block.mimeType};base64,${block.data}`;
  }
  if (isObj(block.source) && typeof block.source.data === "string") {
    const mime = block.source.media_type || block.source.mimeType || "image/png";
    return `data:${mime};base64,${block.source.data}`;
  }
  if (typeof block.image_url === "string") return block.image_url;
  if (isObj(block.image_url) && typeof block.image_url.url === "string") return block.image_url.url;
  return "";
}

function imageBlockData(block) {
  if (!isObj(block)) return null;
  if (typeof block.data === "string") return { data: block.data, mimeType: block.mimeType || "image/png" };
  if (isObj(block.source) && typeof block.source.data === "string") {
    return { data: block.source.data, mimeType: block.source.media_type || "image/png" };
  }
  return null;
}

function extractToolOutput(result) {
  if (!result) return "";
  if (typeof result === "string") return result;
  if (isObj(result)) {
    if (typeof result.output === "string") return result.output;
    if (typeof result.text === "string") return result.text;
    if (Array.isArray(result.content)) {
      const parts = [];
      for (const block of result.content) {
        if (!isObj(block)) continue;
        if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
        else if (block.type === "image") parts.push("[image output]");
      }
      if (parts.length) return parts.join("\n");
    }
    if (isObj(result.partialResult)) return extractToolOutput(result.partialResult);
    if (isObj(result.details) && typeof result.details.output === "string") return result.details.output;
  }
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

function setToolState(id, patch) {
  if (!id) return;
  const prev = state.toolStates.get(id) || {
    id,
    toolName: "",
    args: null,
    status: "pending",
    output: "",
    startedAt: null,
  };
  state.toolStates.set(id, { ...prev, ...patch });
}

function ensureToolStatesFromMessage(message) {
  if (!isObj(message)) return;
  if (message.role === "assistant" && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (isObj(block) && block.type === "toolCall" && block.id) {
        const existing = state.toolStates.get(block.id);
        setToolState(block.id, {
          toolName: block.name || existing?.toolName || "tool",
          args: block.arguments !== undefined ? block.arguments : existing?.args ?? null,
        });
      }
    }
  }
  if (message.role === "toolResult" && message.toolCallId) {
    const output = extractToolOutput(message);
    setToolState(message.toolCallId, {
      toolName: message.toolName || state.toolStates.get(message.toolCallId)?.toolName || "tool",
      status: message.isError ? "error" : "done",
      output,
      finishedAt: Date.now(),
    });
  }
}

function seedToolsFromHistory(messages) {
  for (const message of messages) ensureToolStatesFromMessage(message);
}

function isInternalCustom(message) {
  const type = String(message?.customType || "");
  if (!type) return true;
  if (type === "plan-mode-context" || type === "goal-continuation" || type === "budget-notice") return true;
  if (type === "user_todo_edit" || type === "tool_execution_start" || type === "session_exit") return true;
  if (type.startsWith("tool_approval")) return true;
  if (type === "step-summary") return true;
  return message.display === false;
}

function makeUserItem(raw, id = null) {
  const blocks = blocksFromContent(raw.content);
  const attachments = [];
  const textParts = [];
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") textParts.push(block.text);
    else if (block.type === "image") {
      const data = imageBlockData(block);
      attachments.push({
        kind: "image",
        name: block.name || "Image",
        src: data && data.data.length < 2500000 ? imageSrc(block) : "",
        large: !data || data.data.length >= 2500000,
      });
    }
  }
  return {
    kind: "user",
    id: id || `hist-user-${raw.timestamp || Math.random().toString(36).slice(2)}`,
    blocks,
    text: textParts.join("\n"),
    displayText: null,
    attachments,
    timestamp: raw.timestamp || null,
  };
}

function makeAssistantItem(raw, id = null, live = false) {
  return {
    kind: "assistant",
    id: id || `hist-assistant-${raw.timestamp || Math.random().toString(36).slice(2)}`,
    blocks: blocksFromContent(raw.content),
    meta: {
      provider: raw.provider || "",
      model: raw.model || "",
      api: raw.api || "",
      stopReason: raw.stopReason || "",
      errorMessage: raw.errorMessage || "",
    },
    usage: raw.usage || null,
    duration: raw.duration ?? null,
    ttft: raw.ttft ?? null,
    timestamp: raw.timestamp || null,
    live,
  };
}

function normalizeHistory(rawMessages) {
  const items = [];
  for (const raw of rawMessages) {
    if (!isObj(raw)) continue;
    const role = raw.role;
    if (role === "user") {
      items.push(makeUserItem(raw));
    } else if (role === "assistant") {
      items.push(makeAssistantItem(raw));
    } else if (role === "toolResult") {
      // attached through toolStates
    } else if (role === "custom") {
      if (isInternalCustom(raw)) continue;
      const text = textFromContent(raw.content);
      if (!text) continue;
      items.push({
        kind: "note",
        id: `custom-${raw.timestamp || Math.random().toString(36).slice(2)}`,
        title: raw.customType || "Context",
        text,
        tone: "muted",
      });
    } else if (role === "compactionSummary" || role === "branchSummary") {
      items.push({
        kind: "summary",
        id: `summary-${raw.timestamp || Math.random().toString(36).slice(2)}`,
        title: role === "branchSummary" ? "Branch summary" : "Context compacted",
        text: textFromContent(raw),
      });
    } else if (role === "bashExecution" || role === "pythonExecution") {
      const text = textFromContent(raw) || raw.command || "";
      if (text) {
        items.push({
          kind: "command",
          id: `exec-${raw.timestamp || Math.random().toString(36).slice(2)}`,
          title: role === "bashExecution" ? "bash" : "python",
          text,
        });
      }
    } else if (role === "developer") {
      // system/developer instructions are not part of the visible thread
    } else if (role === "hookMessage" || role === "fileMention") {
      // legacy/hidden context
    }
  }
  return items;
}

function toolIconName(name) {
  const map = {
    bash: "terminal",
    read: "file",
    edit: "edit",
    write: "fileCode",
    ast_edit: "edit",
    grep: "search",
    glob: "folderOpen",
    find: "search",
    task: "bot",
    todo: "list",
    web_search: "globe",
    ask: "message",
    eval: "code",
    wait: "clock",
    lsp: "code",
    browser: "globe",
    computer: "maximize",
    dsm: "cpu",
  };
  return map[name] || "wrench";
}

function toolArgSummary(name, args) {
  if (args === null || args === undefined) return "";
  let obj = args;
  if (typeof args === "string") {
    try {
      obj = JSON.parse(args);
    } catch {
      return args.slice(0, 100);
    }
  }
  if (!isObj(obj)) return String(obj).slice(0, 100);
  const candidates = [
    "command",
    "path",
    "file_path",
    "filePath",
    "pattern",
    "query",
    "url",
    "question",
    "description",
    "name",
    "intent",
    "topic",
  ];
  for (const key of candidates) {
    if (typeof obj[key] === "string" && obj[key].trim()) {
      return obj[key].replace(/\s+/g, " ").slice(0, 110);
    }
  }
  const keys = Object.keys(obj);
  if (!keys.length) return "";
  return keys
    .slice(0, 2)
    .map((k) => `${k}: ${String(obj[k]).slice(0, 36)}`)
    .join(" · ");
}

function toolCallView(block) {
  const id = block.id || "";
  const stateEntry = state.toolStates.get(id) || {};
  const name = stateEntry.toolName || block.name || "tool";
  const args = stateEntry.args !== undefined && stateEntry.args !== null ? stateEntry.args : block.arguments;
  const status = stateEntry.status || "pending";
  const output = stateEntry.output || "";
  const isErr = status === "error" || block.isError === true;
  const summary = toolArgSummary(name, args);
  const statusIcon =
    status === "running" || status === "pending"
      ? icon("loader", 13, "spin")
      : isErr
        ? icon("circleAlert", 13)
        : icon("checkCircle", 13);
  const statusLabel = status === "running" ? "running" : status === "pending" ? "queued" : isErr ? "failed" : "done";
  let argsText = "";
  if (args !== undefined && args !== null) {
    if (typeof args === "string") argsText = args;
    else argsText = JSON.stringify(args, null, 2);
  }
  const outputText = output.length > 24000 ? `${output.slice(0, 24000)}\n\n… output truncated in this view. The full result remains in the session.` : output;
  return {
    id,
    name,
    status,
    isErr,
    summary,
    statusIcon,
    statusLabel,
    argsText,
    outputText,
    displayOutput: status === "running" && !outputText ? "Waiting for output…" : outputText || "(no output yet)",
  };
}

function renderToolCall(block, index = 0) {
  const v = toolCallView(block);
  return `<details class="tool-card${v.isErr ? " error" : ""}${v.status === "running" ? " running" : ""}" data-block="${index}" data-block-type="tool" data-tool-id="${escAttr(v.id)}"${v.isErr ? " open" : ""}>
    <summary class="tool-summary">
      <span class="tool-icon">${icon(toolIconName(v.name), 14)}</span>
      <span class="tool-name">${esc(v.name)}</span>
      ${v.summary ? `<span class="tool-arg">${esc(v.summary)}</span>` : ""}
      <span class="tool-status ${escAttr(v.status)}">${v.statusIcon}<span>${v.statusLabel}</span></span>
    </summary>
    <div class="tool-body">
      ${v.argsText ? `<div class="tool-section-label">Input</div><pre class="tool-args">${esc(v.argsText)}</pre>` : ""}
      <div class="tool-section-label">${v.isErr ? "Error" : "Output"}</div>
      <pre class="tool-output">${esc(v.displayOutput)}</pre>
    </div>
  </details>`;
}

function renderThinkingBlock(block, live, index = 0) {
  const thinking = String(block.thinking || "").trim();
  if (!thinking) return "";
  const summary = live ? "Thinking…" : "Thought process";
  return `<details class="thinking-block${live ? " live" : ""}" data-block="${index}" data-block-type="thinking"${live ? " open" : ""}>
    <summary>${icon("brain", 13)}<span>${summary}</span>${live ? `<span class="thinking-spinner">${icon("loader", 12, "spin")}</span>` : ""}${icon("chevronDown", 12, "chevron")}</summary>
    <div class="thinking-body md">${renderMarkdown(thinking)}</div>
  </details>`;
}

function renderUsageFooter(item) {
  const usage = item.usage;
  const parts = [];
  if (usage) {
    if (usage.input || usage.output) parts.push(`${fmtTokens(usage.input || 0)} in · ${fmtTokens(usage.output || 0)} out`);
    if (usage.cacheRead) parts.push(`${fmtTokens(usage.cacheRead)} cache`);
    const cost = usage.cost?.total ?? 0;
    if (cost) parts.push(fmtCost(cost));
  }
  if (item.duration) parts.push(fmtDuration(item.duration));
  if (!parts.length) return "";
  return `<div class="msg-usage">${parts.map((p) => `<span>${esc(p)}</span>`).join('<span class="dot">·</span>')}</div>`;
}

function renderUserItem(item) {
  const text = item.displayText ?? item.text ?? "";
  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  const attachmentHtml = attachments.length
    ? `<div class="user-attachments">${attachments
        .map((att) => {
          if (att.kind === "image") {
            if (att.src) {
              return `<button class="user-image" type="button" data-action="view-image" data-src="${escAttr(att.src)}" title="Open image"><img src="${escAttr(att.src)}" alt="${escAttr(att.name || "Attached image")}" loading="lazy" /></button>`;
            }
            return `<span class="attachment-chip">${icon("image", 13)} ${esc(att.name || "Image")}${att.large ? " (large)" : ""}</span>`;
          }
          return `<button class="attachment-chip" type="button" data-action="open-workspace-file" data-path="${escAttr(att.path || att.name || "")}">${icon("file", 13)} ${esc(att.name || "File")}</button>`;
        })
        .join("")}</div>`
    : "";
  const body = text ? `<div class="md user-text">${renderMarkdown(text)}</div>` : "";
  return `<article class="msg user" data-msg-id="${escAttr(item.id)}">
    <div class="user-bubble">
      ${attachmentHtml}
      ${body}
    </div>
    <div class="user-meta">
      ${item.timestamp ? `<span>${esc(fmtClock(item.timestamp))}</span>` : ""}
      <button class="icon-btn tiny copy-hover" type="button" data-action="copy-message" title="Copy message">${icon("copy", 12)}</button>
    </div>
  </article>`;
}

function renderAssistantItem(item) {
  const blocks = Array.isArray(item.blocks) ? item.blocks : [];
  const bodyParts = [];
  let hasTool = false;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (!isObj(block)) continue;
    if (block.type === "thinking") bodyParts.push(renderThinkingBlock(block, item.live, index));
    else if (block.type === "text" && block.text) bodyParts.push(`<div class="md" data-block="${index}" data-block-type="text">${renderMarkdown(block.text)}</div>`);
    else if (block.type === "toolCall") {
      hasTool = true;
      bodyParts.push(renderToolCall(block, index));
    } else if (block.type === "image") {
      const src = imageSrc(block);
      bodyParts.push(src ? `<img class="msg-image" data-block="${index}" data-block-type="image" src="${escAttr(src)}" alt="Assistant image output" loading="lazy" />` : `<div class="attachment-chip" data-block="${index}" data-block-type="image">${icon("image", 13)} Image output</div>`);
    }
  }
  const body = bodyParts.filter(Boolean).join("");
  const liveEmpty = item.live && !body;
  const errorBanner =
    item.meta?.stopReason === "error"
      ? `<div class="msg-error">${icon("circleAlert", 14)}<span>${esc(item.meta.errorMessage || "The provider ended this turn with an error.")}</span></div>`
      : "";
  const modelName = modelDisplayName({ provider: item.meta?.provider, id: item.meta?.model });
  const providerLine = item.meta?.provider && item.meta?.model ? `${item.meta.provider}/${item.meta.model}` : "";
  return `<article class="msg assistant${item.live ? " live" : ""}" data-msg-id="${escAttr(item.id)}">
    <div class="assistant-head">
      <span class="assistant-avatar">${logoMark(22)}</span>
      <span class="assistant-name">OMP</span>
      ${modelName ? `<span class="assistant-model" title="${escAttr(providerLine)}">${esc(modelName)}</span>` : ""}
      ${item.timestamp ? `<span class="assistant-time">${esc(fmtClock(item.timestamp))}</span>` : ""}
      <span class="assistant-head-spacer"></span>
      ${!item.live && !liveEmpty ? `<button class="icon-btn tiny copy-hover" type="button" data-action="copy-message" title="Copy reply">${icon("copy", 13)}</button>` : ""}
    </div>
    <div class="assistant-body">
      ${body}
      ${item.live && !liveEmpty ? `<span class="stream-cursor" data-extra="cursor" aria-hidden="true"></span>` : ""}
      ${liveEmpty ? `<div class="typing-row" data-extra="typing"><span class="typing-dots"><i></i><i></i><i></i></span><span>${item.meta?.model ? "Thinking" : "Starting"}</span></div>` : ""}
      ${errorBanner}
      ${!item.live ? renderUsageFooter(item) : ""}
    </div>
  </article>`;
}

function renderNoticeItem(item) {
  if (item.kind === "command") {
    const text = String(item.text || "");
    return `<article class="thread-card command-card" data-msg-id="${escAttr(item.id)}">
      <div class="thread-card-head">${icon("terminal", 14)}<span>${esc(item.title || "command")}</span></div>
      <pre class="thread-card-pre">${esc(text.length > 12000 ? `${text.slice(0, 12000)}\n…` : text)}</pre>
    </article>`;
  }
  if (item.kind === "summary") {
    return `<article class="thread-divider" data-msg-id="${escAttr(item.id)}">
      <span class="divider-line"></span>
      <details class="summary-details"><summary>${icon("layers", 13)} ${esc(item.title || "Context summary")}</summary><div class="summary-body md">${renderMarkdown(item.text || "")}</div></details>
      <span class="divider-line"></span>
    </article>`;
  }
  return `<article class="thread-note" data-msg-id="${escAttr(item.id)}">
    ${icon("info", 13)}<span>${esc(item.text || "")}</span>
  </article>`;
}

function renderWelcome() {
  if (state.runtimeError) {
    return `<div class="welcome">
      <div class="welcome-card error-card">
        <div class="welcome-error-icon">${icon("circleAlert", 22)}</div>
        <h2>OMP runtime is not connected</h2>
        <p>The local OMP process exited or could not start. Your sessions and workspace are untouched.</p>
        <pre class="error-detail">${esc(state.runtimeError.length > 1200 ? state.runtimeError.slice(0, 1200) + "…" : state.runtimeError)}</pre>
        <div class="welcome-actions">
          <button class="btn primary" type="button" data-action="restart-runtime">${icon("refresh", 15)} Restart runtime</button>
          <button class="btn" type="button" data-action="open-about">${icon("info", 15)} About</button>
        </div>
      </div>
    </div>`;
  }
  const lockup = `<div class="welcome-lockup">
      ${logoMark(108)}
      <div class="welcome-lockup-text">
        ${logoWordmark()}
        <span class="welcome-version">${esc(state.ompInfo?.version ? `v${state.ompInfo.version}` : `studio v${state.appInfo?.version || "0.1.0"}`)}</span>
      </div>
    </div>`;
  if (!state.rpcReady) {
    return `<div class="welcome">
      ${lockup}
      <h1>Starting your workspace</h1>
      <p class="welcome-sub">${state.runtimeStarting ? `Launching OMP in <code>${esc(shortPath(state.cwd || "…"))}</code>.` : "Waiting for the local bridge."}</p>
      <div class="welcome-loader"><span class="typing-dots"><i></i><i></i><i></i></span></div>
      <div class="welcome-foot">Unofficial project by Duckware Foundation (duckware.online). Not affiliated with oh-my-pi.</div>
    </div>`;
  }
  const suggestions = [
    {
      title: "Map this codebase",
      desc: "Trace the structure, entry points, and build steps.",
      prompt: "Map this codebase. Give me the architecture, entry points, and how to run it.",
      icon: "map",
    },
    {
      title: "Fix a failing test",
      desc: "Run the tests, find the failure, patch the cause.",
      prompt: "Run the tests, find what fails, and fix the root cause.",
      icon: "wrench",
    },
    {
      title: "Review my changes",
      desc: "Read the working diff and flag real risks.",
      prompt: "Review my uncommitted changes and flag real risks.",
      icon: "gitBranch",
    },
    {
      title: "Sketch a plan",
      desc: "Design the change before editing files.",
      prompt: "Plan the next change before touching any files.",
      icon: "target",
    },
  ];
  return `<div class="welcome">
    ${lockup}
    <h1>What are we building?</h1>
    <p class="welcome-sub">Working in <code>${esc(shortPath(state.cwd || "your workspace"))}</code>. Models, tools, and credentials come from your OMP profile.</p>
    <div class="suggest-grid">
      ${suggestions
        .map(
          (s) => `<button class="suggest-card" type="button" data-action="suggest" data-prompt="${escAttr(s.prompt)}">
            <span class="suggest-icon">${icon(s.icon, 17)}</span>
            <span class="suggest-body"><strong>${esc(s.title)}</strong><span>${esc(s.desc)}</span></span>
            ${icon("arrowRight", 14, "suggest-arrow")}
          </button>`,
        )
        .join("")}
    </div>
    <div class="welcome-foot">Unofficial project by Duckware Foundation (duckware.online). Not affiliated with oh-my-pi.</div>
  </div>`;
}

function htmlToElement(html) {
  const template = document.createElement("template");
  template.innerHTML = String(html || "").trim();
  return template.content.firstElementChild;
}

function patchThinkingNode(node, block, live) {
  const thinking = String(block.thinking || "").trim();
  const summary = live ? "Thinking…" : "Thought process";
  node.classList.toggle("live", Boolean(live));
  const summaryEl = node.querySelector("summary");
  if (summaryEl) {
    const label = summaryEl.querySelector("span:not(.thinking-spinner)");
    if (label && label.textContent !== summary) label.textContent = summary;
    const spinner = summaryEl.querySelector(".thinking-spinner");
    if (live && !spinner) {
      const chevron = summaryEl.querySelector(".chevron");
      const spin = icon("loader", 12, "spin");
      if (chevron) chevron.insertAdjacentHTML("beforebegin", `<span class="thinking-spinner">${spin}</span>`);
      else summaryEl.insertAdjacentHTML("beforeend", `<span class="thinking-spinner">${spin}</span>`);
    } else if (!live && spinner) {
      spinner.remove();
    }
  }
  if (node._rawThinking !== thinking) {
    node._rawThinking = thinking;
    const body = node.querySelector(".thinking-body");
    if (body) {
      if (live) { body.textContent = thinking; body.style.whiteSpace = "pre-wrap"; }
      else { body.innerHTML = renderMarkdown(thinking); body.style.whiteSpace = ""; }
    }
  }
}

function patchTextBlock(node, block) {
  if (node._rawText === block.text) return;
  node._rawText = block.text;
  const live = !!node.closest?.(".msg.assistant.live");
  if (live) {
    node.textContent = block.text;
    node.style.whiteSpace = "pre-wrap";
  } else {
    node.innerHTML = renderMarkdown(block.text);
    node.style.whiteSpace = "";
  }
}

function patchToolNode(node, block) {
  const v = toolCallView(block);
  node.classList.toggle("error", v.isErr);
  node.classList.toggle("running", v.status === "running");
  if (v.isErr) node.open = true;
  node.dataset.toolId = v.id;
  const nameEl = node.querySelector(".tool-name");
  if (nameEl && nameEl.textContent !== v.name) {
    nameEl.textContent = v.name;
    const iconEl = node.querySelector(".tool-icon");
    if (iconEl) iconEl.innerHTML = icon(toolIconName(v.name), 14);
  }
  const argEl = node.querySelector(".tool-arg");
  if (v.summary) {
    if (argEl) {
      if (argEl.textContent !== v.summary) argEl.textContent = v.summary;
    } else if (nameEl) {
      nameEl.insertAdjacentHTML("afterend", `<span class="tool-arg">${esc(v.summary)}</span>`);
    }
  } else if (argEl) {
    argEl.remove();
  }
  if (node._toolStatus !== v.status) {
    node._toolStatus = v.status;
    const statusEl = node.querySelector(".tool-status");
    if (statusEl) {
      statusEl.className = `tool-status ${v.status}`;
      statusEl.innerHTML = `${v.statusIcon}<span>${v.statusLabel}</span>`;
    }
  }
  const body = node.querySelector(".tool-body");
  if (body) {
    const argsPre = node.querySelector(".tool-args");
    if (v.argsText) {
      if (argsPre) {
        if (argsPre.textContent !== v.argsText) argsPre.textContent = v.argsText;
      } else {
        body.insertAdjacentHTML("afterbegin", `<div class="tool-section-label">Input</div><pre class="tool-args">${esc(v.argsText)}</pre>`);
      }
    } else if (argsPre) {
      argsPre.previousElementSibling?.remove();
      argsPre.remove();
    }
    const outputPre = node.querySelector(".tool-output");
    if (outputPre && outputPre.textContent !== v.displayOutput) outputPre.textContent = v.displayOutput;
    const label = body.querySelector(".tool-section-label:last-of-type");
    if (label && label.textContent !== (v.isErr ? "Error" : "Output")) label.textContent = v.isErr ? "Error" : "Output";
  }
}

function patchAssistantNode(node, item) {
  const body = node.querySelector(".assistant-body");
  if (!body) return false;
  node.classList.toggle("live", Boolean(item.live));
  const blocks = Array.isArray(item.blocks) ? item.blocks : [];
  const existing = new Map();
  for (const child of [...body.children]) {
    if (child.dataset.block !== undefined) existing.set(Number(child.dataset.block), child);
  }
  const keep = new Set();
  let liveEmpty = true;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (!isObj(block)) continue;
    const type =
      block.type === "thinking"
        ? "thinking"
        : block.type === "text" && block.text
          ? "text"
          : block.type === "toolCall"
            ? "tool"
            : block.type === "image"
              ? "image"
              : "";
    if (!type) continue;
    if (type === "thinking" && !String(block.thinking || "").trim()) continue;
    liveEmpty = false;
    keep.add(index);
    const current = existing.get(index);
    if (current && current.dataset.blockType === type) {
      if (type === "thinking") patchThinkingNode(current, block, item.live);
      else if (type === "text") patchTextBlock(current, block);
      else if (type === "tool") patchToolNode(current, block);
      else if (type === "image") {
        const src = imageSrc(block);
        if (src && current.tagName === "IMG" && current.getAttribute("src") !== src) current.setAttribute("src", src);
      }
      continue;
    }
    if (current) current.remove();
    let html = "";
    if (type === "thinking") html = renderThinkingBlock(block, item.live, index);
    else if (type === "text") html = `<div class="md" data-block="${index}" data-block-type="text">${renderMarkdown(block.text)}</div>`;
    else if (type === "tool") html = renderToolCall(block, index);
    else if (type === "image") {
      const src = imageSrc(block);
      html = src
        ? `<img class="msg-image" data-block="${index}" data-block-type="image" src="${escAttr(src)}" alt="Assistant image output" loading="lazy" />`
        : `<div class="attachment-chip" data-block="${index}" data-block-type="image">${icon("image", 13)} Image output</div>`;
    }
    const fresh = htmlToElement(html);
    if (!fresh) continue;
    fresh.classList.add("block-enter");
    let positioned = false;
    for (const child of body.children) {
      if (child.dataset.block !== undefined && Number(child.dataset.block) > index) {
        body.insertBefore(fresh, child);
        positioned = true;
        break;
      }
    }
    if (!positioned) body.appendChild(fresh);
  }
  for (const child of [...body.children]) {
    if (child.dataset.block !== undefined && !keep.has(Number(child.dataset.block))) child.remove();
    else if (child.dataset.extra && child.dataset.extra !== "cursor") child.remove();
  }
  let cursorEl = body.querySelector('[data-extra="cursor"]');
  if (item.live && !liveEmpty) {
    if (!cursorEl) {
      cursorEl = htmlToElement(`<span class="stream-cursor" data-extra="cursor" aria-hidden="true"></span>`);
      body.appendChild(cursorEl);
    } else if (body.lastElementChild !== cursorEl) {
      body.appendChild(cursorEl);
    }
  } else if (cursorEl) {
    cursorEl.remove();
  }
  const addExtra = (key, html) => {
    if (!html) return;
    const el = htmlToElement(html);
    if (el) {
      el.dataset.extra = key;
      body.appendChild(el);
    }
  };
  if (liveEmpty) {
    addExtra("typing", `<div class="typing-row"><span class="typing-dots"><i></i><i></i><i></i></span><span>${item.meta?.model ? "Thinking" : "Starting"}</span></div>`);
  }
  if (item.meta?.stopReason === "error") {
    addExtra("error", `<div class="msg-error">${icon("circleAlert", 14)}<span>${esc(item.meta.errorMessage || "The provider ended this turn with an error.")}</span></div>`);
  }
  if (!item.live) addExtra("usage", renderUsageFooter(item));
  return true;
}

function renderMessages(options = {}) {
  const inner = $("#messages");
  const scroller = $("#chat-scroll");
  if (!inner || !scroller) return;
  const wasNearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
  const messages = state.messages;
  const running = state.streaming || state.agentActive || state.activePrompts.size > 0;
  const hasLiveAssistant = messages.some((m) => m.kind === "assistant" && m.live);
  const parts = [];
  const addPart = (key, html, extra = {}) => {
    if (html) parts.push({ key, html, ...extra });
  };

  if (!messages.length && !running) {
    addPart("welcome", renderWelcome(), { enter: false });
  } else {
    const start = Math.max(0, messages.length - state.visibleLimit);
    const visible = messages.slice(start);
    if (start > 0) {
      addPart(
        "load-earlier",
        `<div class="load-earlier"><button class="btn small" type="button" data-action="load-earlier">${icon("chevronUp", 13)} Load ${Math.min(120, start)} earlier messages</button></div>`,
        { enter: false },
      );
    }
    for (const item of visible) {
      const key = item.id ? `item-${item.id}` : `item-${item.kind}-${parts.length}`;
      if (item.kind === "user") addPart(key, renderUserItem(item), { item });
      else if (item.kind === "assistant") addPart(key, renderAssistantItem(item), { item });
      else addPart(key, renderNoticeItem(item), { item });
    }
    if (running && !hasLiveAssistant) {
      addPart(
        "live-placeholder",
        `<article class="msg assistant live"><div class="assistant-head"><span class="assistant-avatar">${logoMark(22)}</span><span class="assistant-name">OMP</span><span class="assistant-model">${esc(state.rpcState?.model ? modelDisplayName(state.rpcState.model) : "")}</span></div><div class="assistant-body"><div class="typing-row"><span class="typing-dots"><i></i><i></i><i></i></span><span>${state.activePrompts.size ? "Thinking" : "Working"}</span></div></div></article>`,
        { enter: false },
      );
    }
    if (state.compacting) {
      addPart("compacting", `<div class="thread-note">${icon("loader", 13, "spin")}<span>Compacting context…</span></div>`, { enter: false });
    }
    if (state.runtimeError && messages.length) {
      addPart(
        "runtime-error",
        `<div class="thread-card error-inline">${icon("circleAlert", 15)}<div><strong>OMP runtime disconnected</strong><p>${esc(state.runtimeError)}</p><button class="btn small" type="button" data-action="restart-runtime">${icon("refresh", 13)} Restart runtime</button></div></div>`,
        { enter: false },
      );
    }
  }

  const existing = new Map();
  for (const child of [...inner.children]) {
    if (child.dataset.renderKey) existing.set(child.dataset.renderKey, child);
  }
  const finalNodes = [];
  for (const part of parts) {
    let node = existing.get(part.key) || null;
    let patched = false;
    if (node && part.item && part.item.kind === "assistant" && part.item.live && node.classList.contains("live")) {
      patched = patchAssistantNode(node, part.item);
    }
    if (!patched) {
      if (!node || node._lastHtml !== part.html) {
        const fresh = htmlToElement(part.html);
        if (!fresh) continue;
        fresh.dataset.renderKey = part.key;
        if (part.item?.id) fresh.dataset.msgId = part.item.id;
        fresh._lastHtml = part.html;
        if (!node && part.enter !== false) fresh.classList.add("enter");
        node = fresh;
      }
    }
    finalNodes.push(node);
  }
  const wanted = new Set(finalNodes);
  for (const child of [...inner.children]) {
    if (!wanted.has(child)) child.remove();
  }
  for (let i = 0; i < finalNodes.length; i++) {
    const node = finalNodes[i];
    const current = inner.children[i] || null;
    if (current !== node) inner.insertBefore(node, current);
  }
  if (wasNearBottom || options.forceScroll) {
    scroller.scrollTop = scroller.scrollHeight;
  }
}

function syncLiveStats() {
  const st = state.rpcState || (state.rpcState = {});
  const stats = state.sessionStats || (state.sessionStats = {});
  const toolCalls = state.toolStates.size;
  if (toolCalls > 0) stats.toolCalls = Math.max(Number(stats.toolCalls || 0), toolCalls);
  const assistantMsgs = state.messages.filter((m) => m.kind === "assistant");
  const userMsgs = state.messages.filter((m) => m.kind === "user");
  stats.totalMessages = Math.max(Number(stats.totalMessages || 0), assistantMsgs.length + userMsgs.length);
  let cost = 0;
  let outTokens = 0;
  let dur = 0;
  for (const m of assistantMsgs) {
    if (m.usage) {
      cost += Number(m.usage.cost?.total || 0);
      outTokens += Number(m.usage.output || 0);
    }
    if (m.duration) dur += Number(m.duration || 0);
  }
  if (cost > 0) stats.cost = cost;
  if (dur > 0 && outTokens > 0) st.tokensPerSecond = outTokens / (dur / 1000);
  else if ((state.streaming || state.agentActive) && state.streamStartedAt && state.streamOutChars > 0) {
    const sec = Math.max(0.2, (Date.now() - state.streamStartedAt) / 1000);
    st.tokensPerSecond = (state.streamOutChars / 4) / sec; // rough live estimate
  } else if (!state.streaming && !state.agentActive && !st.tokensPerSecond) {
    st.tokensPerSecond = 0;
  }
  const last = [...assistantMsgs].reverse().find((m) => m.usage);
  if (last?.usage) {
    const u = last.usage;
    const contextWindow = Number(st.model?.contextWindow || stats.contextUsage?.contextWindow || 0);
    const tokens = Number(u.totalTokens || (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0));
    if (contextWindow && tokens) {
      stats.contextUsage = { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
    }
  }
}

function renderLiveStats() {
  syncLiveStats();
  const st = state.rpcState || {};
  const stats = state.sessionStats || {};
  const pairs = [
    ["Messages", stats.totalMessages ?? st.messageCount ?? 0],
    ["Tool calls", stats.toolCalls ?? 0],
    ["Cost", fmtCost(stats.cost || 0)],
    ["Speed", st.tokensPerSecond ? `${Math.round(st.tokensPerSecond)} t/s` : "—"],
  ];
  const values = $$("#right-panel .mini-stat .mini-value");
  if (values.length === pairs.length) {
    pairs.forEach(([, v], i) => { values[i].textContent = String(v); });
  }
  const ring = $("#right-panel .context-ring-label");
  const usage = st.contextUsage || stats.contextUsage || null;
  if (ring && usage?.contextWindow) {
    const percent = Math.min(100, Number(usage.percent || (usage.tokens / usage.contextWindow) * 100) || 0);
    ring.textContent = percent < 10 ? `${percent.toFixed(1)}%` : `${Math.round(percent)}%`;
    const circle = $("#right-panel .ring-value");
    if (circle) {
      const r = 22; const c = 2 * Math.PI * r; const d = (percent / 100) * c;
      circle.setAttribute("stroke-dasharray", `${d.toFixed(1)} ${(c - d).toFixed(1)}`);
    }
    const sub = $("#right-panel .context-sub");
    if (sub) sub.textContent = `${fmtTokens(usage.tokens)} / ${fmtTokens(usage.contextWindow)} tokens`;
  }
  const working = $("#right-panel .pill.live");
  const badges = $("#right-panel .context-badges");
  if (badges && (state.streaming || state.agentActive) && !working) {
    badges.insertAdjacentHTML("beforeend", '<span class="pill amber live"><span class="pulse-dot"></span>Working</span>');
  } else if (working && !(state.streaming || state.agentActive)) {
    working.remove();
  }
}

function flushChatRender() {
  chatRenderQueued = false;
  if (chatRenderQueuedTimer) {
    clearTimeout(chatRenderQueuedTimer);
    chatRenderQueuedTimer = null;
  }
  if (state.view === "chat") renderMessages();
  renderLiveStats();
}

function scheduleChatRender(immediate = false) {
  if (chatRenderQueued) return;
  chatRenderQueued = true;
  const run = () => {
    chatRenderQueued = false;
    chatRenderQueuedTimer = null;
    if (state.view === "chat") renderMessages();
    renderLiveStats();
  };
  if (immediate) {
    // Coalesce to next paint; avoids flooding the webview with sync layout on every token.
    requestAnimationFrame(run);
    return;
  }
  requestAnimationFrame(run);
}

function queueChipsHtml() {
  const { steering, followUp } = state.queue || {};
  if (!steering.length && !followUp.length) return "";
  const chip = (text, queue) => `<span class="queue-chip">
    <span class="queue-type">${queue === "steering" ? "Steer" : "Follow-up"}</span>
    <span class="queue-text">${esc(text)}</span>
    ${queue === "followUp" ? `<button class="icon-btn tiny" type="button" data-action="promote-queued" data-text="${escAttr(text)}" title="Promote to steering">${icon("arrowUp", 12)}</button>` : ""}
    <button class="icon-btn tiny" type="button" data-action="remove-queued" data-queue="${queue}" data-text="${escAttr(text)}" title="Remove queued message">${icon("x", 12)}</button>
  </span>`;
  return `<div class="queue-bar">${steering.map((t) => chip(t, "steering")).join("")}${followUp.map((t) => chip(t, "followUp")).join("")}</div>`;
}

function renderComposer() {
  const el = $("#composer-wrap");
  if (!el) return;
  const active = document.activeElement;
  const hadTextareaFocus = active && active.id === "prompt-input";
  const selStart = hadTextareaFocus ? active.selectionStart : null;
  const selEnd = hadTextareaFocus ? active.selectionEnd : null;
  const st = state.rpcState || {};
  const running = state.streaming || state.agentActive || state.activePrompts.size > 0;
  const streaming = state.streaming || state.agentActive;
  const hasContent = state.composer.text.trim().length > 0 || state.composer.attachments.length > 0;
  const canSend = state.rpcReady && hasContent;
  const modelLabel = st.model ? modelDisplayName(st.model) : "No model";
  const thinkingLabel = st.configuredThinkingLevel || st.thinkingLevel || "auto";
  const attachments = state.composer.attachments || [];
  const attachHtml = attachments.length
    ? `<div class="composer-attachments">${attachments
        .map((att, index) => {
          const preview = att.kind === "image" && att.previewUrl ? `<img src="${escAttr(att.previewUrl)}" alt="" />` : icon(att.kind === "image" ? "image" : "file", 13);
          return `<span class="composer-attachment">
            ${preview}
            <span class="composer-attachment-name">${esc(att.name)}</span>
            <span class="composer-attachment-size">${fmtBytes(att.size || 0)}</span>
            <button class="icon-btn tiny" type="button" data-action="remove-attachment" data-index="${index}" aria-label="Remove ${escAttr(att.name)}">${icon("x", 12)}</button>
          </span>`;
        })
        .join("")}</div>`
    : "";

  el.innerHTML = `
    ${queueChipsHtml()}
    <div class="composer${running ? " is-running" : ""}">
      <div class="composer-popover" id="composer-popover" hidden></div>
      ${attachHtml}
      <textarea id="prompt-input" class="composer-input" rows="1" placeholder="${escAttr(state.rpcReady ? (running ? "Queue a follow-up, or stop the run…" : "Ask OMP to build, fix, or explain…") : "Waiting for OMP runtime…")}" aria-label="Message OMP" ${!state.rpcReady ? "disabled" : ""}>${esc(state.composer.text)}</textarea>
      <div class="composer-bar">
        <div class="composer-tools">
          <button class="icon-btn" type="button" data-action="attach" aria-label="Attach image or text file" title="Attach image or text file" ${!state.rpcReady ? "disabled" : ""}>${icon("paperclip", 16)}</button>
          <button class="chip-btn model-chip" type="button" data-action="toggle-model-menu" aria-haspopup="menu" aria-expanded="${state.popover?.type === "model"}" title="Change model">
            ${icon("cpu", 14)}
            <span>${esc(modelLabel)}</span>
            ${icon("chevronsUpDown", 12)}
          </button>
          <button class="chip-btn" type="button" data-action="toggle-thinking-menu" aria-haspopup="menu" aria-expanded="${state.popover?.type === "thinking"}" title="Thinking level">
            ${icon("brain", 14)}
            <span>${esc(thinkingLabel)}</span>
            ${icon("chevronDown", 12)}
          </button>
          <button class="chip-btn${st.planModeEnabled ? " active" : ""}" type="button" data-action="toggle-plan" aria-pressed="${st.planModeEnabled === true}" title="Toggle plan mode" ${!state.rpcReady || streaming ? "disabled" : ""}>
            ${icon("map", 14)}
            <span>Plan</span>
          </button>
        </div>
        <div class="composer-send-area">
          ${running ? `<span class="composer-hint">Enter queues follow-up · ${MOD}+Enter steers</span>` : `<span class="composer-hint">Shift+Enter for newline</span>`}
          ${
            running
              ? `<button class="send-btn stop" type="button" data-action="stop-run" aria-label="Stop run" title="Stop run">${icon("square", 15)}</button>`
              : `<button class="send-btn" type="button" data-action="send-prompt" aria-label="Send message" title="Send message" ${!canSend ? "disabled" : ""}>${icon("arrowUp", 17)}</button>`
          }
        </div>
      </div>
    </div>
    <input type="file" id="file-input" class="sr-only" multiple tabindex="-1" aria-hidden="true" />
    <div class="composer-foot">
      <span class="composer-foot-dot ${state.rpcReady ? "online" : "offline"}"></span>
      <span>${state.rpcReady ? "OMP runtime ready" : "OMP runtime offline"}${st.model ? ` · ${esc(modelFullId(st.model))}` : ""}</span>
    </div>`;

  const ta = $("#prompt-input");
  if (ta) {
    if (hadTextareaFocus || state.composer.focusAfterRender) {
      state.composer.focusAfterRender = false;
      ta.focus();
      try {
        const pos = selStart ?? state.composer.text.length;
        ta.setSelectionRange(pos, selEnd ?? pos);
      } catch {
        // ignore
      }
    }
    autosizeComposer();
  }
  renderComposerPopover();
}

function autosizeComposer() {
  const ta = $("#prompt-input");
  if (!ta) return;
  ta.style.height = "auto";
  const next = Math.min(Math.max(ta.scrollHeight, 24), 260);
  ta.style.height = `${next}px`;
}

function filterCommands(query) {
  const q = String(query || "").toLowerCase();
  const commands = Array.isArray(state.commands) ? state.commands : [];
  const rows = commands.filter((cmd) => {
    if (!q) return true;
    const name = String(cmd.name || "").toLowerCase();
    const aliases = Array.isArray(cmd.aliases) ? cmd.aliases.join(" ").toLowerCase() : "";
    const desc = String(cmd.description || "").toLowerCase();
    return name.includes(q) || aliases.includes(q) || desc.includes(q);
  });
  rows.sort((a, b) => {
    const an = String(a.name || "");
    const bn = String(b.name || "");
    const ap = an.toLowerCase().startsWith(q) ? 0 : 1;
    const bp = bn.toLowerCase().startsWith(q) ? 0 : 1;
    if (ap !== bp) return ap - bp;
    return an.localeCompare(bn);
  });
  return rows;
}

function renderComposerPopover() {
  const el = $("#composer-popover");
  if (!el) return;
  const popup = state.composer.popup;
  if (!popup) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  if (popup.type === "slash") {
    const rows = filterCommands(popup.query).slice(0, 12);
    state.composer.popupIndex = Math.min(Math.max(0, state.composer.popupIndex), Math.max(0, rows.length - 1));
    el.innerHTML = `<div class="popup-head"><span>Commands</span><span class="popup-hint">↑↓ navigate · Enter select · Esc close</span></div>
      ${
        rows.length
          ? rows
              .map(
                (cmd, idx) => `<button class="popup-row${idx === state.composer.popupIndex ? " active" : ""}" type="button" data-action="pick-popup" data-index="${idx}">
                  <span class="popup-glyph">${icon("command", 14)}</span>
                  <span class="popup-main"><span class="popup-title">/${esc(cmd.name || "")}</span><span class="popup-desc">${esc(cmd.description || "Slash command")}</span></span>
                  ${cmd.source ? `<span class="pill tiny">${esc(cmd.source)}</span>` : ""}
                </button>`,
              )
              .join("")
          : `<div class="popup-empty">No slash command matches “${esc(popup.query)}”.</div>`
      }`;
  } else if (popup.type === "mention") {
    const rows = popup.items || [];
    state.composer.popupIndex = Math.min(Math.max(0, state.composer.popupIndex), Math.max(0, rows.length - 1));
    el.innerHTML = `<div class="popup-head"><span>Workspace files</span><span class="popup-hint">↑↓ navigate · Enter select · Esc close</span></div>
      ${
        popup.loading
          ? `<div class="popup-empty">${icon("loader", 14, "spin")} Searching files…</div>`
          : rows.length
            ? rows
                .map(
                  (file, idx) => `<button class="popup-row${idx === state.composer.popupIndex ? " active" : ""}" type="button" data-action="pick-popup" data-index="${idx}">
                    <span class="popup-glyph">${icon("file", 14)}</span>
                    <span class="popup-main"><span class="popup-title">${esc(file)}</span><span class="popup-desc">${esc(baseName(file))}</span></span>
                  </button>`,
                )
                .join("")
            : `<div class="popup-empty">No workspace files match “${esc(popup.query)}”.</div>`
      }`;
  }
}

/* ------------------------------------------------------------------ */
/* Popovers                                                            */
/* ------------------------------------------------------------------ */

function popoverPosition(anchor) {
  const width = Math.min(400, window.innerWidth - 24);
  const left = Math.min(Math.max(12, anchor.left), window.innerWidth - width - 12);
  const placeAbove = anchor.top > window.innerHeight / 2;
  const style = [`width:${width}px`, `left:${left}px`];
  if (placeAbove) style.push(`bottom:${Math.max(12, window.innerHeight - anchor.top + 8)}px`);
  else style.push(`top:${anchor.bottom + 8}px`);
  return style.join(";");
}

function renderPopover() {
  const root = $("#popover-root");
  if (!root) return;
  const pop = state.popover;
  if (!pop) {
    root.innerHTML = "";
    return;
  }
  let anchorRect = pop.anchor;
  if (!anchorRect) {
    const trigger = $(`.composer [data-action="${pop.type === "model" ? "toggle-model-menu" : "toggle-thinking-menu"}"]`);
    anchorRect = trigger ? trigger.getBoundingClientRect() : { left: 24, top: window.innerHeight - 120, bottom: window.innerHeight - 60, width: 120, height: 32 };
  }
  if (pop.type === "model") {
    const rows = Array.isArray(state.picker?.rows) ? state.picker.rows : [];
    const query = state.modelMenuSearch.trim().toLowerCase();
    const filtered = rows.filter((row) => {
      if (!query) return true;
      return `${row.name || ""} ${row.id || ""} ${row.provider || ""}`.toLowerCase().includes(query);
    });
    const currentKey = state.rpcState?.model ? `${state.rpcState.model.provider}/${state.rpcState.model.id}` : "";
    root.innerHTML = `<div class="popover model-popover" role="menu" style="${escAttr(popoverPosition(anchorRect))}" data-popover="model">
      <div class="popover-search">${icon("search", 14)}<input id="model-menu-search" type="text" placeholder="Filter models…" value="${escAttr(state.modelMenuSearch)}" autocomplete="off" /></div>
      <div class="popover-scroll">
        ${
          filtered.length
            ? filtered
                .map((row) => {
                  const key = `${row.provider}/${row.id}`;
                  const isCurrent = key === currentKey;
                  return `<button class="model-option${isCurrent ? " current" : ""}" type="button" role="menuitem" data-action="select-model" data-provider="${escAttr(row.provider)}" data-id="${escAttr(row.id)}">
                    <span class="model-option-main">
                      <span class="model-option-name">${esc(row.name || row.id)}</span>
                      <span class="model-option-id">${esc(key)}</span>
                    </span>
                    <span class="model-option-side">
                      ${Array.isArray(row.roles) ? row.roles.slice(0, 2).map((r) => `<span class="pill tiny">${esc(r.label || r)}</span>`).join("") : ""}
                      ${row.thinkingLevel ? `<span class="pill tiny muted">${esc(row.thinkingLevel)}</span>` : ""}
                      ${isCurrent ? icon("check", 14) : ""}
                    </span>
                  </button>`;
                })
                .join("")
            : `<div class="popover-empty">No models match “${esc(state.modelMenuSearch)}”.</div>`
        }
      </div>
      <div class="popover-foot"><button class="text-btn" type="button" data-action="set-view" data-view="models">${icon("cpu", 13)} Open model manager ${icon("arrowRight", 12)}</button></div>
    </div>`;
    return;
  }
  if (pop.type === "thinking") {
    const levels = Array.isArray(state.rpcState?.thinkingLevels) ? [...state.rpcState.thinkingLevels] : ["off", "low", "medium", "high"];
    if (!levels.includes("auto")) levels.unshift("auto");
    const current = state.rpcState?.configuredThinkingLevel || state.rpcState?.thinkingLevel || "auto";
    root.innerHTML = `<div class="popover thinking-popover" role="menu" style="${escAttr(popoverPosition(anchorRect))}" data-popover="thinking">
      <div class="popover-title">Thinking level</div>
      ${levels
        .map(
          (level) => `<button class="thinking-option${level === current ? " current" : ""}" type="button" role="menuitem" data-action="set-thinking" data-level="${escAttr(level)}">
            <span>${esc(level)}${level === "auto" ? `<span class="option-note">model decides</span>` : ""}</span>
            ${level === current ? icon("check", 14) : ""}
          </button>`,
        )
        .join("")}
    </div>`;
  }
}

function closePopover() {
  if (!state.popover) return;
  state.popover = null;
  renderPopover();
  if (state.view === "chat") renderComposer();
}

/* ------------------------------------------------------------------ */
/* WebSocket and OMP events                                            */
/* ------------------------------------------------------------------ */

function sendRaw(frame) {
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return Promise.reject(new Error("Local bridge is not connected"));
  return invoke("studio_send", { frame });
}

function resetRuntimeState() {
  state.sessionEpoch += 1;
  state.messages = [];
  state.messagesLoaded = false;
  state.visibleLimit = 140;
  state.toolStates = new Map();
  state.optimistic = [];
  state.activePrompts = new Map();
  state.queue = { steering: [], followUp: [] };
  state.streaming = false;
  state.agentActive = false;
  state.compacting = false;
  state.subagents = new Map();
  state.rpcState = null;
  state.sessionStats = null;
  state.goalState = null;
  state.autoTitleTried = false;
  state.pendingSessionOpen = null;
  state.composer.popup = null;
}

function handleStudioFrame(frame) {
  if (frame.type === "studio_hello") {
    state.wsConnected = true;
    if (!state.cwd && frame.cwd) state.cwd = frame.cwd;
    if (frame.ready) state.wsConnected = true;
    renderTopbar();
    renderSidebarFoot();
    renderComposer();
    return;
  }
  if (frame.type === "studio_pong") return;
  if (frame.type === "studio_workspace") {
    if (frame.cwd) changeWorkspaceLocal(frame.cwd);
    return;
  }
  if (frame.type === "studio_ready") {
    handleReady(frame.info || {});
    return;
  }
  if (frame.type === "studio_exit") {
    handleRuntimeExit(frame);
    return;
  }
  if (frame.type === "studio_error") {
    state.runtimeStarting = false;
    toast(frame.error || "Studio bridge error", "error", 6000);
    renderTopbar();
    if (!state.rpcReady) {
      state.runtimeError = frame.error || state.runtimeError;
      if (state.view === "chat") renderMessages();
    }
    return;
  }
  if (frame.type === "studio_session_opened") {
    handleSessionOpened(frame);
  }
}

function changeWorkspaceLocal(cwd) {
  if (!cwd) return;
  const changed = state.cwd && state.cwd !== cwd;
  state.cwd = cwd;
  if (changed || !state.workspace.loaded) {
    state.workspace = {
      loaded: false,
      loading: false,
      error: null,
      tree: new Map(),
      expanded: new Set([""]),
      openFile: null,
      activeTab: state.workspace.activeTab || "editor",
      git: null,
      gitLoading: false,
      terminal: { lines: [], history: [], index: -1, running: false, currentId: null, currentCommand: "" },
    };
  }
  state.popover = null;
  renderTopbar();
  renderSidebarFoot();
  renderSessionList();
  renderRightPanel();
  if (state.view === "workspace") ensureWorkspaceData();
}

function handleReady(info) {
  const oldCwd = state.cwd;
  state.rpcReady = true;
  state.runtimeStarting = false;
  state.runtimeError = null;
  state.readyInfo = info;
  if (info.cwd) {
    if (!state.cwd || state.cwd !== info.cwd) changeWorkspaceLocal(info.cwd);
    else state.cwd = info.cwd;
  }
  resetRuntimeState();
  if (state.loginFlow?.status === "waiting") {
    // login waits for the command promise; keep the dialog until it resolves or errors
  }
  renderAll();
  void refreshSessions();
  void refreshCatalog();
  void refreshSession();
  void loadGit();
}

function handleRuntimeExit(frame) {
  state.rpcReady = false;
  state.runtimeStarting = false;
  state.streaming = false;
  state.agentActive = false;
  state.runtimeError = frame.error || frame.stderrTail || `OMP runtime exited${frame.code != null ? ` with code ${frame.code}` : ""}`;
  state.popover = null;
  state.sessionEpoch += 1;
  if (rpc) rpc.rejectAll(state.runtimeError);
  toast("OMP runtime disconnected", "error", 5000);
  renderAll();
}

async function handleSessionOpened(frame) {
  state.pendingSessionOpen = null;
  if (!frame.ok) {
    toast(frame.error || "Could not open session", "error", 6500);
    renderAll();
    return;
  }
  state.currentSessionPath = frame.sessionPath;
  if (frame.cwd) state.cwd = frame.cwd;
  resetRuntimeState();
  state.currentSessionPath = frame.sessionPath;
  state.runtimeError = null;
  state.rpcReady = true;
  renderAll();
  await refreshSession();
  void refreshSessions();
  void loadGit();
}

async function connect() {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) {
    state.wsConnected = false;
    state.runtimeError = "Tauri runtime is not available";
    renderSidebarFoot();
    renderTopbar();
    renderComposer();
    return;
  }
  state.wsConnected = true;
  if (pingTimer) clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    tauri.core.invoke("studio_send", { frame: { type: "studio_ping" } }).catch(() => {});
  }, 25000);
  try {
    if (!window.__studioListening && tauri.event?.listen) {
      window.__studioListening = true;
      await tauri.event.listen("studio-frame", (event) => handleFrame(event.payload));
    }
    const frames = await tauri.core.invoke("studio_connect");
    for (const frame of frames || []) handleFrame(frame);
  } catch (err) {
    toast(`Could not connect to local bridge: ${errorMessage(err)}`, "error", 6000);
  }
  renderSidebarFoot();
  renderTopbar();
  renderComposer();
}

function handleFrame(frame) {
  if (!isObj(frame) || typeof frame.type !== "string") return;
  if (frame.type.startsWith("studio_")) {
    handleStudioFrame(frame);
    return;
  }
  if (frame.type === "response") {
    if (rpc && rpc.handleFrame(frame)) return;
    // A late error response for a prompt id that was already acknowledged.
    if (frame.success === false && typeof frame.id === "string" && state.activePrompts.has(frame.id)) {
      // prompt_result carries the authoritative completion; avoid double reporting.
      return;
    }
    return;
  }
  handleRpcEvent(frame);
}

function handleRpcEvent(frame) {
  switch (frame.type) {
    case "available_commands_update":
      state.commands = Array.isArray(frame.commands) ? frame.commands : [];
      if (state.view === "extensions" && state.extensions.loaded) renderExtensionsView();
      return;
    case "agent_start":
      state.streaming = true;
      state.agentActive = true;
      renderComposer();
      scheduleChatRender();
      return;
    case "agent_end": {
      const terminal = frame.isTerminal !== false && frame.yielded !== false;
      if (frame.yielded === false) {
        state.streaming = true;
      } else {
        state.streaming = false;
        if (terminal) state.agentActive = false;
      }
      if (!state.streaming) { state.streamStartedAt = null; }
      renderComposer();
      renderRightPanel();
      scheduleChatRender();
      return;
    }
    case "turn_start":
      if (state.rpcState) state.rpcState.isStreaming = true;
      state.streaming = true;
      state.agentActive = true;
      state.streamStartedAt = Date.now();
      state.streamOutChars = 0;
      renderComposer();
      scheduleChatRender();
      return;
    case "message_start":
      handleMessageStart(frame);
      return;
    case "message_update":
      handleMessageUpdate(frame);
      return;
    case "message_end":
      handleMessageEnd(frame);
      return;
    case "turn_end":
      if (state.rpcState) state.rpcState.isStreaming = false;
      scheduleChatRender();
      return;
    case "tool_execution_start":
      setToolState(frame.toolCallId, {
        toolName: frame.toolName || state.toolStates.get(frame.toolCallId)?.toolName || "tool",
        args: frame.args !== undefined ? frame.args : state.toolStates.get(frame.toolCallId)?.args ?? null,
        status: "running",
        startedAt: Date.now(),
      });
      state.agentActive = true;
      scheduleChatRender(true);
      return;
    case "tool_execution_update": {
      const output = extractToolOutput(frame.partialResult) || frame.partialResult?.output || frame.output || frame.text;
      const prev = state.toolStates.get(frame.toolCallId) || {};
      setToolState(frame.toolCallId, {
        toolName: frame.toolName || prev.toolName || "tool",
        args: frame.args !== undefined ? frame.args : prev.args ?? null,
        status: "running",
        output: output ? String(output) : prev.output || "",
      });
      scheduleChatRender(true);
      return;
    }
    case "tool_execution_end": {
      const prev = state.toolStates.get(frame.toolCallId) || {};
      const output = extractToolOutput(frame.result) || extractToolOutput(frame);
      setToolState(frame.toolCallId, {
        toolName: frame.toolName || prev.toolName || "tool",
        args: frame.args !== undefined ? frame.args : prev.args,
        status: frame.isError || frame.result?.isError ? "error" : "done",
        output,
        finishedAt: Date.now(),
      });
      scheduleChatRender(true);
      return;
    }
    case "tool_stream_update":
      return;
    case "prompt_result":
      handlePromptResult(frame);
      return;
    case "session_settled":
      state.streaming = false;
      state.agentActive = false;
      state.compacting = false;
      renderComposer();
      scheduleChatRender();
      void refreshStateAndStats();
      void refreshSessions();
      void loadGit();
      return;
    case "queue_update":
      state.queue = {
        steering: Array.isArray(frame.steering) ? frame.steering : [],
        followUp: Array.isArray(frame.followUp) ? frame.followUp : [],
      };
      if (state.view === "chat") renderComposer();
      return;
    case "command_output": {
      const text = frame.output ?? frame.text ?? frame.message ?? "";
      if (text) {
        state.messages.push({
          kind: "command",
          id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: frame.command ? String(frame.command) : "command",
          text: String(text),
        });
        scheduleChatRender();
      }
      return;
    }
    case "notice": {
      const level = frame.level || "info";
      if (frame.message) {
        toast(frame.message, level === "error" ? "error" : level === "warning" ? "info" : "info", 5000);
      }
      if (level === "error" && frame.source === "session-persistence" && frame.message) {
        state.messages.push({
          kind: "note",
          id: `notice-${Date.now()}`,
          title: "Session persistence",
          text: frame.message,
          tone: "error",
        });
        scheduleChatRender();
      }
      return;
    }
    case "model_changed":
      if (state.rpcState) {
        if (isObj(frame.model)) state.rpcState.model = frame.model;
      }
      renderComposer();
      renderRightPanel();
      void refreshStateAndStats();
      return;
    case "thinking_level_changed":
      if (state.rpcState) {
        if (frame.thinkingLevel) state.rpcState.thinkingLevel = frame.thinkingLevel;
        if (frame.configured) state.rpcState.configuredThinkingLevel = frame.configured;
        if (frame.resolved) state.rpcState.thinkingLevel = frame.resolved;
      }
      renderComposer();
      renderRightPanel();
      return;
    case "config_warnings_changed":
      return;
    case "todo_updated":
      if (state.rpcState && Array.isArray(frame.phases)) state.rpcState.todoPhases = frame.phases;
      renderRightPanel();
      return;
    case "goal_updated":
      if (state.rpcState) state.rpcState.goal = frame.goal || null;
      state.goalState = frame.state || (frame.goal ? { goal: frame.goal, state: frame.state || null } : null);
      renderRightPanel();
      return;
    case "subagent_lifecycle":
    case "subagent_progress":
      updateSubagentFrame(frame);
      return;
    case "subagent_event":
      return;
    case "auto_compaction_start":
    case "manual_compaction_start":
      state.compacting = true;
      scheduleChatRender();
      return;
    case "auto_compaction_end":
    case "manual_compaction_end":
      state.compacting = false;
      if (frame.errorMessage) toast(`Compaction: ${frame.errorMessage}`, "error");
      else if (frame.skipped) toast(frame.errorMessage || "Nothing to compact", "info");
      else toast("Context compacted", "success", 2600);
      void refreshStateAndStats();
      scheduleChatRender();
      return;
    case "auto_retry_start":
      toast(`Retrying request${frame.attempt ? ` (attempt ${frame.attempt})` : ""}…`, "info", 3000);
      return;
    case "auto_retry_end":
      if (frame.success === false && frame.errorMessage) toast(`Retry failed: ${frame.errorMessage}`, "error");
      return;
    case "retry_fallback_applied":
      toast(`Fallback model: ${frame.to || "next model"}`, "info", 3500);
      return;
    case "retry_fallback_succeeded":
      void refreshStateAndStats();
      return;
    case "ttsr_triggered":
      return;
    case "extension_error":
      toast(`Extension error: ${frame.error || "unknown error"}`, "error", 6000);
      return;
    case "extension_ui_request":
      handleExtensionUiRequest(frame);
      return;
    case "session_info_update":
      if (state.rpcState) {
        if (typeof frame.sessionName === "string") state.rpcState.sessionName = frame.sessionName;
        if (typeof frame.sessionFile === "string") {
          state.rpcState.sessionFile = frame.sessionFile;
          state.currentSessionPath = frame.sessionFile;
        }
        if (typeof frame.sessionId === "string") state.rpcState.sessionId = frame.sessionId;
      }
      renderTopbar();
      renderSessionList();
      renderRightPanel();
      return;
    default:
      return;
  }
}

function handleMessageStart(frame) {
  const message = frame.message;
  const messageId = frame.messageId || `msg-${Date.now()}`;
  if (!isObj(message)) return;
  if (message.role === "user") {
    const item = makeUserItem(message, messageId);
    // Reconcile the optimistic bubble when the recorded user message arrives.
    if (state.optimistic.length) {
      const idx = state.optimistic.findIndex((o) => o.text === item.text || o.displayText === item.text);
      if (idx >= 0) {
        const opt = state.optimistic.splice(idx, 1)[0];
        state.messages = state.messages.filter((m) => m.id !== opt.id);
      }
    }
    const existing = state.messages.find((m) => m.id === messageId);
    if (!existing) state.messages.push(item);
    scheduleChatRender();
    return;
  }
  if (message.role === "assistant") {
    ensureToolStatesFromMessage(message);
    const item = makeAssistantItem(message, messageId, true);
    const existing = state.messages.find((m) => m.id === messageId);
    if (existing) Object.assign(existing, item);
    else state.messages.push(item);
    state.streaming = true;
    state.agentActive = true;
    scheduleChatRender(true);
    renderComposer();
    return;
  }
  if (message.role === "toolResult") {
    ensureToolStatesFromMessage(message);
    scheduleChatRender();
    return;
  }
  if (message.role === "custom") {
    if (isInternalCustom(message)) return;
    const text = textFromContent(message.content);
    if (text) {
      state.messages.push({
        kind: "note",
        id: messageId,
        title: message.customType || "Context",
        text,
        tone: "muted",
      });
      scheduleChatRender();
    }
  }
}

function handleMessageUpdate(frame) {
  const ev = frame.assistantMessageEvent || frame.event || {};
  const messageId = frame.messageId || frame.id;
  if (!messageId) return;
  let item = state.messages.find((m) => m.id === messageId);
  const partial = isObj(ev.partial) ? ev.partial : isObj(frame.message) ? frame.message : null;
  if (!item && partial) {
    item = makeAssistantItem(partial, messageId, true);
    state.messages.push(item);
  }
  if (!item) return;
  item.live = item.live !== false;
  state.streaming = true;
  state.agentActive = true;

  if (partial) {
    item.blocks = blocksFromContent(partial.content);
    item.meta = {
      provider: partial.provider || item.meta?.provider || "",
      model: partial.model || item.meta?.model || "",
      api: partial.api || item.meta?.api || "",
      stopReason: partial.stopReason || item.meta?.stopReason || "",
      errorMessage: partial.errorMessage || item.meta?.errorMessage || "",
    };
    if (partial.usage) item.usage = partial.usage;
    if (partial.duration !== undefined) item.duration = partial.duration;
    ensureToolStatesFromMessage(partial);
  } else {
    const index = ev.contentIndex ?? 0;
    if (!Array.isArray(item.blocks)) item.blocks = [];
    const ensure = (type) => {
      while (item.blocks.length <= index) item.blocks.push({ type });
      if (!isObj(item.blocks[index]) || item.blocks[index].type !== type) item.blocks[index] = { ...item.blocks[index], type };
      return item.blocks[index];
    };
    if (ev.type === "text_start") ensure("text");
    else if (ev.type === "text_delta") {
      const b = ensure("text");
      b.text = String(b.text || "") + String(ev.delta || "");
    } else if (ev.type === "text_end") {
      const b = ensure("text");
      if (typeof ev.content === "string") b.text = ev.content;
      else if (isObj(ev.content) && typeof ev.content.text === "string") b.text = ev.content.text;
    } else if (ev.type === "thinking_start") ensure("thinking");
    else if (ev.type === "thinking_delta") {
      const b = ensure("thinking");
      b.thinking = String(b.thinking || "") + String(ev.delta || "");
    } else if (ev.type === "thinking_end") {
      const b = ensure("thinking");
      if (typeof ev.content === "string") b.thinking = ev.content;
      else if (isObj(ev.content) && typeof ev.content.thinking === "string") b.thinking = ev.content.thinking;
    } else if (ev.type === "toolcall_start" || ev.type === "toolcall_delta" || ev.type === "toolcall_end") {
      const b = ensure("toolCall");
      if (isObj(ev.toolCall)) Object.assign(b, ev.toolCall);
      if (ev.type === "toolcall_delta" && ev.delta) {
        const prev = typeof b._argsText === "string" ? b._argsText : typeof b.arguments === "string" ? b.arguments : "";
        b._argsText = prev + String(ev.delta || "");
        try { b.arguments = JSON.parse(b._argsText); } catch { b.arguments = b._argsText; }
      }
      if (ev.type === "toolcall_end") {
        if (isObj(ev.toolCall)) b.arguments = ev.toolCall.arguments ?? b.arguments;
        if (typeof ev.content === "string") {
          try { b.arguments = JSON.parse(ev.content); } catch { b.arguments = ev.content; }
        } else if (isObj(ev.content)) {
          if (ev.content.arguments !== undefined) b.arguments = ev.content.arguments;
          if (ev.content.name) b.name = ev.content.name;
          if (ev.content.id) b.id = ev.content.id;
        }
      }
      ensureToolStatesFromMessage({ role: "assistant", content: [b] });
    }
  }
  state.streamOutChars = (item.blocks || []).reduce((n, b) => n + String(b?.text || "").length + String(b?.thinking || "").length, 0);
  scheduleChatRender(true);
}

function handleMessageEnd(frame) {
  const message = frame.message;
  const messageId = frame.messageId || `msg-${Date.now()}`;
  if (!isObj(message)) return;
  if (message.role === "user") {
    const item = makeUserItem(message, messageId);
    if (state.optimistic.length) {
      const idx = state.optimistic.findIndex((o) => o.text === item.text || o.displayText === item.text);
      if (idx >= 0) {
        const opt = state.optimistic.splice(idx, 1)[0];
        state.messages = state.messages.filter((m) => m.id !== opt.id);
      }
    }
    const existing = state.messages.find((m) => m.id === messageId);
    if (existing) Object.assign(existing, item);
    else state.messages.push(item);
    scheduleChatRender(true);
    return;
  }
  if (message.role === "assistant") {
    ensureToolStatesFromMessage(message);
    const item = makeAssistantItem(message, messageId, false);
    const existing = state.messages.find((m) => m.id === messageId);
    if (existing) Object.assign(existing, item);
    else state.messages.push(item);
    scheduleChatRender(true);
    return;
  }
  if (message.role === "toolResult") {
    ensureToolStatesFromMessage(message);
    scheduleChatRender(true);
    return;
  }
  if (message.role === "custom") {
    if (isInternalCustom(message)) return;
    const text = textFromContent(message.content);
    if (text && !state.messages.some((m) => m.id === messageId)) {
      state.messages.push({ kind: "note", id: messageId, title: message.customType || "Context", text, tone: "muted" });
      scheduleChatRender(true);
    }
  }
}

function handlePromptResult(frame) {
  const id = frame.id;
  const entry = state.activePrompts.get(id);
  if (entry) {
    state.activePrompts.delete(id);
    if (frame.status === "error") {
      const message = frame.error?.message || "The prompt failed";
      toast(message, "error", 7000);
      state.messages.push({
        kind: "note",
        id: `prompt-error-${Date.now()}`,
        title: "Prompt error",
        text: message,
        tone: "error",
      });
    } else if (frame.status === "aborted") {
      if (entry.optimisticId) {
        state.messages = state.messages.filter((m) => m.id !== entry.optimisticId);
      }
    } else if (entry.optimisticId) {
      // If the user message never arrived, drop the optimistic stand-in after completion.
      const optimisticStillThere = state.messages.some((m) => m.id === entry.optimisticId);
      if (optimisticStillThere) {
        const seen = state.messages.some((m) => m.kind === "user" && m.id !== entry.optimisticId && (m.text === entry.text || m.displayText === entry.text));
        if (!seen) state.messages = state.messages.filter((m) => m.id !== entry.optimisticId);
      }
    }
  }
  if (frame.status !== "error") {
    const stillActive = state.streaming || state.activePrompts.size > 0;
    if (!stillActive) {
      state.streaming = false;
      state.agentActive = false;
    }
  }
  renderComposer();
  scheduleChatRender();
  void refreshStateAndStats();
  void refreshSessions();
  void maybeAutoNameSession();
}

function updateSubagentFrame(frame) {
  const id = String(frame.subagentId || frame.id || frame.name || "").trim();
  if (!id) return;
  const prev = state.subagents.get(id) || { id };
  const next = { ...prev };
  if (typeof frame.name === "string" && frame.name) next.name = frame.name;
  if (typeof frame.agent === "string" && frame.agent) next.name = next.name || frame.agent;
  if (typeof frame.status === "string") next.status = frame.status;
  if (typeof frame.progress === "string") next.progress = frame.progress;
  if (typeof frame.message === "string") next.progress = frame.message;
  if (typeof frame.currentTool === "string") next.currentTool = frame.currentTool;
  if (frame.event && typeof frame.event === "object" && typeof frame.event.type === "string") next.lastEvent = frame.event.type;
  state.subagents.set(id, next);
  renderRightPanel();
}

function normalizeSubagents(data) {
  const rows = Array.isArray(data?.subagents) ? data.subagents : Array.isArray(data) ? data : [];
  const next = new Map();
  for (const row of rows) {
    if (!isObj(row)) continue;
    const id = String(row.subagentId || row.id || row.name || row.agent || "").trim();
    if (!id) continue;
    next.set(id, {
      id,
      name: row.name || row.agent || row.sessionName || id,
      status: row.status || row.state || "running",
      progress: row.progress || row.activity || "",
      currentTool: row.currentTool || "",
    });
  }
  state.subagents = next;
}

/* ------------------------------------------------------------------ */
/* Extension UI dialogs                                                */
/* ------------------------------------------------------------------ */

function currentUiDialog() {
  return state.uiDialogs.length ? state.uiDialogs[0] : null;
}

function handleExtensionUiRequest(req) {
  const method = req.method;
  if (method === "notify") {
    if (req.message) toast(req.message, req.level === "error" ? "error" : req.level === "warning" ? "info" : "info", 4500);
    return;
  }
  if (method === "setStatus") {
    state.extensionStatus = req.status ? { key: req.key || "status", text: String(req.status) } : null;
    return;
  }
  if (method === "setWidget") {
    return;
  }
  if (method === "setTitle") {
    if (typeof req.title === "string" && req.title.trim()) document.title = `${req.title.trim()} — OMP Studio`;
    return;
  }
  if (method === "set_editor_text") {
    if (typeof req.text === "string") {
      state.composer.text = req.text;
      state.composer.focusAfterRender = true;
      if (state.view === "chat") renderComposer();
    }
    return;
  }
  if (method === "open_url") {
    if (state.loginFlow && state.loginFlow.status === "waiting") {
      state.loginFlow.url = req.url || state.loginFlow.url;
      state.loginFlow.launchUrl = req.launchUrl || state.loginFlow.launchUrl;
      state.loginFlow.instructions = req.instructions || state.loginFlow.instructions;
      renderModalRoot();
    } else {
      state.modal = {
        type: "open_url",
        url: req.url || "",
        launchUrl: req.launchUrl || "",
        instructions: req.instructions || "",
      };
      renderModalRoot();
    }
    return;
  }
  if (method === "cancel") {
    if (req.targetId) {
      state.uiDialogs = state.uiDialogs.filter((d) => d.id !== req.targetId);
      renderModalRoot();
    }
    return;
  }
  if (["select", "confirm", "input", "editor", "ask", "form"].includes(method)) {
    state.uiDialogs.push(req);
    renderModalRoot();
  }
}

function answerUiDialog(response) {
  const dialog = currentUiDialog();
  if (!dialog) return;
  state.uiDialogs.shift();
  const payload = { type: "extension_ui_response", id: dialog.id, ...response };
  try {
    void sendRaw(payload);
  } catch {
    // bridge closed; dialog is gone anyway
  }
  renderModalRoot();
}

function cancelUiDialog() {
  answerUiDialog({ cancelled: true });
}

/* ------------------------------------------------------------------ */
/* UI Dialog rendering                                                 */
/* ------------------------------------------------------------------ */

function toolLabelForRequest(req) {
  const id = req.toolCallId || req.parentToolCallId;
  if (!id) return "";
  const entry = state.toolStates.get(id);
  return entry?.toolName || "";
}

function renderUiDialog(req) {
  const method = req.method;
  if (method === "confirm") {
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal small-modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head"><h2 id="modal-title">${esc(req.title || "Confirm")}</h2><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
        <div class="modal-body"><p class="modal-message">${esc(req.message || "Continue?")}</p></div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-confirm-yes">${esc(req.confirmLabel || "Confirm")}</button></div>
      </div>
    </div>`;
  }
  if (method === "select") {
    const options = Array.isArray(req.options) ? req.options : [];
    const details = Array.isArray(req.optionDetails) ? req.optionDetails : [];
    const approval = req.approval === true;
    const toolName = toolLabelForRequest(req);
    const title = req.title || (approval ? "Permission required" : "Choose an option");
    const message = req.message || "";
    if (req.selectionMarker === "checkbox") {
      const checked = new Set(Array.isArray(req.checkedIndices) ? req.checkedIndices : []);
      return `<div class="modal-backdrop" data-modal-backdrop="ui">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><div><div class="modal-kicker">${approval ? "Permission request" : "Extension dialog"}</div><h2 id="modal-title">${esc(title)}</h2></div><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
          <div class="modal-body">
            ${message ? `<p class="modal-message">${esc(message)}</p>` : ""}
            <div class="option-list">${options
              .map((opt, i) => `<label class="check-option"><input type="checkbox" data-ui-multi-index="${i}" ${checked.has(i) ? "checked" : ""}/><span>${esc(opt)}</span></label>`)
              .join("")}</div>
          </div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-multi-confirm">Continue</button></div>
        </div>
      </div>`;
    }
    const initial = Number.isInteger(req.initialIndex) ? req.initialIndex : -1;
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head">
          <div>
            <div class="modal-kicker">${approval ? `${icon("shield", 13)} Permission request${toolName ? ` · ${esc(toolName)}` : ""}` : "Extension dialog"}</div>
            <h2 id="modal-title">${esc(title)}</h2>
          </div>
          <button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button>
        </div>
        <div class="modal-body">
          ${message ? `<p class="modal-message">${esc(message)}</p>` : ""}
          <div class="option-list">
            ${options
              .map((opt, i) => {
                const desc = details[i]?.description;
                const mark = initial === i ? " recommended" : "";
                return `<button class="dialog-option${mark}" type="button" data-action="ui-select-option" data-index="${i}">
                  <span class="dialog-option-label">${esc(opt)}</span>
                  ${desc ? `<span class="dialog-option-desc">${esc(desc)}</span>` : ""}
                </button>`;
              })
              .join("")}
          </div>
          <button class="btn ghost block" type="button" data-action="ui-dialog-cancel">Cancel</button>
        </div>
      </div>
    </div>`;
  }
  if (method === "input") {
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head"><h2 id="modal-title">${esc(req.title || "Input")}</h2><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
        <div class="modal-body">
          <input class="text-input" id="ui-input-value" type="${req.secret ? "password" : "text"}" placeholder="${escAttr(req.placeholder || "")}" autocomplete="off" autofocus />
        </div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-input-submit">Submit</button></div>
      </div>
    </div>`;
  }
  if (method === "editor") {
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head"><h2 id="modal-title">${esc(req.title || "Editor")}</h2><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
        <div class="modal-body">
          <textarea class="text-input full-textarea" id="ui-editor-value" rows="8" placeholder="${escAttr(req.placeholder || "")}" autofocus>${esc(req.prefill || req.value || "")}</textarea>
        </div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-editor-submit">Submit</button></div>
      </div>
    </div>`;
  }
  if (method === "ask") {
    const questions = Array.isArray(req.questions) ? req.questions : [];
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head"><div><div class="modal-kicker">OMP needs your input</div><h2 id="modal-title">${esc(req.title || "Questions")}</h2></div><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
        <div class="modal-body ask-body" id="ui-ask-body">
          ${questions
            .map((q, qi) => {
              const options = Array.isArray(q.options) ? q.options : [];
              const inputType = q.multi ? "checkbox" : "radio";
              return `<fieldset class="ask-question" data-ask-index="${qi}">
                <legend>${q.header ? `<span class="ask-header">${esc(q.header)}</span>` : ""}${esc(q.question || "")}</legend>
                <div class="option-list compact">
                  ${options
                    .map(
                      (opt, oi) => `<label class="check-option${q.recommended === oi ? " recommended" : ""}">
                        <input type="${inputType}" name="ask_${qi}" value="${oi}" />
                        <span class="check-label"><span>${esc(opt.label || opt)}</span>${q.recommended === oi ? `<span class="pill tiny">Recommended</span>` : ""}${opt.description ? `<span class="check-desc">${esc(opt.description)}</span>` : ""}</span>
                      </label>`,
                    )
                    .join("")}
                </div>
                <input class="text-input other-input" type="text" data-ask-other="${qi}" placeholder="Other (optional)" autocomplete="off" />
              </fieldset>`;
            })
            .join("")}
        </div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-ask-submit">Submit answers</button></div>
      </div>
    </div>`;
  }
  if (method === "form") {
    return `<div class="modal-backdrop" data-modal-backdrop="ui">
      <div class="modal form-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="modal-head"><div><div class="modal-kicker">OMP needs your input</div><h2 id="modal-title">${esc(req.title || "Form")}</h2></div><button class="icon-btn" type="button" data-action="ui-dialog-cancel" aria-label="Cancel">${icon("x", 16)}</button></div>
        <div class="modal-body"><div id="ui-form-host" class="ui-form-host"></div></div>
        <div class="modal-foot"><button class="btn ghost" type="button" data-action="ui-dialog-cancel">Cancel</button><button class="btn primary" type="button" data-action="ui-form-submit">Submit</button></div>
      </div>
    </div>`;
  }
  return "";
}

function sanitizeFormHtml(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<body>${html}</body>`, "text/html");
  doc.body.querySelectorAll("script,style,iframe,object,embed,link,meta,base,button,input[type=submit],input[type=reset]").forEach((el) => el.remove());
  doc.body.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "formaction" || name === "action" || name === "method") {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

function injectFormAndCollect() {
  const host = $("#ui-form-host");
  if (!host) return null;
  const form = host.querySelector("form");
  if (!form) return null;
  return form;
}

function collectAskAnswers() {
  const dialog = currentUiDialog();
  if (!dialog) return null;
  const questions = Array.isArray(dialog.questions) ? dialog.questions : [];
  const answers = [];
  for (let qi = 0; qi < questions.length; qi++) {
    const q = questions[qi];
    const fieldset = $(`.ask-question[data-ask-index="${qi}"]`);
    if (!fieldset) {
      answers.push({ id: String(q.id ?? qi), selectedOptions: [] });
      continue;
    }
    const selected = $$(`input[name="ask_${qi}"]:checked`, fieldset).map((el) => {
      const opt = Array.isArray(q.options) ? q.options[Number(el.value)] : null;
      return String(opt?.label ?? opt ?? "");
    });
    const otherInput = $(`[data-ask-other="${qi}"]`, fieldset);
    const custom = otherInput ? otherInput.value.trim() : "";
    if (!q.multi && custom) selected.length = 0;
    const answer = { id: String(q.id ?? qi), selectedOptions: selected };
    if (custom) answer.customInput = custom;
    answers.push(answer);
  }
  return answers;
}

function collectFormData(form) {
  if (!form) return null;
  for (const el of form.querySelectorAll("input, textarea, select")) {
    if (typeof el.setCustomValidity === "function") el.setCustomValidity("");
  }
  for (const el of form.querySelectorAll("input[required], textarea[required]")) {
    if ((el.type === "text" || el.type === "email" || el.type === "url" || el.type === "password" || el.tagName === "TEXTAREA") && !el.value.trim()) {
      el.setCustomValidity("Please fill out this field.");
    }
  }
  if (typeof form.reportValidity === "function" && !form.reportValidity()) return null;

  const all = Array.from(form.elements).filter((el) => el.name && !el.disabled && el.type !== "file" && el.type !== "submit" && el.type !== "reset" && el.type !== "button");
  const groups = new Map();
  for (const el of all) {
    if (!groups.has(el.name)) groups.set(el.name, []);
    groups.get(el.name).push(el);
  }
  const data = {};
  for (const [name, els] of groups) {
    const first = els[0];
    const visible = els.filter((el) => el.type !== "hidden");
    const radios = els.filter((el) => el.type === "radio");
    const checkboxes = els.filter((el) => el.type === "checkbox");
    const select = els.find((el) => el.tagName === "SELECT");
    const other = form.querySelector(`[data-form-other="${CSS.escape(name)}"]`);
    const otherValue = other ? other.value.trim() : "";

    if (radios.length) {
      const checked = radios.find((el) => el.checked);
      let value = otherValue || (checked ? checked.value : "");
      if (!value) {
        const hiddenVal = els.find((el) => el.type === "hidden")?.value;
        if (hiddenVal !== undefined) value = hiddenVal;
      }
      if (value !== "") data[name] = value;
      continue;
    }
    if (checkboxes.length) {
      if (checkboxes.length === 1) {
        const cb = checkboxes[0];
        if (cb.checked) data[name] = cb.value;
        else if (otherValue) data[name] = otherValue;
      } else {
        const values = checkboxes.filter((el) => el.checked).map((el) => el.value);
        if (otherValue) values.push(otherValue);
        data[name] = values;
      }
      continue;
    }
    if (select) {
      const options = Array.from(select.options);
      const selected = options.filter((opt) => opt.selected).map((opt) => opt.value);
      if (select.multiple) {
        data[name] = options.length >= 2 ? selected : selected[0] ?? [];
      } else {
        const val = select.value;
        if (val !== "") data[name] = val;
      }
      continue;
    }
    if (!visible.length) {
      const hidden = els[0];
      data[name] = hidden.value;
      continue;
    }
    const el = visible[0];
    if (el.type === "number" || el.type === "range") {
      if (el.value !== "") data[name] = Number(el.value);
    } else if (el.type === "checkbox") {
      if (el.checked) data[name] = el.value;
    } else {
      data[name] = el.value;
    }
  }
  return data;
}

function enhanceFormOtherFields(form) {
  if (!form) return;
  const byName = new Map();
  for (const el of form.querySelectorAll('input[type="radio"], input[type="checkbox"]')) {
    if (!el.name) continue;
    if (!byName.has(el.name)) byName.set(el.name, []);
    byName.get(el.name).push(el);
  }
  for (const [name, group] of byName) {
    if (group.length < 2) continue;
    const labels = group.map((el) => (el.closest("label")?.textContent || "").toLowerCase());
    const hasOther = labels.some((text) => /\bother\b/.test(text));
    if (hasOther) continue;
    if (form.querySelector(`[data-form-other="${CSS.escape(name)}"]`)) continue;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "text-input other-input";
    input.placeholder = "Other answer (optional)";
    input.autocomplete = "off";
    input.dataset.formOther = name;
    const anchor = group[group.length - 1].closest("label") || group[group.length - 1];
    anchor.insertAdjacentElement("afterend", input);
  }
}

function renderModalRoot() {
  const root = $("#modal-root");
  if (!root) return;
  const uiDialog = currentUiDialog();
  let html = "";
  if (uiDialog) {
    html = renderUiDialog(uiDialog);
  } else if (state.modal) {
    html = renderAppModal(state.modal);
  }
  setHTML(root, html, true);
  if (uiDialog && uiDialog.method === "form") {
    const host = $("#ui-form-host");
    if (host) {
      host.innerHTML = sanitizeFormHtml(uiDialog.html || "");
      const form = host.querySelector("form");
      if (form) enhanceFormOtherFields(form);
    }
  }
  if (uiDialog && uiDialog.method === "input") {
    const input = $("#ui-input-value");
    if (input) input.focus();
  }
  if (state.modal && state.modal.type === "palette") {
    const input = $("#palette-input");
    if (input) input.focus();
  }
}

function renderAppModal(modal) {
  if (!modal) return "";
  switch (modal.type) {
    case "about": {
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal about-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head">
            <div class="about-title-row">${logoMark(34)}<div><h2 id="modal-title">OMP Studio</h2><span class="about-version">Version ${esc(state.appInfo?.version || "0.1.0")} · ${esc(state.ompInfo?.version ? `OMP ${state.ompInfo.version}` : "OMP CLI")}</span></div></div>
            <button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button>
          </div>
          <div class="modal-body">
            <p class="about-copy">A desktop-style interface for the oh-my-pi (OMP) coding harness. It drives your installed <code>omp</code> binary through its RPC protocol and keeps your OMP profile, sessions, models, tools, and settings.</p>
            <div class="about-meta-grid">
              <div><span class="meta-label">Built by</span><a href="https://duckware.online" target="_blank" rel="noopener noreferrer">Duckware Foundation (duckware.online) ${icon("external", 11)}</a></div>
              <div><span class="meta-label">License</span><span>Apache License 2.0</span></div>
              <div><span class="meta-label">Harness binary</span><span class="mono">${esc(state.ompInfo?.bin || "omp")}</span></div>
              <div><span class="meta-label">Config</span><span class="mono">${esc(shortPath(state.configPath || state.agentDir || "~/.omp/agent"))}</span></div>
            </div>
            <div class="shortcut-grid">
              <div><kbd>${MOD} K</kbd><span>Command palette</span></div>
              <div><kbd>${MOD} ⇧ O</kbd><span>New session</span></div>
              <div><kbd>${MOD} B</kbd><span>Toggle sidebar</span></div>
              <div><kbd>${MOD} J</kbd><span>Toggle details</span></div>
              <div><kbd>${MOD} ,</kbd><span>Settings</span></div>
              <div><kbd>Esc</kbd><span>Close menus and dialogs</span></div>
            </div>
          </div>
          <div class="modal-foot"><button class="btn primary" type="button" data-action="modal-close">Close</button></div>
        </div>
      </div>`;
    }
    case "palette": {
      const items = getPaletteItems();
      state.palette.index = Math.min(Math.max(0, state.palette.index), Math.max(0, items.length - 1));
      return `<div class="modal-backdrop palette-backdrop" data-modal-backdrop="app">
        <div class="modal palette-modal" role="dialog" aria-modal="true" aria-label="Command palette">
          <div class="palette-input-row">${icon("search", 17)}<input id="palette-input" type="text" placeholder="Type a command…" value="${escAttr(state.palette.query)}" autocomplete="off" /></div>
          <div class="palette-list">
            ${
              items.length
                ? items
                    .map(
                      (item, idx) => `<button class="palette-item${idx === state.palette.index ? " active" : ""}" type="button" data-action="palette-run" data-id="${escAttr(item.id)}">
                        <span class="palette-icon">${icon(item.icon, 15)}</span>
                        <span class="palette-text"><span>${esc(item.label)}</span>${item.hint ? `<span class="palette-hint">${esc(item.hint)}</span>` : ""}</span>
                        ${item.group ? `<span class="palette-group">${esc(item.group)}</span>` : ""}
                        ${item.kbd ? `<kbd>${esc(item.kbd)}</kbd>` : ""}
                      </button>`,
                    )
                    .join("")
                : `<div class="popover-empty">No command matches “${esc(state.palette.query)}”.</div>`
            }
          </div>
          <div class="palette-foot"><span>↑↓ navigate</span><span>Enter run</span><span>Esc close</span></div>
        </div>
      </div>`;
    }
    case "workspace": {
      const workspaces = [];
      const seen = new Set();
      for (const session of state.sessions) {
        if (session.cwd && !seen.has(session.cwd)) {
          seen.add(session.cwd);
          workspaces.push({ cwd: session.cwd, project: session.project, updatedAt: session.updatedAt });
        }
      }
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">Switch workspace</h2><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body">
            <p class="modal-message">Opening another workspace starts a fresh OMP session there and stops the current run.</p>
            ${workspaces.length ? `<div class="workspace-list">${workspaces
              .filter((w) => w.cwd !== state.cwd)
              .slice(0, 8)
              .map(
                (w) => `<button class="workspace-option" type="button" data-action="workspace-open" data-cwd="${escAttr(w.cwd)}">
                  <span class="workspace-option-icon">${icon("folder", 15)}</span>
                  <span class="workspace-option-main"><strong>${esc(w.project || baseName(w.cwd))}</strong><span>${esc(shortPath(w.cwd))}</span></span>
                  ${icon("arrowRight", 13)}
                </button>`,
              )
              .join("")}</div>` : ""}
            <label class="field-label" for="workspace-custom">Custom path</label>
            <div class="inline-field"><input id="workspace-custom" class="text-input" type="text" placeholder="/path/to/project" value="${escAttr(state.cwd && !seen.has(state.cwd) ? state.cwd : "")}" autocomplete="off" /><button class="btn primary" type="button" data-action="workspace-open-custom">Open</button></div>
          </div>
        </div>
      </div>`;
    }
    case "rename":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">Rename session</h2><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body"><input id="rename-input" class="text-input" type="text" value="${escAttr(cleanDisplayTitle(state.rpcState?.sessionName || currentSessionTitle()))}" placeholder="Session name" autocomplete="off" autofocus /></div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">Cancel</button><button class="btn primary" type="button" data-action="rename-submit">Rename</button></div>
        </div>
      </div>`;
    case "confirm":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal small-modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">${esc(modal.title || "Confirm")}</h2></div>
          <div class="modal-body"><p class="modal-message">${esc(modal.message || "")}</p></div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="confirm-cancel">${esc(modal.cancelLabel || "Cancel")}</button><button class="btn ${modal.danger ? "danger" : "primary"}" type="button" data-action="confirm-ok">${esc(modal.confirmLabel || "Continue")}</button></div>
        </div>
      </div>`;
    case "goal":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><div><div class="modal-kicker">Goal mode</div><h2 id="modal-title">Set a goal</h2></div><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body">
            <p class="modal-message">OMP keeps working toward this objective across turns until the goal completes or you pause or drop it. Goal mode requires <code>goal.enabled</code> in OMP settings.</p>
            <label class="field-label" for="goal-objective">Objective</label>
            <textarea id="goal-objective" class="text-input full-textarea" rows="4" placeholder="What should the agent finish?" autofocus></textarea>
            <label class="field-label" for="goal-budget">Token budget <span class="field-optional">optional</span></label>
            <input id="goal-budget" class="text-input" type="number" min="1" placeholder="e.g. 200000" />
          </div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">Cancel</button><button class="btn primary" type="button" data-action="goal-submit">Start goal</button></div>
        </div>
      </div>`;
    case "steer-subagent":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">Steer ${esc(modal.name || modal.id)}</h2><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body"><textarea id="steer-input" class="text-input full-textarea" rows="4" placeholder="Message for the running subagent" autofocus></textarea></div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">Cancel</button><button class="btn primary" type="button" data-action="steer-submit">Send</button></div>
        </div>
      </div>`;
    case "login":
      return renderLoginModal(modal);
    case "logout":
      return renderLogoutModal(modal);
    case "doc":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal doc-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><div><div class="modal-kicker">${esc(modal.kicker || "Document")}</div><h2 id="modal-title">${esc(modal.title || "")}</h2>${modal.subtitle ? `<span class="doc-subtitle">${esc(modal.subtitle)}</span>` : ""}</div><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body doc-body md">${renderMarkdown(modal.content || "")}</div>
          <div class="modal-foot"><button class="btn primary" type="button" data-action="modal-close">Close</button></div>
        </div>
      </div>`;
    case "export":
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">Session exported</h2><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body">
            <p class="modal-message">OMP wrote an HTML export of this session.</p>
            <div class="path-box"><code>${esc(modal.path || "")}</code><button class="icon-btn tiny" type="button" data-action="copy-modal-path" title="Copy path">${icon("copy", 13)}</button></div>
          </div>
          <div class="modal-foot"><button class="btn primary" type="button" data-action="modal-close">Done</button></div>
        </div>
      </div>`;
    case "open_url": {
      const link = modal.launchUrl || modal.url || "";
      return `<div class="modal-backdrop" data-modal-backdrop="app">
        <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
          <div class="modal-head"><h2 id="modal-title">Open sign-in page</h2><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
          <div class="modal-body">
            <p class="modal-message">${esc(modal.instructions || "Open this link to continue signing in with your provider.")}</p>
            <div class="path-box"><a href="${escAttr(link)}" data-action="open-login-url" data-url="${escAttr(link)}">${esc(link || "Open link")}</a></div>
          </div>
          <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">Close</button>${link ? `<button class="btn primary" type="button" data-action="open-login-url" data-url="${escAttr(link)}">${icon("external", 14)} Open page</button>` : ""}</div>
        </div>
      </div>`;
    }
    case "image":
      return `<div class="modal-backdrop image-backdrop" data-modal-backdrop="app">
        <button class="icon-btn image-close" type="button" data-action="modal-close" aria-label="Close image">${icon("x", 18)}</button>
        <img class="modal-image" src="${escAttr(modal.src || "")}" alt="${escAttr(modal.alt || "Image preview")}" />
      </div>`;
    default:
      return "";
  }
}

function renderLoginModal(flow) {
  const status = flow.status || "starting";
  const link = flow.launchUrl || flow.url || "";
  return `<div class="modal-backdrop" data-modal-backdrop="app">
    <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head"><div><div class="modal-kicker">Provider sign-in</div><h2 id="modal-title">${esc(flow.providerName || flow.providerId || "Provider")}</h2></div><button class="icon-btn" type="button" data-action="${status === "waiting" ? "cancel-login" : "modal-close"}" aria-label="Close">${icon("x", 16)}</button></div>
      <div class="modal-body">
        ${
          status === "success"
            ? `<div class="login-success">${icon("checkCircle", 22)}<div><strong>Signed in</strong><p>OMP stored the credentials for this provider.</p></div></div>`
            : status === "error"
              ? `<div class="login-error">${icon("circleAlert", 20)}<div><strong>Sign-in failed</strong><p>${esc(flow.error || "The provider did not complete sign-in.")}</p></div></div>`
              : status === "cancelled"
                ? `<div class="login-error">${icon("circleAlert", 20)}<div><strong>Sign-in cancelled</strong><p>You can start again any time.</p></div></div>`
                : `<p class="modal-message">${link ? "Open the provider page in your browser to finish signing in. OMP Studio updates when the harness confirms the login." : "Starting the OMP login flow…"}</p>
                 ${link ? `<div class="path-box"><a href="${escAttr(link)}" data-action="open-login-url" data-url="${escAttr(link)}">${esc(link.length > 72 ? `${link.slice(0, 72)}…` : link)}</a><button class="icon-btn tiny" type="button" data-action="copy-login-url" data-url="${escAttr(link)}" title="Copy URL">${icon("copy", 13)}</button></div>` : ""}
                 ${flow.instructions ? `<p class="modal-message small">${esc(flow.instructions)}</p>` : ""}
                 <div class="login-wait">${icon("loader", 15, "spin")}<span>Waiting for OMP to complete sign-in…</span></div>
                 ${flow.note ? `<p class="modal-message small">${esc(flow.note)}</p>` : ""}`
        }
      </div>
      <div class="modal-foot">${status === "success" ? `<button class="btn primary" type="button" data-action="modal-close">Done</button>` : status === "waiting" ? `<button class="btn ghost" type="button" data-action="cancel-login">Cancel</button>` : `<button class="btn ghost" type="button" data-action="modal-close">Close</button>`}${link && status === "waiting" ? `<button class="btn primary" type="button" data-action="open-login-url" data-url="${escAttr(link)}">${icon("external", 14)} Open page</button>` : ""}</div>
    </div>
  </div>`;
}

function renderLogoutModal(modal) {
  const accounts = Array.isArray(modal.accounts) ? modal.accounts : [];
  return `<div class="modal-backdrop" data-modal-backdrop="app">
    <div class="modal small-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-head"><div><div class="modal-kicker">Provider accounts</div><h2 id="modal-title">${esc(modal.providerName || modal.providerId || "Provider")}</h2></div><button class="icon-btn" type="button" data-action="modal-close" aria-label="Close">${icon("x", 16)}</button></div>
      <div class="modal-body">
        ${modal.loading ? `<div class="login-wait">${icon("loader", 15, "spin")}<span>Loading accounts…</span></div>` : modal.error ? `<div class="login-error">${icon("circleAlert", 18)}<p>${esc(modal.error)}</p></div>` : accounts.length ? `<div class="account-list">${accounts
          .map(
            (acc) => `<div class="account-row">
              <div class="account-main"><strong>${esc(acc.label || acc.type || "Stored credential")}</strong><span>${esc(acc.detail || (acc.active ? "Active" : ""))}${acc.active ? " · active" : ""}</span></div>
              <button class="btn small ghost danger" type="button" data-action="logout-account" data-provider="${escAttr(modal.providerId)}" data-credential="${escAttr(String(acc.credentialId ?? ""))}">Sign out</button>
            </div>`,
          )
          .join("")}</div>` : `<div class="empty-note">No stored accounts for this provider.</div>`}
      </div>
      <div class="modal-foot"><button class="btn ghost" type="button" data-action="modal-close">Close</button></div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Views: chat / workspace / models / extensions / usage / settings    */
/* ------------------------------------------------------------------ */

function renderCurrentView() {
  const viewMap = {
    chat: "view-chat",
    workspace: "view-workspace",
    models: "view-models",
    extensions: "view-extensions",
    usage: "view-usage",
    settings: "view-settings",
  };
  for (const [key, id] of Object.entries(viewMap)) {
    const el = document.getElementById(id);
    if (el) el.hidden = state.view !== key;
  }
  if (state.view === "chat") {
    renderMessages();
    renderComposer();
  } else if (state.view === "workspace") {
    renderWorkspaceView();
  } else if (state.view === "models") {
    renderModelsView();
  } else if (state.view === "extensions") {
    renderExtensionsView();
  } else if (state.view === "usage") {
    renderUsageView();
  } else if (state.view === "settings") {
    renderSettingsView();
  }
}

function setView(view) {
  if (!Object.prototype.hasOwnProperty.call(VIEW_LABELS, view)) return;
  state.view = view;
  closePopover();
  state.composer.popup = null;
  renderSideNav();
  renderTopbar();
  renderCurrentView();
  renderRightPanel();
  if (view === "workspace") ensureWorkspaceData();
  if (view === "models") {
    ensureModelsCatalog();
    ensureConfigLoaded();
  }
  if (view === "extensions") ensureExtensionsData();
  if (view === "usage") ensureUsageData();
  if (view === "settings") ensureConfigLoaded();
}

/* ------------------------------------------------------------------ */
/* Workspace view                                                      */
/* ------------------------------------------------------------------ */

async function ensureWorkspaceData() {
  if (state.workspace.loaded || state.workspace.loading) return;
  state.workspace.loading = true;
  state.workspace.error = null;
  renderWorkspaceView();
  try {
    const [tree, git] = await Promise.all([
      api(`/api/workspace/tree?path=`).catch((err) => ({ entries: [], error: errorMessage(err) })),
      api("/api/workspace/git").catch((err) => ({ repo: false, error: errorMessage(err) })),
    ]);
    state.workspace.tree.set("", tree.entries || []);
    state.workspace.git = git;
    state.workspace.loaded = true;
  } catch (err) {
    state.workspace.error = errorMessage(err);
  } finally {
    state.workspace.loading = false;
  }
  renderWorkspaceView();
  renderRightPanel();
}

async function loadTreeDir(path) {
  try {
    const data = await api(`/api/workspace/tree?path=${encodeURIComponent(path)}`);
    state.workspace.tree.set(path, data.entries || []);
  } catch (err) {
    notifyError(err);
    state.workspace.tree.set(path, []);
  }
  renderWorkspaceView();
}

function renderTreeDir(path, depth) {
  const entries = state.workspace.tree.get(path);
  if (!entries) return `<div class="tree-loading" style="padding-left:${12 + depth * 12}px">Loading…</div>`;
  if (!entries.length) return "";
  let html = "";
  for (const entry of entries) {
    const pad = 10 + depth * 13;
    if (entry.type === "dir") {
      const expanded = state.workspace.expanded.has(entry.path);
      html += `<button class="tree-row dir" type="button" style="padding-left:${pad}px" data-action="toggle-dir" data-path="${escAttr(entry.path)}" title="${escAttr(entry.path)}">
        <span class="tree-chevron">${icon(expanded ? "chevronDown" : "chevronRight", 12)}</span>
        <span class="tree-icon">${icon(expanded ? "folderOpen" : "folder", 14)}</span>
        <span class="tree-name">${esc(entry.name)}</span>
      </button>`;
      if (expanded) html += renderTreeDir(entry.path, depth + 1);
    } else {
      const active = state.workspace.openFile?.path === entry.path;
      html += `<button class="tree-row file${active ? " active" : ""}" type="button" style="padding-left:${pad + 15}px" data-action="open-file" data-path="${escAttr(entry.path)}" title="${escAttr(entry.path)}">
        <span class="tree-icon">${icon("file", 14)}</span>
        <span class="tree-name">${esc(entry.name)}</span>
      </button>`;
    }
  }
  return html;
}

function renderEditorLines(content) {
  const lines = String(content || "").split("\n");
  return lines.map((_, idx) => idx + 1).join("\n");
}

function renderDiffHtml(diff) {
  const cap = 160000;
  const text = diff.length > cap ? `${diff.slice(0, cap)}\n… diff truncated in this view. Use git diff for the rest.` : diff;
  return text
    .split("\n")
    .map((line) => {
      let cls = "diff-line";
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git") || line.startsWith("index ")) cls += " meta";
      else if (line.startsWith("@@")) cls += " hunk";
      else if (line.startsWith("+")) cls += " add";
      else if (line.startsWith("-")) cls += " del";
      else if (line.startsWith("#")) cls += " meta";
      return `<span class="${cls}">${esc(line) || " "}</span>`;
    })
    .join("\n");
}

function renderTerminalOutput() {
  const lines = state.workspace.terminal.lines.slice(-1500);
  if (!lines.length) return `<div class="terminal-empty">${icon("terminal", 18)}<span>Commands run through OMP's bash tool with <code>excludeFromContext</code>. They stay out of the model transcript.</span></div>`;
  return lines
    .map((line) => {
      if (line.type === "cmd") return `<div class="term-line cmd"><span class="term-prompt">$</span><span>${esc(line.text)}</span></div>`;
      if (line.type === "sys") return `<div class="term-line sys">${esc(line.text)}</div>`;
      if (line.type === "err") return `<div class="term-line err">${esc(line.text)}</div>`;
      return `<div class="term-line out">${esc(line.text)}</div>`;
    })
    .join("");
}

function renderWorkspaceView() {
  const el = $("#view-workspace");
  if (!el) return;
  const ws = state.workspace;
  if (!ws.loaded && ws.loading) {
    el.innerHTML = `<div class="view-loading">${icon("loader", 20, "spin")}<span>Reading workspace…</span></div>`;
    return;
  }
  if (ws.error) {
    el.innerHTML = `<div class="view-empty"><div class="view-empty-icon">${icon("circleAlert", 24)}</div><h2>Could not read this workspace</h2><p>${esc(ws.error)}</p><button class="btn primary" type="button" data-action="refresh-workspace">${icon("refresh", 14)} Retry</button></div>`;
    return;
  }
  const git = ws.git || { repo: false };
  const changedCount = git.repo && Array.isArray(git.files) ? git.files.length : 0;
  const activeTab = ws.activeTab || "editor";
  const open = ws.openFile;
  let tabContent = "";

  if (activeTab === "editor") {
    if (!open) {
      tabContent = `<div class="view-empty compact"><div class="view-empty-icon">${icon("fileCode", 28)}</div><h3>No file open</h3><p>Choose a file from the tree to inspect or edit it. Unsaved edits stay in memory until you save.</p></div>`;
    } else if (open.kind === "image") {
      tabContent = `<div class="editor-toolbar"><div class="editor-path">${icon("image", 14)}<span>${esc(open.path)}</span><span class="pill tiny muted">${esc(open.language || "Image")}</span></div><div class="editor-actions"><button class="btn small" type="button" data-action="copy-text" data-text="${escAttr(open.path)}">${icon("copy", 13)} Copy path</button></div></div><div class="image-preview"><img src="${escAttr(open.dataUrl)}" alt="${escAttr(open.path)}" /></div>`;
    } else if (open.kind === "binary") {
      tabContent = `<div class="editor-toolbar"><div class="editor-path">${icon("file", 14)}<span>${esc(open.path)}</span><span class="pill tiny muted">${esc(open.language || "Binary")}</span></div></div><div class="view-empty compact"><div class="view-empty-icon">${icon("lock", 24)}</div><h3>Binary file</h3><p>${esc(open.reason || "This file cannot be edited as text.")} · ${fmtBytes(open.size || 0)}</p></div>`;
    } else {
      const content = open.content ?? "";
      const lineCount = content.split("\n").length;
      tabContent = `<div class="editor-toolbar">
          <div class="editor-path">${icon("fileCode", 14)}<span>${esc(open.path)}</span><span class="pill tiny muted">${esc(open.language || "Text")}</span>${open.dirty ? `<span class="dirty-dot" id="editor-dirty-dot" title="Unsaved changes"></span>` : `<span class="dirty-dot hidden" id="editor-dirty-dot"></span>`}</div>
          <div class="editor-actions">
            <button class="btn small" type="button" data-action="copy-text" data-text="${escAttr(open.path)}">${icon("copy", 13)} Copy path</button>
            <button class="btn small primary" type="button" data-action="save-file" id="save-file-btn" ${open.dirty ? "" : "disabled"}>${icon("save", 13)} Save</button>
          </div>
        </div>
        <div class="editor-shell">
          <pre class="editor-gutter" id="editor-gutter" aria-hidden="true">${lineCount}</pre>
          <textarea class="editor-textarea" id="editor-textarea" spellcheck="false" wrap="off" autocomplete="off" autocapitalize="off" aria-label="Edit ${escAttr(open.path)}">${esc(content)}</textarea>
        </div>`;
    }
  } else if (activeTab === "changes") {
    if (!git.repo) {
      tabContent = `<div class="view-empty compact"><div class="view-empty-icon">${icon("gitBranch", 28)}</div><h3>Not a git repository</h3><p>This workspace is not inside a git work tree. Git changes are unavailable for it.</p></div>`;
    } else {
      const files = Array.isArray(git.files) ? git.files : [];
      const untracked = files.filter((f) => f.untracked);
      tabContent = `<div class="changes-toolbar">
          <div class="branch-summary">${icon("gitBranch", 14)}<span class="branch-name">${esc(git.branch || "detached")}</span>${git.upstream ? `<span class="mono-dim">→ ${esc(git.upstream)}</span>` : ""}${git.ahead ? `<span class="pill tiny green">↑${git.ahead}</span>` : ""}${git.behind ? `<span class="pill tiny amber">↓${git.behind}</span>` : ""}</div>
          <button class="btn small" type="button" data-action="refresh-workspace">${icon("refresh", 13)} Refresh</button>
        </div>
        ${
          files.length || git.diff
            ? `${files.length ? `<div class="changed-file-grid">${files
                .map(
                  (file) => `<button class="changed-file-card" type="button" data-action="open-workspace-file" data-path="${escAttr(file.path)}" title="${escAttr(file.path)}">${statusBadgeForGit(file.status)}<span>${esc(file.path)}</span>${file.staged ? `<span class="pill tiny">staged</span>` : ""}</button>`,
                )
                .join("")}</div>` : ""}
               ${git.diff ? `<pre class="diff-view">${renderDiffHtml(git.diff)}</pre>` : `<div class="empty-note">No tracked changes to show. ${untracked.length ? "Untracked files are listed above; git diff omits them." : ""}</div>`}`
            : `<div class="view-empty compact"><div class="view-empty-icon">${icon("checkCircle", 28)}</div><h3>Working tree is clean</h3><p>No modified, staged, or untracked files.</p></div>`
        }`;
    }
  } else if (activeTab === "terminal") {
    const term = ws.terminal;
    tabContent = `<div class="terminal-panel">
        <div class="terminal-head">
          <div class="terminal-title">${icon("terminal", 14)}<span>Workspace terminal</span><span class="pill tiny muted">excluded from context</span></div>
          <div class="terminal-actions">
            ${term.running ? `<button class="btn small danger" type="button" data-action="terminal-stop">${icon("square", 12)} Stop</button>` : ""}
            <button class="btn small ghost" type="button" data-action="terminal-clear">${icon("trash", 13)} Clear</button>
          </div>
        </div>
        <div class="terminal-output" id="terminal-output" role="log" aria-live="polite">${renderTerminalOutput()}</div>
        <div class="terminal-input-row">
          <span class="terminal-prompt">$</span>
          <input id="terminal-input" type="text" autocomplete="off" spellcheck="false" placeholder="${term.running ? "Command running…" : "Run a command through omp bash"}" aria-label="Terminal command" ${term.running ? "disabled" : ""} />
          <button class="btn small" type="button" data-action="terminal-run" ${term.running ? "disabled" : ""}>${icon("cornerDownLeft", 13)} Run</button>
        </div>
      </div>`;
  }

  el.innerHTML = `<div class="view-container workspace-view">
    <div class="view-head">
      <div>
        <div class="view-eyebrow">Workspace</div>
        <h1>${esc(baseName(state.cwd) || "Workspace")}</h1>
        <div class="view-sub mono-dim" title="${escAttr(state.cwd)}">${esc(shortPath(state.cwd))}</div>
      </div>
      <div class="view-actions">
        <button class="btn" type="button" data-action="refresh-workspace">${icon("refresh", 14)} Refresh</button>
        <button class="btn" type="button" data-action="open-workspace-modal">${icon("folderOpen", 14)} Switch workspace</button>
      </div>
    </div>
    <div class="workspace-grid">
      <aside class="panel tree-panel">
        <div class="tree-head"><span>${icon("folder", 14)} Files</span><button class="icon-btn tiny" type="button" data-action="refresh-workspace" aria-label="Refresh file tree" title="Refresh tree">${icon("refresh", 13)}</button></div>
        <div class="tree-scroll">${renderTreeDir("", 0) || `<div class="empty-note small">This folder is empty.</div>`}</div>
      </aside>
      <section class="panel workspace-main">
        <div class="panel-tabs">
          <div class="tab-row" role="tablist" aria-label="Workspace tools">
            <button class="tab-btn${activeTab === "editor" ? " active" : ""}" type="button" role="tab" aria-selected="${activeTab === "editor"}" data-action="ws-tab" data-tab="editor">${icon("fileCode", 14)} Editor</button>
            <button class="tab-btn${activeTab === "changes" ? " active" : ""}" type="button" role="tab" aria-selected="${activeTab === "changes"}" data-action="ws-tab" data-tab="changes">${icon("gitBranch", 14)} Changes ${changedCount ? `<span class="tab-count">${changedCount}</span>` : ""}</button>
            <button class="tab-btn${activeTab === "terminal" ? " active" : ""}" type="button" role="tab" aria-selected="${activeTab === "terminal"}" data-action="ws-tab" data-tab="terminal">${icon("terminal", 14)} Terminal</button>
          </div>
          <div class="tab-row-meta">${git.repo ? `<span class="pill tiny">${icon("gitBranch", 11)} ${esc(git.branch || "repo")}</span>` : ""}</div>
        </div>
        <div class="workspace-panel-body ${activeTab === "editor" ? "editor-tab" : ""}">${tabContent}</div>
      </section>
    </div>
  </div>`;

  if (activeTab === "terminal") {
    const out = $("#terminal-output");
    if (out) out.scrollTop = out.scrollHeight;
  }
}

async function refreshWorkspaceAndGit() {
  state.workspace.gitLoading = true;
  try {
    const [tree, git] = await Promise.all([
      api(`/api/workspace/tree?path=`).catch(() => ({ entries: state.workspace.tree.get("") || [] })),
      api("/api/workspace/git").catch(() => state.workspace.git || { repo: false }),
    ]);
    state.workspace.tree.set("", tree.entries || []);
    state.workspace.git = git;
    state.workspace.loaded = true;
    state.workspace.error = null;
  } catch (err) {
    state.workspace.error = errorMessage(err);
  } finally {
    state.workspace.gitLoading = false;
  }
  if (state.view === "workspace") renderWorkspaceView();
  renderRightPanel();
}

async function loadGit() {
  state.workspace.gitLoading = true;
  try {
    const git = await api("/api/workspace/git");
    state.workspace.git = git;
  } catch {
    if (!state.workspace.git) state.workspace.git = { repo: false };
  } finally {
    state.workspace.gitLoading = false;
  }
  renderRightPanel();
  if (state.view === "workspace" && document.activeElement?.id !== "editor-textarea") renderWorkspaceView();
}

async function confirmDiscardFile() {
  if (!state.workspace.openFile?.dirty) return true;
  return askConfirm({
    title: "Discard unsaved changes?",
    message: `“${state.workspace.openFile.path}” has unsaved edits. Opening another file will discard them.`,
    confirmLabel: "Discard changes",
    danger: true,
  });
}

async function openWorkspaceFile(path, preferredTab = null) {
  if (!path) return;
  if (!(await confirmDiscardFile())) return;
  try {
    const data = await api(`/api/workspace/file?path=${encodeURIComponent(path)}`);
    state.workspace.openFile = {
      ...data,
      originalContent: data.kind === "text" ? data.content : null,
      dirty: false,
    };
    state.workspace.activeTab = preferredTab || "editor";
    if (state.view !== "workspace") state.view = "workspace";
    renderSideNav();
    renderTopbar();
    renderCurrentView();
    renderRightPanel();
    if (data.kind === "text") {
      const ta = $("#editor-textarea");
      if (ta) ta.focus();
    }
  } catch (err) {
    notifyError(err);
  }
}

async function saveOpenFile() {
  const open = state.workspace.openFile;
  if (!open || open.kind !== "text" || !open.dirty) return;
  try {
    const data = await api("/api/workspace/file", { method: "POST", body: { path: open.path, content: open.content } });
    open.dirty = false;
    open.originalContent = open.content;
    open.size = data.size;
    open.mtime = data.mtime;
    toast(`Saved ${open.path}`, "success", 2600);
    updateEditorDirtyDom();
    void loadGit();
  } catch (err) {
    notifyError(err);
  }
}

function updateEditorDirtyDom() {
  const open = state.workspace.openFile;
  if (!open) return;
  const dot = $("#editor-dirty-dot");
  if (dot) dot.classList.toggle("hidden", !open.dirty);
  const save = $("#save-file-btn");
  if (save) save.disabled = !open.dirty;
}

function updateEditorFromTextarea() {
  const ta = $("#editor-textarea");
  const open = state.workspace.openFile;
  if (!ta || !open) return;
  open.content = ta.value;
  open.dirty = ta.value !== open.originalContent;
  const gutter = $("#editor-gutter");
  if (gutter) gutter.textContent = open.content.split("\n").map((_, i) => i + 1).join("\n");
  const wrap = ta.closest(".editor-shell");
  if (wrap) wrap.style.setProperty("--line-count", String(open.content.split("\n").length));
  updateEditorDirtyDom();
}

async function runTerminalCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd || state.workspace.terminal.running) return;
  if (!state.rpcReady) {
    toast("OMP runtime is not ready", "error");
    return;
  }
  const term = state.workspace.terminal;
  term.lines.push({ type: "cmd", text: cmd });
  if (term.lines.length > 2500) term.lines = term.lines.slice(-2000);
  term.history.push(cmd);
  term.index = term.history.length;
  term.running = true;
  term.currentCommand = cmd;
  const id = rpc.nextId("term");
  term.currentId = id;
  const payload = { command: cmd };
  if (state.readyInfo?.supportsBashExcludeFromContext) payload.excludeFromContext = true;
  renderWorkspaceView();
  const input = $("#terminal-input");
  const hadFocus = document.activeElement?.id === "terminal-input";
  try {
    const data = await rpc.send("bash", payload, 180000, id);
    const output = typeof data?.output === "string" ? data.output : extractToolOutput(data);
    if (output) {
      term.lines.push({ type: data?.exitCode ? "out" : "out", text: output.replace(/\n$/, "") });
    }
    if (data?.cancelled) {
      term.lines.push({ type: "sys", text: "Command cancelled." });
    } else if (data?.exitCode && data.exitCode !== 0) {
      term.lines.push({ type: "err", text: `exit code ${data.exitCode}` });
    } else if (!output) {
      term.lines.push({ type: "sys", text: "Command finished with no output." });
    }
  } catch (err) {
    term.lines.push({ type: "err", text: errorMessage(err) });
  } finally {
    term.running = false;
    term.currentId = null;
    term.currentCommand = "";
    if (state.view === "workspace" && state.workspace.activeTab === "terminal") {
      renderWorkspaceView();
      if (hadFocus) {
        const nextInput = $("#terminal-input");
        if (nextInput) nextInput.focus();
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Models view                                                         */
/* ------------------------------------------------------------------ */

async function ensureModelsCatalog() {
  if (state.modelsData.loading) return;
  if (state.modelsData.loaded && state.picker) return;
  state.modelsData.loading = true;
  state.modelsData.error = null;
  if (state.view === "models") renderModelsView();
  try {
    const [picker, modelsRes, providers] = await Promise.all([
      rpc.send("get_model_picker", { query: "", limit: 200 }, 20000).catch(() => null),
      rpc.send("get_available_models", {}, 60000).catch((err) => ({ error: errorMessage(err) })),
      rpc.send("get_login_providers", {}, 15000).catch(() => null),
    ]);
    if (picker) state.picker = picker;
    if (Array.isArray(modelsRes?.models)) {
      state.modelsData.models = modelsRes.models.map((m) => ({
        id: m.id || "",
        provider: m.provider || "",
        name: m.name || m.id || "",
        reasoning: m.reasoning === true || Boolean(m.thinking),
        vision: Array.isArray(m.input) && m.input.includes("image"),
        contextWindow: m.contextWindow || null,
        maxTokens: m.maxTokens || null,
        cost: isObj(m.cost) ? m.cost : {},
      }));
    } else if (modelsRes?.error) {
      state.modelsData.error = modelsRes.error;
    }
    if (Array.isArray(providers?.providers)) state.loginProviders = providers.providers;
    state.modelsData.loaded = true;
  } catch (err) {
    state.modelsData.error = errorMessage(err);
  } finally {
    state.modelsData.loading = false;
  }
  if (state.view === "models") renderModelsView();
  if (state.view === "chat") renderComposer();
}

async function ensureConfigLoaded(force = false) {
  if (state.configStore.loading) return;
  if (state.configStore.loaded && !force) return;
  state.configStore.loading = true;
  state.configStore.error = null;
  if (state.view === "settings" || state.view === "models") renderCurrentView();
  try {
    const data = await api("/api/config");
    state.configStore.data = data.config || {};
    state.configStore.path = data.path || state.configPath || "";
    state.configStore.loaded = true;
  } catch (err) {
    state.configStore.error = errorMessage(err);
  } finally {
    state.configStore.loading = false;
  }
  if (state.view === "settings") renderSettingsView();
  else if (state.view === "models") renderModelsView();
  if (state.view === "chat") renderComposer();
}

function configValue(key) {
  const entry = state.configStore.data?.[key];
  return isObj(entry) ? entry.value : undefined;
}

function renderModelsView() {
  const el = $("#view-models");
  if (!el) return;
  if (state.modelsData.loading && !state.modelsData.loaded) {
    el.innerHTML = `<div class="view-loading">${icon("loader", 20, "spin")}<span>Loading model catalog…</span></div>`;
    return;
  }
  const data = state.modelsData;
  const models = data.models || [];
  const query = (state.modelMenuSearch || "").trim().toLowerCase();
  const providerFilter = state.modelsView?.provider || el.dataset.providerFilter || "all";
  const providers = Array.from(new Set(models.map((m) => m.provider))).sort();
  const filtered = models.filter((m) => {
    if (providerFilter !== "all" && m.provider !== providerFilter) return false;
    if (!query) return true;
    return `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(query);
  });
  const current = state.rpcState?.model || null;
  const currentKey = current ? `${current.provider}/${current.id}` : "";
  const roles = configValue("modelRoles");
  const roleRows = [
    { key: "default", label: "Default", value: roles?.default || (current ? `${current.provider}/${current.id}` : "") },
    { key: "smol", label: "Smol", value: roles?.smol || "" },
    { key: "slow", label: "Slow", value: roles?.slow || "" },
    { key: "plan", label: "Plan", value: roles?.plan || "" },
  ];
  const providersList = state.loginProviders || [];
  const loginCards = providersList
    .map(
      (p) => `<div class="auth-card${p.authenticated ? " authenticated" : ""}">
        <div class="auth-main">
          <span class="auth-dot ${p.authenticated ? "online" : "offline"}"></span>
          <div class="auth-text"><strong>${esc(p.name || p.id)}</strong><span class="mono-dim">${esc(p.id)}</span></div>
          <span class="pill tiny ${p.authenticated ? "green" : "muted"}">${p.authenticated ? "Connected" : p.available === false ? "Unavailable" : "Not signed in"}</span>
        </div>
        ${p.authenticated ? `<button class="btn small ghost" type="button" data-action="logout-provider" data-provider="${escAttr(p.id)}">Accounts</button>` : `<button class="btn small" type="button" data-action="login-provider" data-provider="${escAttr(p.id)}" ${p.available === false ? "disabled" : ""}>Sign in</button>`}
      </div>`,
    )
    .join("");

  el.innerHTML = `<div class="view-container models-view">
    <div class="view-head">
      <div>
        <div class="view-eyebrow">Models &amp; accounts</div>
        <h1>Models</h1>
        <div class="view-sub">${models.length ? `${models.length} models across ${providers.length} providers. The current session picks with <span class="mono">${esc(currentKey || "none")}</span>.` : "Model catalog is empty or unavailable."}</div>
      </div>
      <div class="view-actions">
        <button class="btn" type="button" data-action="refresh-models">${icon("refresh", 14)} Refresh</button>
      </div>
    </div>
    ${data.error ? `<div class="inline-banner error">${icon("circleAlert", 15)}<span>${esc(data.error)}</span></div>` : ""}
    <div class="role-grid">
      ${roleRows
        .map(
          (role) => `<div class="role-card">
            <div class="role-label">${esc(role.label)} role</div>
            <div class="role-value mono">${esc(role.value || "Auto")}</div>
            <div class="role-note">${role.key === "default" ? "Used for normal chat turns" : role.key === "smol" ? "Fast/lightweight tasks" : role.key === "slow" ? "Deep reasoning and review" : "Architecture planning"}</div>
          </div>`,
        )
        .join("")}
    </div>

    <section class="card-section">
      <div class="section-head"><div><h2>Available models</h2><p>Pick a model for this session. Provider credentials and catalog details come from your OMP profile.</p></div></div>
      <div class="filter-bar">
        <label class="filter-search">${icon("search", 15)}<input id="models-search" type="search" placeholder="Search models or providers…" value="${escAttr(state.modelMenuSearch)}" autocomplete="off" /></label>
        <select id="models-provider" class="select-input" aria-label="Filter by provider">
          <option value="all"${providerFilter === "all" ? " selected" : ""}>All providers (${models.length})</option>
          ${providers
            .map((p) => {
              const count = models.filter((m) => m.provider === p).length;
              return `<option value="${escAttr(p)}"${providerFilter === p ? " selected" : ""}>${esc(p)} (${count})</option>`;
            })
            .join("")}
        </select>
      </div>
      ${
        filtered.length
          ? `<div class="model-list">${filtered
              .map((m) => {
                const isCurrent = `${m.provider}/${m.id}` === currentKey;
                const priceIn = m.cost?.input != null ? `$${Number(m.cost.input).toFixed(2)}` : "—";
                const priceOut = m.cost?.output != null ? `$${Number(m.cost.output).toFixed(2)}` : "—";
                return `<button class="model-row${isCurrent ? " current" : ""}" type="button" data-action="select-model" data-provider="${escAttr(m.provider)}" data-id="${escAttr(m.id)}">
                  <span class="model-logo">${esc((m.provider || "?").slice(0, 1).toUpperCase())}</span>
                  <span class="model-main">
                    <span class="model-name">${esc(m.name || m.id)}${isCurrent ? `<span class="pill tiny amber">Current</span>` : ""}</span>
                    <span class="model-id mono-dim">${esc(m.provider)}/${esc(m.id)}</span>
                  </span>
                  <span class="model-badges">
                    ${m.reasoning ? `<span class="pill tiny violet">reasoning</span>` : ""}
                    ${m.vision ? `<span class="pill tiny blue">vision</span>` : ""}
                    ${m.contextWindow ? `<span class="pill tiny muted">${fmtTokens(m.contextWindow)} ctx</span>` : ""}
                  </span>
                  <span class="model-price"><span>${priceIn} / ${priceOut}</span><small>per 1M in/out</small></span>
                  <span class="model-use">${isCurrent ? icon("check", 15) : icon("arrowRight", 14)}</span>
                </button>`;
              })
              .join("")}</div>`
          : `<div class="empty-note">No models match the current filter.</div>`
      }
    </section>

    <section class="card-section">
      <div class="section-head"><div><h2>Provider accounts</h2><p>OMP stores credentials in its own profile. Signing in here runs the harness login flow.</p></div></div>
      ${loginCards ? `<div class="auth-grid">${loginCards}</div>` : `<div class="empty-note">Provider accounts are not available yet.</div>`}
    </section>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Extensions view                                                     */
/* ------------------------------------------------------------------ */

async function ensureExtensionsData(force = false) {
  if (state.extensions.loading) return;
  if (state.extensions.loaded && !force) return;
  state.extensions.loading = true;
  state.extensions.error = null;
  if (state.view === "extensions") renderExtensionsView();
  try {
    const [ext, skills] = await Promise.all([api("/api/extensions"), api("/api/skills")]);
    state.extensions.data = { ...ext, skills: Array.isArray(skills.skills) ? skills.skills : [] };
    state.extensions.loaded = true;
  } catch (err) {
    state.extensions.error = errorMessage(err);
  } finally {
    state.extensions.loading = false;
  }
  if (state.view === "extensions") renderExtensionsView();
}

function extTabs(data) {
  return [
    { id: "skills", label: "Skills", count: data.skills?.length || 0 },
    { id: "commands", label: "Commands", count: state.commands.length },
    { id: "mcp", label: "MCP", count: data.mcp?.length || 0 },
    { id: "plugins", label: "Plugins", count: (data.plugins?.npm?.length || 0) + (data.plugins?.marketplace?.length || 0) },
    { id: "rules", label: "Rules", count: data.rules?.length || 0 },
    { id: "agents", label: "Agents", count: data.agents?.length || 0 },
  ];
}

function findExtDoc(kind, path) {
  const data = state.extensions.data;
  if (!data) return null;
  if (kind === "skills") return (data.skills || []).find((s) => s.filePath === path || s.name === path);
  if (kind === "rules") return (data.rules || []).find((r) => r.path === path);
  if (kind === "agents") return (data.agents || []).find((a) => a.path === path);
  return null;
}

function renderExtensionsView() {
  const el = $("#view-extensions");
  if (!el) return;
  if ((state.extensions.loading && !state.extensions.loaded) || !state.extensions.loaded) {
    if (state.extensions.error) {
      el.innerHTML = `<div class="view-empty"><div class="view-empty-icon">${icon("circleAlert", 24)}</div><h2>Could not load extensions</h2><p>${esc(state.extensions.error)}</p><button class="btn primary" type="button" data-action="refresh-extensions">${icon("refresh", 14)} Retry</button></div>`;
      return;
    }
    el.innerHTML = `<div class="view-loading">${icon("loader", 20, "spin")}<span>Reading skills, MCP servers, plugins, and rules…</span></div>`;
    return;
  }
  const data = state.extensions.data;
  const tabs = extTabs(data);
  if (!tabs.some((t) => t.id === state.extensions.tab)) state.extensions.tab = "skills";
  const tab = state.extensions.tab;
  const query = (state.extensions.search || "").trim().toLowerCase();
  const match = (...parts) => !query || parts.filter(Boolean).join(" ").toLowerCase().includes(query);
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];
  let body = "";

  if (tab === "skills") {
    const skills = (data.skills || []).filter((s) => match(s.name, s.description, s.filePath, s.source));
    body = skills.length
      ? `<div class="card-grid">${skills
          .map(
            (skill) => `<article class="ext-card skill-card">
              <div class="ext-card-head">
                <span class="ext-icon">${icon("sparkles", 16)}</span>
                <div class="ext-card-title"><h3>${esc(skill.name)}</h3><div class="ext-meta"><span class="pill tiny">${esc(skill.source || "skill")}</span><span class="mono-dim">${esc(shortPath(skill.baseDir || skill.filePath || ""))}</span></div></div>
              </div>
              <p class="ext-desc">${esc(skill.description || "No description provided.")}</p>
              <div class="ext-card-actions">
                <button class="btn small primary" type="button" data-action="use-skill" data-name="${escAttr(skill.name)}">${icon("message", 13)} Use in chat</button>
                <button class="btn small" type="button" data-action="view-ext-doc" data-kind="skills" data-key="${escAttr(skill.filePath || skill.name)}">${icon("book", 13)} View</button>
              </div>
            </article>`,
          )
          .join("")}</div>`
      : `<div class="empty-note">No skills match this search. Add skills under <code>~/.omp/agent/skills</code> or a project <code>.omp/skills</code> folder.</div>`;
  } else if (tab === "commands") {
    const commands = filterCommands("").filter((cmd) => match(cmd.name, cmd.description, cmd.source, Array.isArray(cmd.aliases) ? cmd.aliases.join(" ") : ""));
    body = commands.length
      ? `<div class="command-list">${commands
          .map(
            (cmd) => `<button class="command-row" type="button" data-action="use-command" data-name="${escAttr(cmd.name || "")}">
              <span class="command-glyph">${icon("command", 15)}</span>
              <span class="command-main"><span class="command-name">/${esc(cmd.name || "")}</span><span class="command-desc">${esc(cmd.description || "Slash command")}</span>${cmd.input?.hint ? `<span class="command-hint">${esc(cmd.input.hint)}</span>` : ""}</span>
              ${cmd.source ? `<span class="pill tiny">${esc(cmd.source)}</span>` : ""}
              ${icon("arrowRight", 13)}
            </button>`,
          )
          .join("")}</div>`
      : `<div class="empty-note">No commands match this search.</div>`;
  } else if (tab === "mcp") {
    const servers = (data.mcp || []).filter((s) => match(s.name, s.command, s.url, s.scope, s.type));
    body = servers.length
      ? `<div class="ext-list">${servers
          .map((server) => {
            const transport = server.type || (server.url ? "http" : "stdio");
            const target = server.url || [server.command, ...(server.args || [])].filter(Boolean).join(" ");
            return `<article class="ext-row">
              <span class="ext-icon">${icon("plug", 16)}</span>
              <div class="ext-row-main">
                <div class="ext-row-title"><strong>${esc(server.name)}</strong><span class="pill tiny ${server.enabled ? "green" : "muted"}">${server.enabled ? "enabled" : "disabled"}</span><span class="pill tiny">${esc(server.scope || "project")}</span><span class="pill tiny muted">${esc(transport)}</span></div>
                <div class="ext-row-sub mono-dim">${esc(target || "no command")}</div>
              </div>
              <button class="icon-btn tiny" type="button" data-action="copy-text" data-text="${escAttr(target || server.name)}" title="Copy command">${icon("copy", 13)}</button>
            </article>`;
          })
          .join("")}</div>`
      : `<div class="empty-state-card"><div class="view-empty-icon">${icon("plug", 24)}</div><h3>No MCP servers configured</h3><p>Add servers to <code>~/.omp/agent/mcp.json</code> or <code>.omp/mcp.json</code>. OMP connects them when a session starts.</p><div class="path-box"><code>${esc(shortPath(state.agentDir ? `${state.agentDir}/mcp.json` : "~/.omp/agent/mcp.json"))}</code><button class="icon-btn tiny" type="button" data-action="copy-text" data-text="${escAttr(state.agentDir ? `${state.agentDir}/mcp.json` : "~/.omp/agent/mcp.json")}" title="Copy path">${icon("copy", 13)}</button></div></div>`;
  } else if (tab === "plugins") {
    const normalize = (items) =>
      (items || []).map((item) => (typeof item === "string" ? { name: item } : isObj(item) ? { name: item.name || item.package || item.id || "plugin", version: item.version || "", description: item.description || "", enabled: item.enabled !== false } : { name: String(item) }));
    const npm = normalize(data.plugins?.npm);
    const market = normalize(data.plugins?.marketplace);
    const all = [...npm.map((p) => ({ ...p, channel: "npm" })), ...market.map((p) => ({ ...p, channel: "marketplace" }))].filter((p) => match(p.name, p.description, p.channel));
    body = all.length
      ? `<div class="ext-list">${all
          .map(
            (plugin) => `<article class="ext-row">
              <span class="ext-icon">${icon("package", 16)}</span>
              <div class="ext-row-main"><div class="ext-row-title"><strong>${esc(plugin.name)}</strong>${plugin.version ? `<span class="pill tiny muted">v${esc(plugin.version)}</span>` : ""}<span class="pill tiny ${plugin.enabled ? "green" : "muted"}">${plugin.enabled ? "enabled" : "disabled"}</span><span class="pill tiny">${esc(plugin.channel)}</span></div>${plugin.description ? `<div class="ext-row-sub">${esc(plugin.description)}</div>` : ""}</div>
            </article>`,
          )
          .join("")}</div>`
      : `<div class="empty-state-card"><div class="view-empty-icon">${icon("package", 24)}</div><h3>No plugins installed</h3><p>Install and manage OMP plugins from a terminal. They appear here after the next refresh.</p><div class="path-box"><code>omp plugin install &lt;package&gt;</code><button class="icon-btn tiny" type="button" data-action="copy-text" data-text="omp plugin install " title="Copy command">${icon("copy", 13)}</button></div></div>`;
  } else if (tab === "rules" || tab === "agents") {
    const rows = (data[tab] || []).filter((row) => match(row.name, row.description, row.path));
    const isRule = tab === "rules";
    body = rows.length
      ? `<div class="card-grid">${rows
          .map(
            (row) => `<article class="ext-card">
              <div class="ext-card-head">
                <span class="ext-icon">${icon(isRule ? "shield" : "bot", 16)}</span>
                <div class="ext-card-title"><h3>${esc(row.name)}</h3><div class="ext-meta"><span class="pill tiny">${esc(row.scope || (isRule ? "rule" : "agent"))}</span><span class="mono-dim">${esc(shortPath(row.path || ""))}</span></div></div>
              </div>
              <p class="ext-desc">${esc(row.description || (isRule ? "Always-on or scoped rule loaded into the agent context." : "Task agent definition discovered by OMP."))}</p>
              <div class="ext-card-actions">
                <button class="btn small" type="button" data-action="view-ext-doc" data-kind="${tab}" data-key="${escAttr(row.path || row.name)}">${icon("book", 13)} View</button>
              </div>
            </article>`,
          )
          .join("")}</div>`
      : `<div class="empty-state-card"><div class="view-empty-icon">${icon(isRule ? "shield" : "bot", 24)}</div><h3>No local ${isRule ? "rules" : "agents"} found</h3><p>${isRule ? "Rules live in ~/.omp/agent/rules or .omp/rules." : "Local agent definitions live in ~/.omp/agent/agents or .omp/agents. Built-in task agents are still available to the model through the task tool."}</p></div>`;
  }

  el.innerHTML = `<div class="view-container extensions-view">
    <div class="view-head">
      <div>
        <div class="view-eyebrow">Harness extensions</div>
        <h1>Extensions</h1>
        <div class="view-sub">Skills, slash commands, MCP servers, plugins, rules, and agents discovered by OMP for this workspace.</div>
      </div>
      <div class="view-actions"><button class="btn" type="button" data-action="refresh-extensions">${icon("refresh", 14)} Refresh</button></div>
    </div>
    <div class="ext-toolbar">
      <div class="seg-tabs" role="tablist" aria-label="Extension categories">
        ${tabs
          .map(
            (t) => `<button class="seg-tab${t.id === tab ? " active" : ""}" type="button" role="tab" aria-selected="${t.id === tab}" data-action="extensions-tab" data-tab="${t.id}">${esc(t.label)}<span class="seg-count">${t.count}</span></button>`,
          )
          .join("")}
      </div>
      <label class="filter-search compact-search">${icon("search", 14)}<input id="extensions-search" type="search" placeholder="Filter ${esc(tab)}…" value="${escAttr(state.extensions.search || "")}" autocomplete="off" /></label>
    </div>
    ${warnings.length ? `<details class="warnings-box"><summary>${icon("warning", 14)} ${warnings.length} discovery warning${warnings.length === 1 ? "" : "s"}</summary><pre>${esc(warnings.join("\n"))}</pre></details>` : ""}
    ${body}
  </div>`;

  const search = $("#extensions-search");
  if (search) {
    search.addEventListener("input", () => {
      state.extensions.search = search.value;
      const pos = search.selectionStart;
      renderExtensionsView();
      const next = $("#extensions-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* Usage view                                                          */
/* ------------------------------------------------------------------ */

async function ensureUsageData(force = false) {
  if (state.usage.loading) return;
  if (state.usage.loaded && !force) return;
  state.usage.loading = true;
  state.usage.error = null;
  if (state.view === "usage") renderUsageView();
  try {
    const data = await api(`/api/stats${force ? "?refresh=1" : ""}`);
    if (data.ok) state.usage.stats = data.stats;
    else state.usage.error = data.error || "Could not read usage statistics";
    state.usage.loaded = true;
  } catch (err) {
    state.usage.error = errorMessage(err);
  } finally {
    state.usage.loading = false;
  }
  if (state.view === "usage") renderUsageView();
}

async function loadUsageLimits(force = false) {
  if (state.usage.limitsLoading) return;
  state.usage.limitsLoading = true;
  state.usage.limitsError = null;
  renderUsageView();
  try {
    const data = await api(`/api/usage${force ? "?refresh=1" : ""}`);
    if (data.ok) state.usage.limits = data.usage;
    else state.usage.limitsError = data.error || "Could not read provider limits";
  } catch (err) {
    state.usage.limitsError = errorMessage(err);
  } finally {
    state.usage.limitsLoading = false;
  }
  if (state.view === "usage") renderUsageView();
}

function fmtPercent(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return "0%";
  return `${(n * 100).toFixed(n > 0 && n < 0.1 ? 1 : 0)}%`;
}

function renderUsageLimits() {
  if (state.usage.limitsLoading) {
    return `<div class="login-wait">${icon("loader", 15, "spin")}<span>Checking provider accounts…</span></div>`;
  }
  if (state.usage.limitsError) {
    return `<div class="inline-banner error">${icon("circleAlert", 14)}<span>${esc(state.usage.limitsError)}</span></div>`;
  }
  const limits = state.usage.limits;
  if (!limits) {
    return `<div class="empty-note small">Provider limit checks contact each authenticated provider. Click the button above to run one.</p>`;
  }
  const reports = Array.isArray(limits) ? limits : Array.isArray(limits.reports) ? limits.reports : [];
  if (!reports.length) {
    return `<div class="empty-note small">No provider accounts reported usage limits. This can happen with API-key accounts or when the provider does not expose limits.</div>`;
  }
  return `<div class="limits-list">${reports
    .map((report) => `<pre class="limits-json">${esc(JSON.stringify(report, null, 2))}</pre>`)
    .join("")}</div>`;
}

function renderUsageView() {
  const el = $("#view-usage");
  if (!el) return;
  if (state.usage.loading && !state.usage.loaded) {
    el.innerHTML = `<div class="view-loading">${icon("loader", 20, "spin")}<span>Reading usage history…</span></div>`;
    return;
  }
  const stats = state.usage.stats;
  const overall = stats?.overall || null;
  const byModel = Array.isArray(stats?.byModel) ? stats.byModel : [];
  const session = state.sessionStats || {};
  const sessionSt = state.rpcState || {};
  const maxCost = Math.max(1e-9, ...byModel.map((m) => Number(m.totalCost || 0)));
  const sessionContext = sessionSt.contextUsage || session.contextUsage || null;
  const sessionCost = session.cost ?? 0;
  const statCards = overall
    ? [
        { label: "Total spend", value: fmtCost(overall.totalCost), sub: `${overall.totalRequests || 0} requests` },
        { label: "Requests", value: String(overall.totalRequests || 0), sub: `${overall.failedRequests || 0} failed · ${fmtPercent(overall.errorRate)} error rate` },
        { label: "Tokens", value: fmtTokens((overall.totalInputTokens || 0) + (overall.totalOutputTokens || 0)), sub: `${fmtTokens(overall.totalInputTokens || 0)} in · ${fmtTokens(overall.totalOutputTokens || 0)} out` },
        { label: "Cache hit rate", value: fmtPercent(overall.cacheRate), sub: `${fmtPercent(overall.cacheSavings)} cache savings` },
        { label: "Average speed", value: overall.avgTokensPerSecond ? `${Math.round(overall.avgTokensPerSecond)} tok/s` : "—", sub: overall.avgTtft ? `TTFT ${fmtDuration(overall.avgTtft)}` : "no timing data" },
        { label: "Avg duration", value: overall.avgDuration ? fmtDuration(overall.avgDuration) : "—", sub: `${fmtTokens(overall.totalCacheReadTokens || 0)} cache read` },
      ]
    : [];
  el.innerHTML = `<div class="view-container usage-view">
    <div class="view-head">
      <div>
        <div class="view-eyebrow">Local telemetry</div>
        <h1>Usage</h1>
        <div class="view-sub">Aggregated from OMP's local usage history across sessions on this machine. Nothing is uploaded from this screen.</div>
      </div>
      <div class="view-actions">
        <button class="btn" type="button" data-action="refresh-usage">${icon("refresh", 14)} Refresh</button>
      </div>
    </div>
    ${state.usage.error ? `<div class="inline-banner error">${icon("circleAlert", 15)}<span>${esc(state.usage.error)}</span></div>` : ""}
    ${
      overall
        ? `<div class="stat-grid">${statCards
            .map(
              (card) => `<div class="stat-card"><span class="stat-label">${esc(card.label)}</span><span class="stat-value">${esc(card.value)}</span><span class="stat-sub">${esc(card.sub)}</span></div>`,
            )
            .join("")}</div>`
        : !state.usage.error
          ? `<div class="empty-state-card"><div class="view-empty-icon">${icon("chart", 24)}</div><h3>No usage history yet</h3><p>Run a few prompts and OMP will record token and cost usage here.</p></div>`
          : ""
    }
    <div class="usage-grid">
      <section class="card-section usage-models">
        <div class="section-head"><div><h2>Usage by model</h2><p>${byModel.length} models with recorded requests.</p></div></div>
        ${
          byModel.length
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th>Model</th><th>Requests</th><th>Tokens in / out</th><th>Cache</th><th>Speed</th><th>Cost</th></tr></thead>
                <tbody>${byModel
                  .slice()
                  .sort((a, b) => Number(b.totalCost || 0) - Number(a.totalCost || 0))
                  .map((row) => {
                    const pct = Math.max(2, Math.round((Number(row.totalCost || 0) / maxCost) * 100));
                    return `<tr>
                      <td><div class="table-model"><span class="model-logo small">${esc(String(row.provider || "?").slice(0, 1).toUpperCase())}</span><span><strong>${esc(row.model || "unknown")}</strong><small>${esc(row.provider || "")}</small></span></div></td>
                      <td>${row.totalRequests || 0}<small>${fmtPercent(row.errorRate)} err</small></td>
                      <td>${fmtTokens(row.totalInputTokens || 0)} <span class="muted">/</span> ${fmtTokens(row.totalOutputTokens || 0)}</td>
                      <td>${fmtPercent(row.cacheRate)}</td>
                      <td>${row.avgTokensPerSecond ? `${Math.round(row.avgTokensPerSecond)} t/s` : "—"}</td>
                      <td><div class="cost-cell"><span>${fmtCost(row.totalCost)}</span><span class="bar-track"><span style="width:${pct}%"></span></span></div></td>
                    </tr>`;
                  })
                  .join("")}</tbody>
              </table></div>`
            : `<div class="empty-note">No per-model rows available.</div>`
        }
      </section>
      <div class="usage-side">
        <section class="card-section">
          <div class="section-head"><div><h2>This session</h2><p>Current RPC session only.</p></div></div>
          <div class="session-usage-grid">
            <div><span>Messages</span><strong>${session.totalMessages ?? sessionSt.messageCount ?? 0}</strong></div>
            <div><span>Tool calls</span><strong>${session.toolCalls ?? 0}</strong></div>
            <div><span>Session cost</span><strong>${fmtCost(sessionCost)}</strong></div>
            <div><span>Context</span><strong>${sessionContext ? `${fmtTokens(sessionContext.tokens)} / ${fmtTokens(sessionContext.contextWindow)}` : "—"}</strong></div>
          </div>
          ${sessionContext ? `<div class="progress-track wide"><span style="width:${Math.min(100, Number(sessionContext.percent || 0))}%"></span></div>` : ""}
        </section>
        <section class="card-section">
          <div class="section-head"><div><h2>Provider limits</h2><p>Quota and allowance data for signed-in accounts.</p></div><button class="btn small" type="button" data-action="check-usage-limits" ${state.usage.limitsLoading ? "disabled" : ""}>${icon("globe", 13)} Check limits</button></div>
          ${renderUsageLimits()}
        </section>
      </div>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Settings view                                                       */
/* ------------------------------------------------------------------ */

const SETTING_GROUP_PREFIXES = {
  appearance: new Set(["theme", "tui", "composer", "statusLine", "symbolPreset", "terminal", "editor", "spinner"]),
  models: new Set([
    "modelRoles",
    "defaultThinkingLevel",
    "enabledModels",
    "disabledProviders",
    "modelProviderOrder",
    "cycleOrder",
    "model",
    "models",
    "modelPresets",
    "maxCost",
    "warnCost",
  ]),
  tools: new Set(["tools", "bash", "bashInterceptor", "toolInterceptor", "lsp", "mcp", "computer", "security"]),
  session: new Set([
    "session",
    "compaction",
    "retry",
    "steeringMode",
    "followUpMode",
    "interruptMode",
    "queueMode",
    "goal",
    "plan",
    "prewalk",
    "advisor",
    "autoResume",
    "idle",
    "startup",
    "loop",
    "handoff",
    "autoresearch",
  ]),
  providers: new Set(["providers", "auth", "webSearch", "searxng", "stt", "live", "tts"]),
  capabilities: new Set([
    "skills",
    "autolearn",
    "memory",
    "memories",
    "extensions",
    "hooks",
    "rules",
    "commands",
    "contextFiles",
    "plugin",
    "plugins",
    "tasks",
    "task",
    "eval",
    "python",
    "js",
    "dev",
    "spell",
    "spelling",
    "title",
    "magicKeywords",
    "ttsr",
    "collab",
    "vibe",
    "share",
    "images",
  ]),
};

const SETTING_CATEGORY_LABELS = {
  appearance: "Appearance & terminal",
  models: "Models",
  tools: "Tools & safety",
  session: "Session & compaction",
  providers: "Providers & search",
  capabilities: "Capabilities",
  general: "General",
  all: "All settings",
};

const ENUM_OPTIONS = {
  defaultThinkingLevel: ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent"],
  "tools.approvalMode": ["always-ask", "always-ask-cached", "write", "yolo"],
  steeringMode: ["one-at-a-time", "all"],
  followUpMode: ["one-at-a-time", "all"],
  interruptMode: ["immediate", "wait"],
  "tui.motion": ["full", "reduced", "none"],
  "edit.mode": ["auto", "apply_patch", "hashline", "patch", "replace", "sloppy", "magic", "none"],
  "goal.continuationModes": ["off", "tui", "rpc"],
  "compaction.method": ["auto", "snapcompact", "remote", "soft"],
  "theme.dark": ["titanium", "midnight", "dark", "default"],
  "theme.light": ["light", "daylight", "default"],
};

function settingGroup(key) {
  if (!key) return "general";
  const rawFirst = key.split(".")[0];
  if (SETTING_GROUP_PREFIXES.models.has(key) || SETTING_GROUP_PREFIXES.session.has(key) || SETTING_GROUP_PREFIXES.tools.has(key) || SETTING_GROUP_PREFIXES.models.has(rawFirst)) return SETTING_GROUP_PREFIXES.models.has(key) || SETTING_GROUP_PREFIXES.models.has(rawFirst) ? "models" : "";
  for (const [group, prefixes] of Object.entries(SETTING_GROUP_PREFIXES)) {
    if (prefixes.has(key) || prefixes.has(rawFirst)) return group;
  }
  return "general";
}

function settingsByCategory(data) {
  const groups = { appearance: [], models: [], tools: [], session: [], providers: [], capabilities: [], general: [] };
  for (const key of Object.keys(data).sort()) {
    const entry = data[key];
    if (!isObj(entry)) continue;
    const group = settingGroup(key);
    (groups[group] || groups.general).push([key, entry]);
  }
  return groups;
}

function settingInputId(key) {
  return `setting-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function renderSettingControl(key, entry, index) {
  const type = entry.type || (typeof entry.value === "boolean" ? "boolean" : typeof entry.value === "number" ? "number" : typeof entry.value === "string" ? "string" : "string");
  const hasValue = Object.prototype.hasOwnProperty.call(entry, "value");
  const value = entry.value;
  const id = settingInputId(key);
  const unsetBadge = hasValue ? "" : `<span class="pill tiny muted">unset</span>`;
  const resetBtn = `<button class="icon-btn tiny" type="button" data-action="reset-setting" data-key="${escAttr(key)}" title="Reset to default" aria-label="Reset ${escAttr(key)}">${icon("refresh", 13)}</button>`;

  if (type === "boolean") {
    const checked = value === true;
    return `<div class="setting-control">
      <button class="switch${checked ? " on" : ""}" type="button" role="switch" aria-checked="${checked}" aria-label="${escAttr(key)}" data-action="toggle-setting" data-key="${escAttr(key)}"><span></span></button>
      <span class="switch-state">${checked ? "on" : "off"}</span>
      ${resetBtn}
    </div>`;
  }
  if (type === "enum" && (ENUM_OPTIONS[key] || []).length) {
    const options = ENUM_OPTIONS[key];
    const current = value == null ? "" : String(value);
    const list = options.includes(current) || !hasValue ? options : [current, ...options];
    return `<div class="setting-control">
      <select class="select-input small" data-action="setting-select" data-key="${escAttr(key)}" aria-label="${escAttr(key)}">
        ${list.map((opt) => `<option value="${escAttr(opt)}"${opt === current ? " selected" : ""}>${esc(opt)}</option>`).join("")}
      </select>
      ${resetBtn}
    </div>`;
  }
  if (type === "array" || type === "record") {
    let text;
    if (hasValue && value !== undefined) {
      try {
        text = JSON.stringify(value, null, 2);
      } catch {
        text = type === "array" ? "[]" : "{}";
      }
    } else {
      text = type === "array" ? "[]" : "{}";
    }
    return `<div class="setting-control vertical">
      <textarea class="setting-json" id="${id}" rows="3" spellcheck="false" data-setting-kind="${type}" aria-label="${escAttr(key)}">${esc(text)}</textarea>
      <div class="setting-buttons">
        <button class="btn small primary" type="button" data-action="save-setting" data-key="${escAttr(key)}" data-type="${type}">${icon("save", 12)} Save</button>
        ${resetBtn}
      </div>
    </div>`;
  }
  if (type === "number") {
    return `<div class="setting-control">
      <input class="text-input small" id="${id}" type="number" step="any" value="${hasValue && value != null ? escAttr(String(value)) : ""}" data-setting-kind="number" aria-label="${escAttr(key)}" />
      <button class="btn small primary" type="button" data-action="save-setting" data-key="${escAttr(key)}" data-type="number">Save</button>
      ${resetBtn}
    </div>`;
  }
  const secret = /(secret|token|apiKey|password)$/i.test(key) || /(^|\.)(token|password|apiKey)$/i.test(key);
  return `<div class="setting-control">
    <input class="text-input small" id="${id}" type="${secret ? "password" : "text"}" value="${hasValue && value != null ? escAttr(String(value)) : ""}" placeholder="${hasValue ? "" : "Not set"}" data-setting-kind="${escAttr(type)}" aria-label="${escAttr(key)}" autocomplete="off" />
    <button class="btn small primary" type="button" data-action="save-setting" data-key="${escAttr(key)}" data-type="${escAttr(type)}">Save</button>
    ${resetBtn}
  </div>`;
}

function renderSettingsView() {
  const el = $("#view-settings");
  if (!el) return;
  if (state.configStore.loading && !state.configStore.loaded) {
    el.innerHTML = `<div class="view-loading">${icon("loader", 20, "spin")}<span>Reading OMP configuration…</span></div>`;
    return;
  }
  if (state.configStore.error) {
    el.innerHTML = `<div class="view-empty"><div class="view-empty-icon">${icon("circleAlert", 24)}</div><h2>Could not load settings</h2><p>${esc(state.configStore.error)}</p><button class="btn primary" type="button" data-action="refresh-settings">${icon("refresh", 14)} Retry</button></div>`;
    return;
  }
  const data = state.configStore.data || {};
  const groups = settingsByCategory(data);
  const categories = ["appearance", "models", "tools", "session", "providers", "capabilities", "general", "all"];
  const search = (state.settings.search || "").trim().toLowerCase();
  const activeCategory = categories.includes(state.settings.category) ? state.settings.category : "appearance";
  let rows;
  if (search) {
    rows = Object.keys(data)
      .sort()
      .map((key) => [key, data[key]])
      .filter(([key, entry]) => isObj(entry) && (`${key} ${entry.description || ""}`.toLowerCase().includes(search)));
  } else if (activeCategory === "all") {
    rows = Object.keys(data)
      .sort()
      .map((key) => [key, data[key]])
      .filter(([, entry]) => isObj(entry));
  } else {
    rows = groups[activeCategory] || [];
  }
  const limit = search ? Math.max(state.settings.limit, 80) : state.settings.limit;
  const visible = rows.slice(0, limit);
  const themeChoice = state.theme;
  const configPath = state.configStore.path || state.configPath || "";

  el.innerHTML = `<div class="view-container settings-view">
    <div class="view-head">
      <div>
        <div class="view-eyebrow">Configuration</div>
        <h1>Settings</h1>
        <div class="view-sub">${Object.keys(data).length} OMP settings loaded. Writes go through <code>omp config set</code> into your global config. Project overrides and environment variables still take precedence.</div>
      </div>
      <div class="view-actions">
        <button class="btn" type="button" data-action="refresh-settings">${icon("refresh", 14)} Refresh</button>
      </div>
    </div>
    <div class="config-path-bar">
      <span class="mono-dim">${icon("file", 13)} ${esc(configPath || "~/.omp/agent/config.yml")}</span>
      <button class="btn small ghost" type="button" data-action="copy-config-path">${icon("copy", 12)} Copy path</button>
    </div>
    <div class="settings-layout">
      <aside class="settings-nav" aria-label="Setting categories">
        ${categories
          .map((category) => {
            const count = category === "all" ? Object.keys(data).length : (groups[category] || []).length;
            return `<button class="settings-nav-item${activeCategory === category && !search ? " active" : ""}" type="button" data-action="settings-category" data-category="${category}">
              <span>${esc(SETTING_CATEGORY_LABELS[category] || category)}</span><span class="seg-count">${count}</span>
            </button>`;
          })
          .join("")}
      </aside>
      <section class="settings-main">
        <div class="settings-top-row">
          <label class="filter-search settings-search">${icon("search", 15)}<input id="settings-search" type="search" placeholder="Search all settings…" value="${escAttr(state.settings.search || "")}" autocomplete="off" /></label>
          ${search ? `<span class="pill tiny">${rows.length} matches across all categories</span>` : ""}
        </div>
        ${
          !search && activeCategory === "appearance"
            ? `<div class="appearance-card">
                <div class="appearance-main"><span class="ext-icon">${icon("sun", 16)}</span><div><strong>Studio theme</strong><span>Local to this app. OMP's own terminal themes stay under <code>theme.*</code> below.</span></div></div>
                <div class="theme-choices" role="radiogroup" aria-label="Studio theme">
                  ${THEME_PRESETS.map(
                    (theme) => `<button class="theme-choice${themeChoice === theme.id ? " active" : ""}" type="button" role="radio" aria-checked="${themeChoice === theme.id}" data-action="set-app-theme" data-theme="${theme.id}">
                      <span class="theme-swatch swatch-${theme.id}">${icon(theme.icon, 14)}</span>
                      <span class="theme-choice-text"><strong>${esc(theme.label)}</strong><small>${esc(theme.desc)}</small></span>
                    </button>`,
                  ).join("")}
                </div>
              </div>
              <div class="appearance-card studio-notice-card">
                <div class="appearance-main"><span class="ext-icon">${icon("warning", 16)}</span><div><strong>Unofficial build</strong><span>${esc(state.appInfo?.notice || "OMP Studio is an independent project by Duckware Foundation. It is not affiliated with, endorsed by, sponsored by, or supported by the oh-my-pi project or its maintainers.")}</span></div></div>
                <div class="notice-meta"><a href="https://duckware.online" target="_blank" rel="noopener noreferrer">Duckware Foundation · duckware.online ${icon("external", 11)}</a><span>Apache-2.0</span></div>
              </div>`
            : ""
        }
        ${
          !search && activeCategory === "tools"
            ? (() => {
                const enabled = data["computer.enabled"]?.value === true;
                return `<div class="appearance-card computer-card">
                  <div class="appearance-main"><span class="ext-icon">${icon("maximize", 16)}</span><div><strong>Computer use</strong><span>Let the agent see the screen and control the mouse and keyboard through OMP's desktop eval prelude. OMP's built-in <code>eval</code> tool is already enabled; this toggles <code>computer.enabled</code>.</span></div></div>
                  <button class="btn small ${enabled ? "" : "primary"}" type="button" data-action="set-computer-use" data-enabled="${enabled ? "false" : "true"}">
                    ${icon(enabled ? "x" : "check", 13)} ${enabled ? "Disable computer use" : "Enable computer use"}
                  </button>
                  <span class="pill tiny ${enabled ? "green" : "muted"}">${enabled ? "Active" : "Off"}</span>
                </div>`;
              })()
            : ""
        }
        <div class="settings-list-head">
          <h2>${search ? "Search results" : SETTING_CATEGORY_LABELS[activeCategory] || activeCategory}</h2>
          <span class="mono-dim">${rows.length} setting${rows.length === 1 ? "" : "s"}</span>
        </div>
        ${
          visible.length
            ? `<div class="settings-list">${visible
                .map(([key, entry], idx) => {
                  const type = entry.type || "string";
                  const desc = entry.description || "";
                  return `<div class="setting-row" data-setting-row="${escAttr(key)}">
                    <div class="setting-info">
                      <div class="setting-key-row"><code class="setting-key">${esc(key)}</code><span class="pill tiny muted">${esc(type)}</span>${Object.prototype.hasOwnProperty.call(entry, "value") ? "" : `<span class="pill tiny muted">unset</span>`}</div>
                      ${desc ? `<p class="setting-desc">${esc(desc)}</p>` : ""}
                    </div>
                    <div class="setting-control-wrap">${renderSettingControl(key, entry, idx)}</div>
                  </div>`;
                })
                .join("")}</div>`
            : `<div class="empty-note">No settings match this filter.</div>`
        }
        ${
          rows.length > limit
            ? `<div class="settings-more"><button class="btn" type="button" data-action="show-more-settings">Show ${Math.min(60, rows.length - limit)} more of ${rows.length}</button></div>`
            : ""
        }
      </section>
    </div>
  </div>`;

  const searchInput = $("#settings-search");
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      state.settings.search = searchInput.value;
      state.settings.limit = 40;
      const pos = searchInput.selectionStart;
      renderSettingsView();
      const next = $("#settings-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
    });
  }
}

/* ------------------------------------------------------------------ */
/* Data refresh actions                                                */
/* ------------------------------------------------------------------ */

async function refreshSessions() {
  try {
    const data = await api("/api/sessions");
    state.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    if (data.cwd && !state.cwd) state.cwd = data.cwd;
    if (state.rpcState?.sessionFile) state.currentSessionPath = state.rpcState.sessionFile;
    renderSessionList();
  } catch {
    // session list is non-critical
  }
}

async function refreshCatalog() {
  const epoch = state.sessionEpoch;
  if (!state.rpcReady) return;
  const [commands, providers, picker] = await Promise.all([
    rpc.send("get_available_commands", {}, 15000).catch(() => null),
    rpc.send("get_login_providers", {}, 15000).catch(() => null),
    rpc.send("get_model_picker", { query: "", limit: 200 }, 20000).catch(() => null),
  ]);
  if (epoch !== state.sessionEpoch) {
    // session epoch may advance after a new session; catalog data is still valid
  }
  if (Array.isArray(commands?.commands)) state.commands = commands.commands;
  if (Array.isArray(providers?.providers)) state.loginProviders = providers.providers;
  if (picker) state.picker = picker;
  if (state.view === "chat") renderComposer();
  if (state.view === "extensions" && state.extensions.loaded) renderExtensionsView();
  if (state.view === "models") renderModelsView();
  void ensureModelsCatalog();
}

async function refreshSession() {
  if (!state.rpcReady) return;
  const epoch = state.sessionEpoch;
  const results = await Promise.allSettled([
    rpc.send("get_state", {}, 15000),
    rpc.send("get_messages", {}, 60000),
    rpc.send("get_session_stats", {}, 15000),
    rpc.send("get_subagents", {}, 10000),
  ]);
  if (epoch !== state.sessionEpoch) return;
  const [stateRes, messagesRes, statsRes, subagentsRes] = results;
  if (stateRes.status === "fulfilled" && isObj(stateRes.value)) {
    const data = stateRes.value;
    state.rpcState = data;
    state.streaming = data.isStreaming === true;
    state.agentActive = data.isStreaming === true;
    state.queue = {
      steering: Array.isArray(data.queuedMessages?.steering) ? data.queuedMessages.steering : [],
      followUp: Array.isArray(data.queuedMessages?.followUp) ? data.queuedMessages.followUp : [],
    };
    if (data.sessionFile) state.currentSessionPath = data.sessionFile;
    if (data.goal) state.goalState = { goal: data.goal, state: state.goalState?.state || null };
  } else if (stateRes.status === "rejected") {
    toast(errorMessage(stateRes.reason), "error", 5000);
  }
  if (messagesRes.status === "fulfilled" && messagesRes.value) {
    const raw = Array.isArray(messagesRes.value.messages) ? messagesRes.value.messages : Array.isArray(messagesRes.value) ? messagesRes.value : [];
    state.toolStates = new Map();
    seedToolsFromHistory(raw);
    state.messages = normalizeHistory(raw);
    state.visibleLimit = 140;
    state.messagesLoaded = true;
  } else if (messagesRes.status === "rejected") {
    toast(`Could not load messages: ${errorMessage(messagesRes.reason)}`, "error", 6000);
  }
  if (statsRes.status === "fulfilled" && isObj(statsRes.value)) {
    state.sessionStats = statsRes.value;
  }
  if (subagentsRes.status === "fulfilled" && subagentsRes.value) {
    normalizeSubagents(subagentsRes.value);
  }
  renderTopbar();
  renderRightPanel();
  if (state.view === "chat") {
    renderMessages({ forceScroll: true });
    renderComposer();
  }
  renderSessionList();
  void loadGit();
}

async function refreshStateAndStats() {
  if (!state.rpcReady) return;
  const epoch = state.sessionEpoch;
  const [stateRes, statsRes, subsRes] = await Promise.allSettled([
    rpc.send("get_state", {}, 15000),
    rpc.send("get_session_stats", {}, 15000),
    rpc.send("get_subagents", {}, 10000),
  ]);
  if (epoch !== state.sessionEpoch) return;
  if (stateRes.status === "fulfilled" && isObj(stateRes.value)) {
    const data = stateRes.value;
    state.rpcState = data;
    state.streaming = data.isStreaming === true;
    state.agentActive = data.isStreaming === true;
    if (data.sessionFile) state.currentSessionPath = data.sessionFile;
    state.queue = {
      steering: Array.isArray(data.queuedMessages?.steering) ? data.queuedMessages.steering : [],
      followUp: Array.isArray(data.queuedMessages?.followUp) ? data.queuedMessages.followUp : [],
    };
    if (data.goal && !state.goalState) state.goalState = { goal: data.goal, state: null };
  }
  if (statsRes.status === "fulfilled" && isObj(statsRes.value)) state.sessionStats = statsRes.value;
  if (subsRes.status === "fulfilled" && subsRes.value) normalizeSubagents(subsRes.value);
  renderTopbar();
  renderRightPanel();
  if (state.view === "chat") renderComposer();
  if (state.view === "usage" && state.usage.loaded) renderUsageView();
  renderSessionList();
}

async function maybeAutoNameSession() {
  if (state.autoTitleTried || !state.rpcReady) return;
  if (state.rpcState?.sessionName) return;
  const firstUser = state.messages.find((m) => m.kind === "user" && !m.optimistic);
  if (!firstUser) return;
  const text = cleanDisplayTitle(firstUser.text || "").split("\n")[0].trim();
  if (!text || text.startsWith("/")) return;
  state.autoTitleTried = true;
  const name = text.length > 68 ? `${text.slice(0, 67)}…` : text;
  try {
    await rpc.send("set_session_name", { name }, 12000);
    if (state.rpcState) state.rpcState.sessionName = name;
    renderTopbar();
    void refreshSessions();
  } catch {
    // Title generation is best effort; OMP RPC does not auto-title.
  }
}

/* ------------------------------------------------------------------ */
/* Confirmation modal helper                                           */
/* ------------------------------------------------------------------ */

function askConfirm({ title, message, confirmLabel = "Continue", cancelLabel = "Cancel", danger = false }) {
  if (state.confirmResolver) {
    state.confirmResolver(false);
    state.confirmResolver = null;
  }
  state.modal = { type: "confirm", title, message, confirmLabel, cancelLabel, danger };
  const deferred = Promise.withResolvers();
  state.confirmResolver = deferred.resolve;
  renderModalRoot();
  return deferred.promise;
}

function resolveConfirm(value) {
  const resolver = state.confirmResolver;
  state.confirmResolver = null;
  state.modal = null;
  renderModalRoot();
  if (resolver) resolver(value);
}

/* ------------------------------------------------------------------ */
/* RPC actions                                                         */
/* ------------------------------------------------------------------ */

function requireReady() {
  if (!state.rpcReady || !rpc) {
    toast("OMP runtime is not ready yet", "error");
    return false;
  }
  return true;
}

function appendFileAttachmentsToMessage(text, attachments) {
  let message = text;
  for (const att of attachments) {
    if (att.kind === "text") {
      message += `\n\nAttached file: ${att.name}\n\`\`\`\n${att.content}\n\`\`\``;
    }
  }
  return message;
}

async function sendPrompt(options = {}) {
  if (!requireReady()) return;
  const text = state.composer.text.trim();
  const attachments = [...state.composer.attachments];
  if (!text && !attachments.length) return;
  const images = attachments
    .filter((att) => att.kind === "image")
    .map((att) => ({ type: "image", data: att.data, mimeType: att.mimeType || "image/png" }));
  const messageText = appendFileAttachmentsToMessage(text || "See attached image.", attachments);
  const textAttachments = attachments.filter((att) => att.kind === "text");
  const imageAttachments = attachments.filter((att) => att.kind === "image");
  const displayBlocks = [];
  if (text) displayBlocks.push({ type: "text", text });
  else if (attachments.length) displayBlocks.push({ type: "text", text: "" });
  const running = state.streaming || state.agentActive || state.activePrompts.size > 0;
  const streamingNow = state.streaming || state.agentActive;

  if (running && streamingNow) {
    const streamingBehavior = options.steer ? "steer" : "followUp";
    try {
      const payload = { message: messageText, streamingBehavior };
      if (images.length) payload.images = images;
      await rpc.send("prompt", payload, 60000);
      state.composer.text = "";
      state.composer.attachments = [];
      state.composer.popup = null;
      toast(streamingBehavior === "steer" ? "Steering message queued" : "Follow-up queued", "success", 2400);
      renderComposer();
      if (state.view === "chat") renderMessages();
    } catch (err) {
      notifyError(err);
    }
    return;
  }

  const id = rpc.nextId("prompt");
  const optimisticId = `optimistic-${id}`;
  const optimistic = {
    kind: "user",
    id: optimisticId,
    optimistic: true,
    blocks: displayBlocks,
    text: messageText,
    displayText: text || (attachments.length ? "Attached image" : ""),
    attachments: [...imageAttachments, ...textAttachments].map((att) => ({
      kind: att.kind,
      name: att.name,
      src: att.kind === "image" ? att.previewUrl : "",
    })),
    timestamp: Date.now(),
  };
  state.optimistic.push(optimistic);
  state.messages.push(optimistic);
  state.activePrompts.set(id, { optimisticId, text: messageText, displayText: text, startedAt: Date.now() });
  state.composer.text = "";
  state.composer.attachments = [];
  state.composer.popup = null;
  renderComposer();
  if (state.view === "chat") {
    renderMessages({ forceScroll: true });
    renderRightPanel();
  }
  const payload = { message: messageText };
  if (images.length) payload.images = images;
  try {
    const data = await rpc.send("prompt", payload, 60000, id);
    if (data && data.agentInvoked === false) {
      state.activePrompts.delete(id);
      state.optimistic = state.optimistic.filter((o) => o.id !== optimisticId);
      state.messages = state.messages.filter((m) => m.id !== optimisticId);
      state.streaming = false;
      state.agentActive = false;
      renderComposer();
      scheduleChatRender();
      void refreshStateAndStats();
    }
  } catch (err) {
    state.activePrompts.delete(id);
    state.optimistic = state.optimistic.filter((o) => o.id !== optimisticId);
    state.messages = state.messages.filter((m) => m.id !== optimisticId);
    if (!state.composer.text && !state.composer.attachments.length) {
      state.composer.text = text;
      state.composer.attachments = attachments;
    }
    state.streaming = false;
    state.agentActive = false;
    notifyError(err);
    renderComposer();
    scheduleChatRender();
  }
}

async function stopRun() {
  if (!requireReady()) return;
  try {
    await rpc.send("abort", {}, 15000);
  } catch (err) {
    notifyError(err);
  }
}

async function removeQueuedMessage(queue, message) {
  if (!requireReady()) return;
  try {
    await rpc.send("remove_queued_message", { queue, message }, 15000);
  } catch (err) {
    notifyError(err);
  }
}

async function promoteQueuedMessage(message) {
  if (!requireReady()) return;
  try {
    await rpc.send("promote_queued_message", { message }, 15000);
  } catch (err) {
    notifyError(err);
  }
}

async function newSession() {
  if (!requireReady()) return;
  if (state.streaming || state.agentActive) {
    const ok = await askConfirm({
      title: "Start a new session?",
      message: "The current run is still active. Starting a new session stops it.",
      confirmLabel: "Stop and start new",
      danger: true,
    });
    if (!ok) return;
    try {
      await rpc.send("abort", {}, 10000);
    } catch {
      // new_session below still cancels active work
    }
  }
  try {
    await rpc.send("new_session", {}, 30000);
    resetRuntimeState();
    state.currentSessionPath = null;
    state.runtimeError = null;
    state.view = "chat";
    renderAll();
    await refreshSession();
    void refreshSessions();
    void loadGit();
    toast("New session started", "success", 2200);
  } catch (err) {
    notifyError(err);
  }
}

async function openSession(sessionPath) {
  if (!sessionPath) return;
  if (state.pendingSessionOpen) return;
  if (state.streaming || state.agentActive) {
    const ok = await askConfirm({
      title: "Switch session?",
      message: "Switching sessions stops the current run. The transcript is kept.",
      confirmLabel: "Switch session",
      danger: true,
    });
    if (!ok) return;
  }
  state.pendingSessionOpen = sessionPath;
  renderTopbar();
  try {
    await sendRaw({ type: "studio_open_session", sessionPath });
  } catch (err) {
    state.pendingSessionOpen = null;
    notifyError(err);
  }
}

async function setWorkspace(cwd, needsConfirm = true) {
  const target = String(cwd || "").trim();
  if (!target) {
    toast("Enter a workspace path", "error");
    return;
  }
  if (needsConfirm && (state.streaming || state.agentActive)) {
    const ok = await askConfirm({
      title: "Switch workspace?",
      message: "Opening another workspace starts a fresh session there and stops the current run.",
      confirmLabel: "Switch workspace",
      danger: true,
    });
    if (!ok) return;
  }
  state.modal = null;
  state.runtimeStarting = true;
  state.runtimeError = null;
  state.popover = null;
  renderModalRoot();
  renderTopbar();
  if (state.view === "chat") renderMessages();
  try {
    await sendRaw({ type: "studio_set_workspace", cwd: target });
  } catch (err) {
    state.runtimeStarting = false;
    state.runtimeError = errorMessage(err);
    notifyError(err);
    renderAll();
  }
}

async function restartRuntime() {
  state.runtimeStarting = true;
  state.runtimeError = null;
  renderAll();
  try {
    await sendRaw({ type: "studio_restart_rpc" });
  } catch (err) {
    state.runtimeStarting = false;
    state.runtimeError = errorMessage(err);
    notifyError(err);
    renderAll();
  }
}

async function renameSession() {
  const input = $("#rename-input");
  const name = String(input?.value || "").trim();
  if (!name) {
    toast("Enter a session name", "error");
    return;
  }
  if (!requireReady()) return;
  try {
    await rpc.send("set_session_name", { name }, 15000);
    if (state.rpcState) state.rpcState.sessionName = name;
    state.modal = null;
    renderModalRoot();
    renderTopbar();
    void refreshSessions();
    toast("Session renamed", "success", 2200);
  } catch (err) {
    notifyError(err);
  }
}

async function compactSession() {
  if (!requireReady()) return;
  if (state.streaming) {
    toast("Stop the run before compacting", "error");
    return;
  }
  state.compacting = true;
  scheduleChatRender();
  renderRightPanel();
  try {
    await rpc.send("compact", {}, 300000);
  } catch (err) {
    state.compacting = false;
    notifyError(err);
    scheduleChatRender();
  }
  void refreshStateAndStats();
}

async function forkSession() {
  if (!requireReady()) return;
  if (state.streaming) {
    toast("Stop the run before forking", "error");
    return;
  }
  try {
    await rpc.send("fork", {}, 60000);
    resetRuntimeState();
    state.currentSessionPath = null;
    renderAll();
    await refreshSession();
    void refreshSessions();
    void loadGit();
    toast("Session forked", "success", 2600);
  } catch (err) {
    notifyError(err);
  }
}

async function exportSession() {
  if (!requireReady()) return;
  try {
    const data = await rpc.send("export_html", {}, 30000);
    const outputPath = typeof data === "string" ? data : data?.path || data?.outputPath || data?.file || JSON.stringify(data);
    state.modal = { type: "export", path: String(outputPath || "") };
    renderModalRoot();
  } catch (err) {
    notifyError(err);
  }
}

async function clearContext() {
  if (!requireReady()) return;
  const ok = await askConfirm({
    title: "Clear context?",
    message: "Clears the conversation context in place. The session, title, model, and transcript file stay.",
    confirmLabel: "Clear context",
    danger: true,
  });
  if (!ok) return;
  try {
    await rpc.send("clear_context", {}, 30000);
    await refreshSession();
    toast("Context cleared", "success", 2400);
  } catch (err) {
    notifyError(err);
  }
}

async function selectModel(provider, id) {
  if (!provider || !id) return;
  if (!requireReady()) return;
  try {
    const payload = { provider, modelId: id };
    await rpc.send("set_model", payload, 30000);
    state.popover = null;
    renderPopover();
    await refreshStateAndStats();
    if (state.rpcState?.model) {
      toast(`Model switched to ${modelDisplayName(state.rpcState.model)}`, "success", 2600);
    }
    if (state.view === "models") renderModelsView();
    if (state.view === "chat") renderComposer();
  } catch (err) {
    notifyError(err);
  }
}

async function setThinkingLevel(level) {
  if (!level) return;
  if (!requireReady()) return;
  try {
    await rpc.send("set_thinking_level", { level }, 15000);
    if (state.rpcState) state.rpcState.configuredThinkingLevel = level;
    state.popover = null;
    renderPopover();
    await refreshStateAndStats();
    renderComposer();
    toast(`Thinking: ${level}`, "success", 2000);
  } catch (err) {
    notifyError(err);
  }
}

async function togglePlanMode() {
  if (!requireReady()) return;
  if (state.streaming || state.agentActive) {
    toast("Plan mode can only change while idle", "error");
    return;
  }
  const next = !state.rpcState?.planModeEnabled;
  try {
    const data = await rpc.send("prompt", { message: `/plan ${next ? "on" : "off"}`, id: rpc.nextId("plan") }, 20000);
    if (data && data.agentInvoked === false) {
      // command_output carries the confirmation line
    }
    await refreshStateAndStats();
    renderComposer();
  } catch (err) {
    notifyError(err);
  }
}

async function toggleFastMode() {
  if (!requireReady()) return;
  const next = !(state.rpcState?.fastModeEnabled || state.rpcState?.fastModeActive);
  try {
    await rpc.send("set_fast_mode", { enabled: next }, 15000);
    await refreshStateAndStats();
    toast(`Fast mode ${next ? "on" : "off"}`, "success", 2200);
  } catch (err) {
    notifyError(err);
  }
}

async function toggleSlowMode() {
  if (!requireReady()) return;
  const next = !state.rpcState?.slowModeEnabled;
  try {
    await rpc.send("set_slow_mode", { enabled: next }, 15000);
    await refreshStateAndStats();
    toast(`Slow mode ${next ? "on" : "off"}`, "success", 2200);
  } catch (err) {
    notifyError(err);
  }
}

async function createGoal() {
  if (!requireReady()) return;
  const objective = String($("#goal-objective")?.value || "").trim();
  if (!objective) {
    toast("Enter a goal objective", "error");
    return;
  }
  const budgetRaw = String($("#goal-budget")?.value || "").trim();
  const payload = { op: "create", objective };
  if (budgetRaw) {
    const budget = Number(budgetRaw);
    if (!Number.isFinite(budget) || budget <= 0) {
      toast("Token budget must be a positive number", "error");
      return;
    }
    payload.token_budget = Math.round(budget);
  }
  try {
    const data = await rpc.send("goal", payload, 20000);
    state.goalState = data || null;
    if (state.rpcState) state.rpcState.goal = data?.goal || null;
    state.modal = null;
    renderModalRoot();
    await refreshStateAndStats();
    renderRightPanel();
    toast("Goal started", "success", 2400);
  } catch (err) {
    notifyError(err);
  }
}

async function goalOp(op) {
  if (!requireReady()) return;
  try {
    const data = await rpc.send("goal", { op }, 20000);
    state.goalState = data || null;
    if (state.rpcState) state.rpcState.goal = data?.goal || null;
    await refreshStateAndStats();
    renderRightPanel();
  } catch (err) {
    notifyError(err);
  }
}

async function startLogin(providerId) {
  if (!requireReady()) return;
  const provider = state.loginProviders.find((p) => p.id === providerId);
  state.loginFlow = {
    providerId,
    providerName: provider?.name || providerId,
    status: "waiting",
    url: "",
    launchUrl: "",
    instructions: "",
    error: "",
  };
  state.modal = { type: "login" };
  renderModalRoot();
  try {
    await rpc.send("login", { providerId }, 180000);
    if (state.loginFlow?.providerId === providerId && state.loginFlow.status === "waiting") {
      state.loginFlow.status = "success";
      state.loginFlow.url = "";
      renderModalRoot();
    }
    const providers = await rpc.send("get_login_providers", {}, 15000).catch(() => null);
    if (Array.isArray(providers?.providers)) state.loginProviders = providers.providers;
    void ensureModelsCatalog();
    if (state.view === "models") renderModelsView();
    toast(`Signed in to ${provider?.name || providerId}`, "success", 3200);
  } catch (err) {
    if (state.loginFlow?.providerId === providerId && state.loginFlow.status === "waiting") {
      state.loginFlow.status = "error";
      state.loginFlow.error = errorMessage(err);
      renderModalRoot();
    }
    if (state.loginFlow?.providerId === providerId && state.loginFlow.status === "cancelled") return;
    // A secret prompt from the provider rejects in RPC; show the real message.
    if (/secret/i.test(errorMessage(err))) {
      toast("This provider needs a terminal login with masked input. Run `omp login` instead.", "error", 6500);
    }
  }
}

async function openLogoutAccounts(providerId) {
  if (!requireReady()) return;
  const provider = state.loginProviders.find((p) => p.id === providerId);
  state.modal = { type: "logout", providerId, providerName: provider?.name || providerId, accounts: [], loading: true, error: "" };
  renderModalRoot();
  try {
    const data = await rpc.send("get_logout_accounts", { providerId }, 20000);
    if (state.modal?.type === "logout" && state.modal.providerId === providerId) {
      state.modal.accounts = Array.isArray(data?.accounts) ? data.accounts : [];
      state.modal.loading = false;
      renderModalRoot();
    }
  } catch (err) {
    if (state.modal?.type === "logout" && state.modal.providerId === providerId) {
      state.modal.loading = false;
      state.modal.error = errorMessage(err);
      renderModalRoot();
    }
  }
}

async function logoutAccount(providerId, credentialId) {
  if (!requireReady()) return;
  try {
    await rpc.send("logout", { providerId, credentialId: Number(credentialId) }, 20000);
    const providers = await rpc.send("get_login_providers", {}, 15000).catch(() => null);
    if (Array.isArray(providers?.providers)) state.loginProviders = providers.providers;
    void ensureModelsCatalog();
    state.modal = null;
    renderModalRoot();
    if (state.view === "models") renderModelsView();
    toast("Signed out", "success", 2400);
  } catch (err) {
    notifyError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Settings actions                                                    */
/* ------------------------------------------------------------------ */

function parseSettingValue(type, raw) {
  if (type === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error("Enter a finite number");
    return value;
  }
  if (type === "array") {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("Enter a JSON array");
    return parsed;
  }
  if (type === "record") {
    const parsed = JSON.parse(raw);
    if (!isObj(parsed)) throw new Error("Enter a JSON object");
    return parsed;
  }
  if (type === "boolean") {
    if (raw === true || raw === "true") return true;
    if (raw === false || raw === "false") return false;
    throw new Error("Enter true or false");
  }
  return String(raw);
}

async function saveSetting(key, type) {
  const input = document.getElementById(settingInputId(key));
  let value;
  try {
    value = parseSettingValue(type, input ? input.value : "");
  } catch (err) {
    toast(errorMessage(err), "error");
    return;
  }
  await writeSetting(key, value);
}

async function writeSetting(key, value) {
  try {
    await api("/api/config/set", { method: "POST", body: { key, value } });
    if (state.configStore.data && state.configStore.data[key]) {
      state.configStore.data[key] = { ...state.configStore.data[key], value };
    } else if (state.configStore.data) {
      state.configStore.data[key] = { type: typeof value === "boolean" ? "boolean" : typeof value === "number" ? "number" : "string", value };
    }
    toast(`Saved ${key}`, "success", 2400);
    if (state.view === "settings") renderSettingsView();
    if (state.view === "models") renderModelsView();
  } catch (err) {
    notifyError(err);
  }
}

async function toggleBooleanSetting(key) {
  const entry = state.configStore.data?.[key];
  if (!entry) return;
  const next = entry.value !== true;
  await writeSetting(key, next);
}

async function resetSetting(key) {
  try {
    await api("/api/config/reset", { method: "POST", body: { key } });
    toast(`Reset ${key}`, "success", 2400);
    await ensureConfigLoaded(true);
    if (state.view === "settings") renderSettingsView();
    if (state.view === "models") renderModelsView();
  } catch (err) {
    notifyError(err);
  }
}

async function setComputerUse(enabled) {
  try {
    await api("/api/config/set", { method: "POST", body: { key: "computer.enabled", value: Boolean(enabled) } });
    toast(enabled ? "Computer use enabled" : "Computer use disabled", "success", 2400);
    await ensureConfigLoaded(true);
    if (state.view === "settings") renderSettingsView();
  } catch (err) {
    notifyError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */

function resolvedTheme() {
  if (state.theme === "system") {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "titanium";
  }
  return state.theme === "light" ? "light" : state.theme === "midnight" ? "midnight" : "titanium";
}

function applyTheme() {
  const resolved = resolvedTheme();
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved === "light" ? "light" : "dark";
  const meta = document.querySelector('meta[name="theme-color"]');
  const color = resolved === "light" ? "#f8f8f8" : resolved === "midnight" ? "#000000" : "#151820";
  if (meta) meta.setAttribute("content", color);
}

function setTheme(theme) {
  state.theme = normalizeTheme(theme);
  localStorage.setItem("omp-studio-theme", state.theme);
  applyTheme();
  renderTopbar();
  if (state.view === "settings") renderSettingsView();
}

/* ------------------------------------------------------------------ */
/* Composer attachments, popups, actions                               */
/* ------------------------------------------------------------------ */

function addAttachmentsFromFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  for (const file of list) {
    if (file.size > 8 * 1024 * 1024) {
      toast(`${file.name} is larger than 8 MB and was skipped`, "error");
      continue;
    }
    if (file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        if (comma < 0) return;
        const data = result.slice(comma + 1);
        state.composer.attachments.push({
          kind: "image",
          name: file.name,
          mimeType: file.type || "image/png",
          data,
          previewUrl: result,
          size: file.size,
        });
        if (state.view === "chat") renderComposer();
      };
      reader.onerror = () => toast(`Could not read ${file.name}`, "error");
      reader.readAsDataURL(file);
    } else if (file.size <= 400 * 1024) {
      const reader = new FileReader();
      reader.onload = () => {
        state.composer.attachments.push({
          kind: "text",
          name: file.name,
          content: String(reader.result || ""),
          size: file.size,
          mimeType: file.type || "text/plain",
        });
        if (state.view === "chat") renderComposer();
      };
      reader.onerror = () => toast(`Could not read ${file.name}`, "error");
      reader.readAsText(file);
    } else {
      toast(`${file.name} is not an image and is too large to attach as text (400 KB limit)`, "error");
    }
  }
}

function replaceComposerToken(kind, value) {
  const ta = $("#prompt-input");
  const text = state.composer.text;
  const pos = ta ? ta.selectionStart ?? text.length : text.length;
  const before = text.slice(0, pos);
  let replaced = before;
  if (kind === "slash") {
    replaced = before.replace(/^\/[^\s]*$/, `/${value} `);
  } else {
    replaced = before.replace(/(^|\s)@[^\s]*$/, `$1@${value} `);
  }
  state.composer.text = replaced + text.slice(pos);
  state.composer.popup = null;
  state.composer.focusAfterRender = true;
  renderComposer();
  const next = $("#prompt-input");
  if (next) {
    next.focus();
    const caret = state.composer.text.length;
    try {
      next.setSelectionRange(caret, caret);
    } catch {
      // ignore
    }
  }
}

function pickComposerPopup(index) {
  const popup = state.composer.popup;
  if (!popup) return;
  if (popup.type === "slash") {
    const rows = filterCommands(popup.query).slice(0, 12);
    const row = rows[index];
    if (row) replaceComposerToken("slash", row.name || "");
  } else if (popup.type === "mention") {
    const row = (popup.items || [])[index];
    if (row) replaceComposerToken("mention", row);
  }
}

async function fetchMentionFiles(query) {
  const token = ++state.composer.popupToken;
  if (state.workspace.loaded && state.cwd) {
    // no-op: query still goes through the API for freshness
  }
  try {
    const data = await api(`/api/workspace/files?query=${encodeURIComponent(query)}&limit=30`);
    if (token !== state.composer.popupToken) return;
    if (state.composer.popup?.type !== "mention") return;
    state.composer.popup.items = Array.isArray(data.files) ? data.files : [];
    state.composer.popup.loading = false;
    renderComposerPopover();
  } catch {
    if (token !== state.composer.popupToken) return;
    if (state.composer.popup?.type === "mention") {
      state.composer.popup.items = [];
      state.composer.popup.loading = false;
      renderComposerPopover();
    }
  }
}

function updateComposerPopup() {
  const ta = $("#prompt-input");
  if (!ta) return;
  const pos = ta.selectionStart ?? state.composer.text.length;
  const before = state.composer.text.slice(0, pos);
  if (/^\/[^\s]*$/.test(before)) {
    const query = before.slice(1);
    state.composer.popup = { type: "slash", query };
    state.composer.popupIndex = 0;
    renderComposerPopover();
    return;
  }
  const mention = before.match(/(?:^|\s)@([^\s]*)$/);
  if (mention) {
    const query = mention[1] || "";
    state.composer.popup = { type: "mention", query, items: [], loading: true };
    state.composer.popupIndex = 0;
    renderComposerPopover();
    void fetchMentionFiles(query);
    return;
  }
  if (state.composer.popup) {
    state.composer.popup = null;
    renderComposerPopover();
  }
}

function insertComposerText(text, options = {}) {
  state.view = "chat";
  state.composer.text = options.replace ? text : `${text}`;
  state.composer.focusAfterRender = true;
  closePopover();
  renderSideNav();
  renderTopbar();
  renderCurrentView();
  renderRightPanel();
}

/* ------------------------------------------------------------------ */
/* Command palette                                                     */
/* ------------------------------------------------------------------ */

function getPaletteItems() {
  const items = [
    { id: "new-session", label: "New session", hint: "Start a fresh conversation", icon: "plus", group: "Session", kbd: `${MOD} ⇧ O` },
    { id: "focus-composer", label: "Focus message box", hint: "Jump to the prompt composer", icon: "message", group: "Session" },
    { id: "rename-session", label: "Rename session", hint: "Give this session a clearer name", icon: "edit", group: "Session" },
    { id: "compact-session", label: "Compact context", hint: "Summarize older context in this session", icon: "layers", group: "Session" },
    { id: "fork-session", label: "Fork session", hint: "Copy this conversation into a new session", icon: "gitBranch", group: "Session" },
    { id: "export-session", label: "Export session as HTML", hint: "Write an HTML transcript with OMP", icon: "download", group: "Session" },
    { id: "clear-context", label: "Clear context", hint: "Reset the model context in place", icon: "trash", group: "Session" },
    { id: "open-workspace", label: "Switch workspace…", hint: "Open another project directory", icon: "folderOpen", group: "Workspace" },
    { id: "view-chat", label: "Go to Chat", icon: "message", group: "View" },
    { id: "view-workspace", label: "Go to Workspace", icon: "folder", group: "View" },
    { id: "view-models", label: "Go to Models", icon: "cpu", group: "View" },
    { id: "view-extensions", label: "Go to Extensions", icon: "blocks", group: "View" },
    { id: "view-usage", label: "Go to Usage", icon: "chart", group: "View" },
    { id: "view-settings", label: "Go to Settings", icon: "settings", group: "View", kbd: `${MOD} ,` },
    { id: "toggle-sidebar", label: "Toggle sidebar", icon: "panelLeft", group: "Interface", kbd: `${MOD} B` },
    { id: "toggle-right", label: "Toggle details panel", icon: "panelRight", group: "Interface", kbd: `${MOD} J` },
    { id: "toggle-theme", label: "Toggle light / dark theme", icon: resolvedTheme() === "dark" ? "sun" : "moon", group: "Interface" },
    { id: "restart-runtime", label: "Restart OMP runtime", hint: "Stop and relaunch the local RPC process", icon: "refresh", group: "Runtime" },
    { id: "open-about", label: "About OMP Studio", hint: "Version and shortcuts", icon: "info", group: "Help" },
  ];
  const q = state.palette.query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => `${item.label} ${item.hint || ""} ${item.group || ""}`.toLowerCase().includes(q));
}

function openPalette() {
  state.popover = null;
  state.palette.query = "";
  state.palette.index = 0;
  state.modal = { type: "palette" };
  renderModalRoot();
  renderPopover();
}

function closeModal() {
  state.modal = null;
  state.confirmResolver = null;
  renderModalRoot();
}

async function runPaletteCommand(id) {
  state.modal = null;
  renderModalRoot();
  switch (id) {
    case "new-session":
      await newSession();
      break;
    case "focus-composer":
      setView("chat");
      state.composer.focusAfterRender = true;
      renderComposer();
      break;
    case "rename-session":
      state.modal = { type: "rename" };
      renderModalRoot();
      break;
    case "compact-session":
      await compactSession();
      break;
    case "fork-session":
      await forkSession();
      break;
    case "export-session":
      await exportSession();
      break;
    case "clear-context":
      await clearContext();
      break;
    case "open-workspace":
      state.modal = { type: "workspace" };
      renderModalRoot();
      break;
    case "view-chat":
    case "view-workspace":
    case "view-models":
    case "view-extensions":
    case "view-usage":
    case "view-settings":
      setView(id.slice(5));
      break;
    case "toggle-sidebar":
      toggleSidebar();
      break;
    case "toggle-right":
      toggleRightPanel();
      break;
    case "toggle-theme":
      setTheme(resolvedTheme() === "light" ? "titanium" : "light");
      break;
    case "restart-runtime":
      await restartRuntime();
      break;
    case "open-about":
      state.modal = { type: "about" };
      renderModalRoot();
      break;
    default:
      break;
  }
}

function toggleSidebar() {
  state.sidebarOpen = !state.sidebarOpen;
  renderShellState();
  renderTopbar();
}

function toggleRightPanel() {
  state.rightPanelOpen = !state.rightPanelOpen;
  renderShellState();
  renderTopbar();
  if (state.rightPanelOpen) renderRightPanel();
}

/* ------------------------------------------------------------------ */
/* Event handlers                                                      */
/* ------------------------------------------------------------------ */

async function handleAction(action, el, event) {
  switch (action) {
    case "dismiss-toast": {
      const id = Number(el.dataset.id);
      state.toasts = state.toasts.filter((t) => t.id !== id);
      renderToasts();
      return;
    }
    case "set-view":
      setView(el.dataset.view || "chat");
      return;
    case "toggle-sidebar":
      toggleSidebar();
      return;
    case "close-sidebar":
      if (window.innerWidth < 900) {
        state.sidebarOpen = false;
        renderShellState();
        renderTopbar();
      }
      return;
    case "toggle-right":
      toggleRightPanel();
      return;
    case "toggle-theme":
      setTheme(resolvedTheme() === "light" ? "titanium" : "light");
      return;
    case "open-about":
      state.modal = { type: "about" };
      renderModalRoot();
      return;
    case "open-palette":
      openPalette();
      return;
    case "modal-close":
      closeModal();
      return;
    case "toggle-session-filter":
      state.sessionFilter = state.sessionFilter === "workspace" ? "all" : "workspace";
      renderSessionsHead();
      renderSessionList();
      return;
    case "open-session": {
      const path = el.dataset.path || "";
      if (path) await openSession(path);
      return;
    }
    case "new-session":
      await newSession();
      return;
    case "open-workspace-modal":
      state.modal = { type: "workspace" };
      renderModalRoot();
      return;
    case "workspace-open":
      await setWorkspace(el.dataset.cwd || "");
      return;
    case "workspace-open-custom":
      await setWorkspace($("#workspace-custom")?.value || "");
      return;
    case "restart-runtime":
      await restartRuntime();
      return;
    case "toggle-model-menu": {
      const opening = state.popover?.type !== "model";
      state.modelMenuSearch = "";
      state.popover = opening ? { type: "model", anchor: el.getBoundingClientRect() } : null;
      renderPopover();
      if (state.view === "chat") renderComposer();
      return;
    }
    case "toggle-thinking-menu": {
      const opening = state.popover?.type !== "thinking";
      state.popover = opening ? { type: "thinking", anchor: el.getBoundingClientRect() } : null;
      renderPopover();
      if (state.view === "chat") renderComposer();
      return;
    }
    case "select-model":
      await selectModel(el.dataset.provider || "", el.dataset.id || "");
      return;
    case "set-thinking":
      await setThinkingLevel(el.dataset.level || "");
      return;
    case "toggle-plan":
      await togglePlanMode();
      return;
    case "toggle-fast":
      await toggleFastMode();
      return;
    case "toggle-slow":
      await toggleSlowMode();
      return;
    case "suggest": {
      const prompt = el.dataset.prompt || "";
      if (!state.composer.text.trim()) state.composer.text = prompt;
      await sendPrompt();
      return;
    }
    case "send-prompt":
      await sendPrompt();
      return;
    case "stop-run":
      await stopRun();
      return;
    case "attach":
      $("#file-input")?.click();
      return;
    case "remove-attachment": {
      const index = Number(el.dataset.index);
      state.composer.attachments.splice(index, 1);
      renderComposer();
      return;
    }
    case "load-earlier":
      state.visibleLimit += 120;
      renderMessages();
      return;
    case "remove-queued":
      await removeQueuedMessage(el.dataset.queue || "followUp", el.dataset.text || "");
      return;
    case "promote-queued":
      await promoteQueuedMessage(el.dataset.text || "");
      return;
    case "pick-popup":
      pickComposerPopup(Number(el.dataset.index));
      return;
    case "copy-code": {
      const code = el.closest(".code-block")?.querySelector("code")?.textContent || "";
      await copyText(code, "Code copied");
      return;
    }
    case "copy-message": {
      const msg = el.closest(".msg");
      const parts = msg ? $$(".md", msg).map((node) => node.textContent || "") : [];
      await copyText(parts.join("\n\n").trim(), "Message copied");
      return;
    }
    case "copy-text":
      await copyText(el.dataset.text || "", "Copied");
      return;
    case "copy-session-id":
      await copyText(state.rpcState?.sessionId || state.sessionStats?.sessionId || "", "Session ID copied");
      return;
    case "copy-config-path":
      await copyText(state.configStore.path || state.configPath || "~/.omp/agent/config.yml", "Config path copied");
      return;
    case "copy-modal-path":
      await copyText(state.modal?.path || "", "Path copied");
      return;
    case "copy-login-url":
      await copyText(el.dataset.url || "", "Sign-in URL copied");
      return;
    case "open-login-url": {
      const url = el.dataset.url || "";
      if (url) await openExternalUrl(url);
      return;
    }
    case "cancel-login":
      if (state.loginFlow?.status === "waiting") {
        const providerId = state.loginFlow.providerId;
        state.loginFlow.status = "cancelled";
        state.loginFlow.error = "Cancelled";
        void rpc?.send("login_cancel", { providerId }, 5000).catch(() => {});
        void rpc?.send("abort", {}, 5000).catch(() => {});
      }
      state.modal = null;
      renderModalRoot();
      return;
    case "view-image":
      state.modal = { type: "image", src: el.dataset.src || "", alt: "Attached image" };
      renderModalRoot();
      return;
    case "goal-open":
      state.modal = { type: "goal" };
      renderModalRoot();
      return;
    case "goal-submit":
      await createGoal();
      return;
    case "goal-pause":
      await goalOp("pause");
      return;
    case "goal-resume":
      await goalOp("resume");
      return;
    case "goal-drop":
      await goalOp("drop");
      return;
    case "subagent-steer": {
      const id = el.dataset.id || "";
      const sub = state.subagents.get(id);
      state.modal = { type: "steer-subagent", id, name: sub?.name || id };
      renderModalRoot();
      return;
    }
    case "steer-submit": {
      const id = state.modal?.id;
      const message = String($("#steer-input")?.value || "").trim();
      if (!id || !message) {
        toast("Enter a message first", "error");
        return;
      }
      try {
        await rpc.send("steer_subagent", { subagentId: id, message }, 20000);
        state.modal = null;
        renderModalRoot();
        toast("Message sent to subagent", "success", 2400);
      } catch (err) {
        notifyError(err);
      }
      return;
    }
    case "subagent-cancel": {
      const id = el.dataset.id || "";
      try {
        await rpc.send("cancel_subagent", { subagentId: id }, 15000);
        state.subagents.delete(id);
        renderRightPanel();
        toast("Subagent cancelled", "info", 2400);
      } catch (err) {
        notifyError(err);
      }
      return;
    }
    case "compact-session":
      await compactSession();
      return;
    case "fork-session":
      await forkSession();
      return;
    case "export-session":
      await exportSession();
      return;
    case "rename-session":
      state.modal = { type: "rename" };
      renderModalRoot();
      return;
    case "rename-submit":
      await renameSession();
      return;
    case "clear-context":
      await clearContext();
      return;
    case "confirm-ok":
      resolveConfirm(true);
      return;
    case "confirm-cancel":
      resolveConfirm(false);
      return;
    case "palette-run":
      await runPaletteCommand(el.dataset.id || "");
      return;
    /* workspace */
    case "refresh-workspace":
      await refreshWorkspaceAndGit();
      return;
    case "ws-tab":
      state.workspace.activeTab = el.dataset.tab || "editor";
      renderWorkspaceView();
      return;
    case "toggle-dir": {
      const path = el.dataset.path || "";
      if (state.workspace.expanded.has(path)) {
        state.workspace.expanded.delete(path);
        renderWorkspaceView();
      } else {
        state.workspace.expanded.add(path);
        renderWorkspaceView();
        if (!state.workspace.tree.has(path)) void loadTreeDir(path);
      }
      return;
    }
    case "open-file":
      await openWorkspaceFile(el.dataset.path || "", "editor");
      return;
    case "open-workspace-file":
      await openWorkspaceFile(el.dataset.path || "", "editor");
      return;
    case "open-changes":
      state.view = "workspace";
      state.workspace.activeTab = "changes";
      renderSideNav();
      renderTopbar();
      renderCurrentView();
      return;
    case "save-file":
      await saveOpenFile();
      return;
    case "terminal-run":
      await runTerminalCommand($("#terminal-input")?.value || "");
      return;
    case "terminal-clear":
      state.workspace.terminal.lines = [];
      renderWorkspaceView();
      $("#terminal-input")?.focus();
      return;
    case "terminal-stop":
      try {
        await rpc.send("abort_bash", {}, 10000);
      } catch (err) {
        notifyError(err);
      }
      return;
    /* models/auth */
    case "refresh-models":
      state.modelsData.loaded = false;
      state.modelsData.loading = false;
      await ensureModelsCatalog();
      if (state.view === "models") renderModelsView();
      return;
    case "login-provider":
      await startLogin(el.dataset.provider || "");
      return;
    case "logout-provider":
      await openLogoutAccounts(el.dataset.provider || "");
      return;
    case "logout-account":
      await logoutAccount(el.dataset.provider || "", el.dataset.credential || "");
      return;
    /* extensions */
    case "refresh-extensions":
      state.extensions.loaded = false;
      state.extensions.loading = false;
      await ensureExtensionsData(true);
      return;
    case "extensions-tab":
      state.extensions.tab = el.dataset.tab || "skills";
      renderExtensionsView();
      return;
    case "use-skill": {
      const name = el.dataset.name || "";
      insertComposerText(`/skill:${name} `);
      return;
    }
    case "use-command": {
      const name = el.dataset.name || "";
      insertComposerText(`/${name} `);
      return;
    }
    case "view-ext-doc": {
      const kind = el.dataset.kind || "";
      const key = el.dataset.key || "";
      const doc = findExtDoc(kind, key);
      if (!doc) {
        toast("Could not find that document", "error");
        return;
      }
      const title = doc.name || key;
      const content = kind === "skills" ? stripFrontmatter(doc.content || "") : doc.content || "";
      state.modal = {
        type: "doc",
        kicker: kind === "skills" ? "Skill" : kind === "rules" ? "Rule" : "Agent",
        title,
        subtitle: doc.description || doc.path || "",
        content,
      };
      renderModalRoot();
      return;
    }
    /* usage */
    case "refresh-usage":
      state.usage.loaded = false;
      state.usage.loading = false;
      await ensureUsageData(true);
      return;
    case "check-usage-limits":
      await loadUsageLimits(true);
      return;
    /* settings */
    case "refresh-settings":
      await ensureConfigLoaded(true);
      renderSettingsView();
      return;
    case "settings-category":
      state.settings.category = el.dataset.category || "appearance";
      state.settings.search = "";
      state.settings.limit = 40;
      renderSettingsView();
      return;
    case "show-more-settings":
      state.settings.limit += 60;
      renderSettingsView();
      return;
    case "set-app-theme":
      setTheme(el.dataset.theme || "titanium");
      return;
    case "set-computer-use":
      await setComputerUse(el.dataset.enabled === "true");
      return;
    case "toggle-setting":
      await toggleBooleanSetting(el.dataset.key || "");
      return;
    case "save-setting":
      await saveSetting(el.dataset.key || "", el.dataset.type || "string");
      return;
    case "reset-setting":
      await resetSetting(el.dataset.key || "");
      return;
    /* extension UI dialogs */
    case "ui-dialog-cancel":
      cancelUiDialog();
      return;
    case "ui-select-option": {
      const dialog = currentUiDialog();
      if (!dialog) return;
      const index = Number(el.dataset.index);
      const value = Array.isArray(dialog.options) ? dialog.options[index] : undefined;
      if (value === undefined) return;
      answerUiDialog({ value: String(value) });
      return;
    }
    case "ui-confirm-yes":
      answerUiDialog({ confirmed: true });
      return;
    case "ui-multi-confirm": {
      const dialog = currentUiDialog();
      if (!dialog) return;
      const checked = $$("[data-ui-multi-index]:checked").map((input) => Number(input.dataset.uiMultiIndex));
      const values = checked.map((idx) => (Array.isArray(dialog.options) ? dialog.options[idx] : "")).filter((v) => v !== undefined);
      answerUiDialog({ value: values.map(String).join(", ") });
      return;
    }
    case "ui-input-submit": {
      const value = $("#ui-input-value")?.value ?? "";
      answerUiDialog({ value: String(value) });
      return;
    }
    case "ui-editor-submit": {
      const value = $("#ui-editor-value")?.value ?? "";
      answerUiDialog({ value: String(value) });
      return;
    }
    case "ui-ask-submit": {
      const answers = collectAskAnswers();
      if (!answers) return;
      answerUiDialog({ answers });
      return;
    }
    case "ui-form-submit": {
      const form = injectFormAndCollect();
      if (!form) {
        toast("The form was empty", "error");
        return;
      }
      const data = collectFormData(form);
      if (!data) return;
      answerUiDialog({ data });
      return;
    }
    default:
      return;
  }
}

/* ------------------------------------------------------------------ */
/* Global listeners                                                    */
/* ------------------------------------------------------------------ */

function bindEvents() {
  document.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    if (target.classList.contains("modal-backdrop")) {
      const kind = target.dataset.modalBackdrop;
      if (kind === "ui") cancelUiDialog();
      else if (kind === "app" && state.modal?.type !== "palette") closeModal();
      return;
    }

    const trigger = target.closest("[data-action]");
    if (!trigger) {
      if (state.popover && !target.closest(".popover")) closePopover();
      if (state.modal?.type === "palette" && target.classList.contains("palette-backdrop")) closeModal();
      return;
    }
    const action = trigger.dataset.action;
    if (trigger.disabled) return;
    if (trigger.tagName === "A" || trigger.closest("a[data-action]")) event.preventDefault();
    if (state.popover && !target.closest(".popover") && !["toggle-model-menu", "toggle-thinking-menu"].includes(action)) {
      closePopover();
    }
    Promise.resolve(handleAction(action, trigger, event)).catch((err) => notifyError(err));
  });

  document.addEventListener("input", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === "prompt-input") {
      state.composer.text = target.value;
      autosizeComposer();
      const send = $(".send-btn[data-action='send-prompt']");
      if (send) send.disabled = !(state.rpcReady && (state.composer.text.trim() || state.composer.attachments.length));
      updateComposerPopup();
      return;
    }
    if (target.id === "session-search") {
      state.sessionSearch = target.value;
      renderSessionList();
      return;
    }
    if (target.id === "models-search") {
      state.modelMenuSearch = target.value;
      const pos = target.selectionStart;
      renderModelsView();
      const next = $("#models-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (target.id === "model-menu-search") {
      state.modelMenuSearch = target.value;
      const pos = target.selectionStart;
      renderPopover();
      const next = $("#model-menu-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (target.id === "extensions-search") {
      state.extensions.search = target.value;
      const pos = target.selectionStart;
      renderExtensionsView();
      const next = $("#extensions-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (target.id === "settings-search") {
      state.settings.search = target.value;
      state.settings.limit = 40;
      const pos = target.selectionStart;
      renderSettingsView();
      const next = $("#settings-search");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (target.id === "editor-textarea") {
      updateEditorFromTextarea();
      return;
    }
  });

  document.addEventListener("change", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.id === "file-input") {
      addAttachmentsFromFiles(target.files);
      target.value = "";
      return;
    }
    if (target.id === "models-provider") {
      const el = $("#view-models");
      if (el) el.dataset.providerFilter = target.value;
      renderModelsView();
      return;
    }
    if (target.dataset.action === "setting-select") {
      const key = target.dataset.key || "";
      await writeSetting(key, target.value);
      return;
    }
  });

  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (form.id === "ui-form-host" || form.closest("#ui-form-host")) {
      const data = collectFormData(form);
      if (!data) return;
      answerUiDialog({ data });
    }
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    const key = event.key;
    const mod = event.metaKey || event.ctrlKey;

    if (key === "Escape") {
      if (state.popover) {
        closePopover();
        return;
      }
      if (currentUiDialog()) {
        cancelUiDialog();
        return;
      }
      if (state.modal) {
        if (state.modal.type === "confirm") resolveConfirm(false);
        else if (state.modal.type === "palette") closeModal();
        else if (state.modal.type !== "login") closeModal();
        return;
      }
      if (state.composer.popup) {
        state.composer.popup = null;
        renderComposerPopover();
        return;
      }
      if (window.innerWidth < 900 && state.sidebarOpen) {
        state.sidebarOpen = false;
        renderShellState();
        renderTopbar();
      }
      return;
    }

    if (mod && key.toLowerCase() === "k") {
      event.preventDefault();
      if (state.modal?.type === "palette") closeModal();
      else openPalette();
      return;
    }
    if (mod && event.shiftKey && key.toLowerCase() === "o") {
      event.preventDefault();
      void newSession();
      return;
    }
    if (mod && key.toLowerCase() === "b") {
      event.preventDefault();
      toggleSidebar();
      return;
    }
    if (mod && key.toLowerCase() === "j") {
      event.preventDefault();
      toggleRightPanel();
      return;
    }
    if (mod && key === ",") {
      event.preventDefault();
      setView("settings");
      return;
    }
    if (mod && key.toLowerCase() === "s" && state.view === "workspace" && state.workspace.openFile?.kind === "text") {
      event.preventDefault();
      void saveOpenFile();
      return;
    }

    if (target instanceof HTMLElement && target.id === "prompt-input") {
      if (state.composer.popup) {
        const popup = state.composer.popup;
        if (key === "ArrowDown") {
          event.preventDefault();
          const count = popup.type === "slash" ? filterCommands(popup.query).slice(0, 12).length : (popup.items || []).length;
          if (count) state.composer.popupIndex = (state.composer.popupIndex + 1) % count;
          renderComposerPopover();
          return;
        }
        if (key === "ArrowUp") {
          event.preventDefault();
          const count = popup.type === "slash" ? filterCommands(popup.query).slice(0, 12).length : (popup.items || []).length;
          if (count) state.composer.popupIndex = (state.composer.popupIndex - 1 + count) % count;
          renderComposerPopover();
          return;
        }
        if (key === "Enter" || key === "Tab") {
          if (!event.shiftKey) {
            event.preventDefault();
            pickComposerPopup(state.composer.popupIndex);
            return;
          }
        }
      }
      if (key === "Enter" && !event.shiftKey) {
        if (event.isComposing) return;
        event.preventDefault();
        void sendPrompt({ steer: mod });
      }
      return;
    }

    if (target instanceof HTMLElement && target.id === "palette-input") {
      const items = getPaletteItems();
      if (key === "ArrowDown") {
        event.preventDefault();
        if (items.length) state.palette.index = (state.palette.index + 1) % items.length;
        renderModalRoot();
        return;
      }
      if (key === "ArrowUp") {
        event.preventDefault();
        if (items.length) state.palette.index = (state.palette.index - 1 + items.length) % items.length;
        renderModalRoot();
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        const item = items[state.palette.index];
        if (item) void runPaletteCommand(item.id);
        return;
      }
      return;
    }

    if (target instanceof HTMLElement && target.id === "terminal-input") {
      const term = state.workspace.terminal;
      if (key === "Enter") {
        event.preventDefault();
        const value = target.value;
        target.value = "";
        void runTerminalCommand(value);
        return;
      }
      if (key === "ArrowUp") {
        event.preventDefault();
        if (!term.history.length) return;
        term.index = Math.max(0, (term.index < 0 ? term.history.length : term.index) - 1);
        target.value = term.history[term.index] || "";
        return;
      }
      if (key === "ArrowDown") {
        event.preventDefault();
        if (!term.history.length) return;
        term.index = Math.min(term.history.length, term.index + 1);
        target.value = term.index >= term.history.length ? "" : term.history[term.index] || "";
        return;
      }
      return;
    }

    if (target instanceof HTMLElement && target.id === "editor-textarea" && key === "Tab") {
      event.preventDefault();
      const start = target.selectionStart;
      const end = target.selectionEnd;
      target.setRangeText("  ", start, end, "end");
      updateEditorFromTextarea();
      return;
    }

    if (target instanceof HTMLElement && (target.id === "rename-input" || target.id === "workspace-custom" || target.id === "goal-objective" || target.id === "steer-input" || target.id === "ui-input-value" || target.id === "ui-editor-value" || target.id === "goal-budget")) {
      if (key === "Enter" && !event.shiftKey) {
        if (target.tagName === "TEXTAREA" && target.id !== "steer-input") return;
        const actionMap = {
          "rename-input": "rename-submit",
          "workspace-custom": "workspace-open-custom",
          "goal-budget": "goal-submit",
          "goal-objective": "goal-submit",
          "steer-input": "steer-submit",
          "ui-input-value": "ui-input-submit",
        };
        const action = actionMap[target.id];
        if (action) {
          event.preventDefault();
          const btn = document.querySelector(`[data-action="${action}"]`);
          if (btn) void handleAction(action, btn, event);
        }
      }
      return;
    }
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.id === "palette-input") {
      state.palette.query = target.value;
      state.palette.index = 0;
      renderModalRoot();
    }
  });

  // input listener for palette query (captured separately to keep rendering simple)
  document.addEventListener("input", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.id === "palette-input") {
      state.palette.query = target.value;
      state.palette.index = 0;
      const pos = target.selectionStart;
      renderModalRoot();
      const next = $("#palette-input");
      if (next) {
        next.focus();
        try {
          next.setSelectionRange(pos, pos);
        } catch {
          // ignore
        }
      }
    }
  });

  window.addEventListener("resize", () => {
    renderShellState();
  });

  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", () => {
    if (state.theme === "system") {
      applyTheme();
      renderTopbar();
      if (state.view === "settings") renderSettingsView();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  rpc = new RpcClient(sendRaw);
  applyTheme();
  mountShell();
  bindEvents();
  renderAll();
  try {
    const info = await api("/api/bootstrap");
    state.appInfo = info.app;
    state.ompInfo = info.omp;
    state.agentDir = info.agentDir || "";
    state.configPath = info.configPath || "";
    if (!state.cwd && info.cwd) state.cwd = info.cwd;
    if (state.ompInfo && state.ompInfo.available === false) {
      state.runtimeError = "The `omp` binary was not found. Install oh-my-pi so `omp` is on PATH, or set OMP_BIN and restart OMP Studio.";
    }
    renderAll();
  } catch (err) {
    toast(`Could not read app info: ${errorMessage(err)}`, "error", 6000);
  }
  void refreshSessions();
  void connect();
}

void boot();
