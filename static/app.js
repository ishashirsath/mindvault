const TOKEN_KEY = "mv_token";
const THEME_KEY = "mv_theme";

const VIEW_TITLES = {
  chat: "Assistant",
  tasks: "Tasks",
  notes: "Notes",
};

let authMode = "login";
let token = localStorage.getItem(TOKEN_KEY) || "";
let currentNoteId = null;
const notesById = new Map();

let modalConfirmHandler = null;
let modalTriggerEl = null;
let drawerTriggerEl = null;
let noteSearchTimer = null;

// ── Motion & Theme Utilities ─────────────────────────────────────────────────

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getPreferredTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme) {
  const resolved = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", resolved);
  localStorage.setItem(THEME_KEY, resolved);

  const isLight = resolved === "light";
  const nextIcon = isLight ? "#icon-moon" : "#icon-sun";
  const nextLabel = isLight ? "Dark mode" : "Light mode";
  const nextAriaLabel = isLight ? "Switch to dark mode" : "Switch to light mode";

  ["theme-toggle-btn", "mobile-theme-toggle"].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.setAttribute("aria-pressed", isLight ? "true" : "false");
    btn.setAttribute("aria-label", nextAriaLabel);
    const useEl = btn.querySelector("use");
    if (useEl) useEl.setAttribute("href", nextIcon);
    const labelEl = btn.querySelector(".theme-label");
    if (labelEl) labelEl.textContent = nextLabel;
  });
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  applyTheme(current === "light" ? "dark" : "light");
}

function scrollChatToBottom(instant = false) {
  const container = document.getElementById("chat-messages");
  if (!container) return;
  const behavior = instant || prefersReducedMotion() ? "auto" : "smooth";
  if (typeof container.scrollTo === "function") {
    container.scrollTo({ top: container.scrollHeight, behavior });
  } else {
    container.scrollTop = container.scrollHeight;
  }
}

// ── Escaping, Sanitization & Markdown Rendering ──────────────────────────────

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeUrl(rawEscapedUrl) {
  const trimmed = String(rawEscapedUrl ?? "").trim();
  if (!trimmed || /[\s"'`<>\u0000-\u001f]/.test(trimmed)) return false;
  return /^(https?:\/\/|mailto:|\/(?!\/))/i.test(trimmed);
}

function formatInlineEmphasis(text) {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
}

function formatInlineMarkdown(escapedText) {
  const clean = escapedText.replace(/\u0001/g, "");
  const inlineCodes = [];
  const links = [];

  let result = clean.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${code}</code>`);
    return `\u0001IC_${idx}\u0001`;
  });

  result = result.replace(/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/g, (_, label, url) => {
    if (!isSafeUrl(url)) return label;
    const trimmedUrl = url.trim();
    const isExternal = /^https?:\/\//i.test(trimmedUrl);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
    const formattedLabel = formatInlineEmphasis(label);
    const idx = links.length;
    links.push(`<a href="${trimmedUrl}"${attrs}>${formattedLabel}</a>`);
    return `\u0001LN_${idx}\u0001`;
  });

  result = formatInlineEmphasis(result);

  result = result.replace(/\u0001LN_(\d+)\u0001/g, (_, idx) => links[Number(idx)] || "");
  return result.replace(/\u0001IC_(\d+)\u0001/g, (_, idx) => inlineCodes[Number(idx)] || "");
}

function renderMarkdownBlocks(escapedSegment) {
  const lines = escapedSegment.split("\n");
  const html = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      html.push("<hr />");
      i += 1;
      continue;
    }

    // Headings (# to ####)
    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      html.push(`<h${level}>${formatInlineMarkdown(headingMatch[2].trim())}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote (escaped '>' becomes '&gt;')
    if (/^&gt;\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^&gt;\s?/.test(lines[i])) {
        quoteLines.push(formatInlineMarkdown(lines[i].replace(/^&gt;\s?/, "")));
        i += 1;
      }
      html.push(`<blockquote><p>${quoteLines.join("<br />")}</p></blockquote>`);
      continue;
    }

    // Checklist (- [ ] / - [x] / * [ ] / * [x])
    if (/^[-*]\s+\[( |x|X)\]\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^[-*]\s+\[( |x|X)\]\s+(.*)$/);
        if (!m) break;
        const checked = m[1].toLowerCase() === "x";
        const label = checked ? "Completed checklist item" : "Incomplete checklist item";
        items.push(
          `<li class="md-check-item${checked ? " is-checked" : ""}">` +
            `<label class="md-check-label">` +
            `<input type="checkbox" disabled${checked ? " checked" : ""} aria-label="${label}" />` +
            `<span>${formatInlineMarkdown(m[2])}</span>` +
            `</label></li>`
        );
        i += 1;
      }
      html.push(`<ul class="md-checklist">${items.join("")}</ul>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        if (/^[-*]\s+\[( |x|X)\]\s+/.test(lines[i])) break;
        const m = lines[i].match(/^[-*]\s+(.*)$/);
        if (!m) break;
        items.push(`<li>${formatInlineMarkdown(m[1])}</li>`);
        i += 1;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\d+\.\s+(.*)$/);
        if (!m) break;
        items.push(`<li>${formatInlineMarkdown(m[1])}</li>`);
        i += 1;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (coalesce consecutive plain lines)
    const paraLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curTrim) ||
        /^(#{1,4})\s+/.test(cur) ||
        /^&gt;\s?/.test(cur) ||
        /^[-*]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(formatInlineMarkdown(cur));
      i += 1;
    }
    if (paraLines.length > 0) {
      html.push(`<p>${paraLines.join("<br />")}</p>`);
    }
  }

  return html.join("");
}

function renderMarkdown(rawText) {
  const source = String(rawText ?? "").replace(/\r\n?/g, "\n");
  if (!source.trim()) return "";

  const lines = source.split("\n");
  const segments = [];
  let proseLines = [];
  let inFence = false;
  let fenceLang = "";
  let fenceLines = [];

  for (const line of lines) {
    if (!inFence) {
      const openMatch = line.match(/^```([^\n`]*)$/);
      if (openMatch) {
        if (proseLines.length > 0) {
          segments.push({ type: "prose", text: proseLines.join("\n") });
          proseLines = [];
        }
        inFence = true;
        const langMatch = openMatch[1].match(/^[ \t]*([a-zA-Z0-9_-]+)/);
        fenceLang = langMatch ? langMatch[1] : "";
        fenceLines = [];
      } else {
        proseLines.push(line);
      }
    } else if (/^```[ \t]*$/.test(line)) {
      segments.push({ type: "code", lang: fenceLang, text: fenceLines.join("\n") });
      inFence = false;
      fenceLang = "";
      fenceLines = [];
    } else {
      fenceLines.push(line);
    }
  }

  if (inFence) {
    segments.push({ type: "code", lang: fenceLang, text: fenceLines.join("\n") });
  } else if (proseLines.length > 0) {
    segments.push({ type: "prose", text: proseLines.join("\n") });
  }

  return segments
    .map((seg) => {
      if (seg.type === "code") {
        const langClass = seg.lang ? ` class="language-${escapeHtml(seg.lang)}"` : "";
        return `<pre><code${langClass}>${escapeHtml(seg.text)}</code></pre>`;
      }
      return renderMarkdownBlocks(escapeHtml(seg.text));
    })
    .join("");
}

function stripMarkdownPreview(rawText) {
  const plain = String(rawText ?? "")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+\[( |x|X)\]\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 96 ? `${plain.slice(0, 93)}\u2026` : plain;
}

function formatNoteDate(isoStr) {
  if (!isoStr) return "Just now";
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const options = { month: "short", day: "numeric" };
  if (date.getFullYear() !== now.getFullYear()) {
    options.year = "numeric";
  }
  return new Intl.DateTimeFormat(undefined, options).format(date);
}

// ── Toast Notifications ──────────────────────────────────────────────────────

function showToast(message, type = "info") {
  const region = document.getElementById("toast-region");
  if (!region) return;

  const safeType = ["info", "success", "error", "warning"].includes(type) ? type : "info";
  const iconMap = {
    success: "#icon-check",
    error: "#icon-alert",
    warning: "#icon-alert",
    info: "#icon-info",
  };

  const toast = document.createElement("div");
  toast.className = `toast toast-${safeType}`;
  toast.setAttribute("role", safeType === "error" ? "alert" : "status");
  toast.innerHTML = `
    <svg class="icon toast-icon" aria-hidden="true"><use href="${iconMap[safeType]}"></use></svg>
    <span class="toast-message">${escapeHtml(message)}</span>
    <button type="button" class="btn-icon toast-close" aria-label="Dismiss notification">
      <svg class="icon" aria-hidden="true"><use href="#icon-x"></use></svg>
    </button>
  `;

  region.appendChild(toast);

  const dismiss = () => {
    if (!toast.parentNode) return;
    toast.classList.add("is-leaving");
    const delay = prefersReducedMotion() ? 0 : 150;
    window.setTimeout(() => {
      toast.remove();
    }, delay);
  };

  const timer = window.setTimeout(dismiss, safeType === "error" ? 5000 : 3500);
  toast.dataset.timerId = String(timer);
  toast.querySelector(".toast-close")?.addEventListener("click", () => {
    window.clearTimeout(timer);
    dismiss();
  });
}

// ── API Client & Error Formatting ────────────────────────────────────────────

function formatApiError(errBody, fallback = "Request failed") {
  if (!errBody || typeof errBody !== "object") return fallback;
  const { detail } = errBody;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const messages = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (!item || typeof item !== "object") return "";
        const loc = Array.isArray(item.loc)
          ? item.loc.filter((part) => !["body", "query", "path"].includes(String(part)))
          : [];
        const field = loc.length > 0 ? String(loc[loc.length - 1]) : "";
        const msg = item.msg ? String(item.msg) : "Invalid value";
        return field ? `${field}: ${msg}` : msg;
      })
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  }
  if (typeof errBody.message === "string" && errBody.message.trim()) return errBody.message;
  return fallback;
}

function createUnauthorizedError() {
  const err = new Error("Unauthorized");
  err.isUnauthorized = true;
  return err;
}

function isUnauthorizedError(err) {
  return Boolean(err && (err.isUnauthorized || err.message === "Unauthorized"));
}

const api = async (path, options = {}) => {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(path, { ...options, headers });
  const isLoginRequest = typeof path === "string" && path.startsWith("/api/auth/login");
  if (res.status === 401 && !isLoginRequest) {
    logout();
    throw createUnauthorizedError();
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    const fallback =
      isLoginRequest && res.status === 401
        ? "Invalid username or password"
        : `Request failed (${res.status})`;
    throw new Error(formatApiError(errBody, fallback));
  }
  return res.json();
};

// ── Mobile Drawer & Confirmation Modal ───────────────────────────────────────

function isMobileViewport() {
  return window.innerWidth < 768;
}

function syncDrawerAccessibility() {
  const sidebar = document.getElementById("app-sidebar");
  if (!sidebar) return;
  const isHiddenDrawer = isMobileViewport() && !sidebar.classList.contains("is-open");
  sidebar.inert = isHiddenDrawer;
  if (isHiddenDrawer) {
    sidebar.setAttribute("aria-hidden", "true");
  } else {
    sidebar.removeAttribute("aria-hidden");
  }
}

function openDrawer() {
  const sidebar = document.getElementById("app-sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menuBtn = document.getElementById("mobile-menu-btn");
  if (!sidebar || !backdrop || !menuBtn) return;

  drawerTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : menuBtn;
  sidebar.inert = false;
  sidebar.removeAttribute("aria-hidden");
  sidebar.classList.add("is-open");
  backdrop.hidden = false;
  menuBtn.setAttribute("aria-expanded", "true");
  void sidebar.offsetWidth;
  document.getElementById("sidebar-close-btn")?.focus();
}

function closeDrawer({ restoreFocus = false } = {}) {
  const sidebar = document.getElementById("app-sidebar");
  const backdrop = document.getElementById("sidebar-backdrop");
  const menuBtn = document.getElementById("mobile-menu-btn");
  if (!sidebar || !backdrop || !menuBtn) return;

  const wasOpen = sidebar.classList.contains("is-open");
  sidebar.classList.remove("is-open");
  backdrop.hidden = true;
  menuBtn.setAttribute("aria-expanded", "false");

  if (restoreFocus && wasOpen) {
    if (drawerTriggerEl && document.contains(drawerTriggerEl)) {
      drawerTriggerEl.focus();
    } else {
      menuBtn.focus();
    }
  }
  drawerTriggerEl = null;
  syncDrawerAccessibility();
}

function openConfirmModal({ title, description, confirmLabel = "Confirm", onConfirm }) {
  const modal = document.getElementById("confirm-modal");
  const titleEl = document.getElementById("confirm-modal-title");
  const descEl = document.getElementById("confirm-modal-desc");
  const acceptBtn = document.getElementById("confirm-modal-accept");
  const cancelBtn = document.getElementById("confirm-modal-cancel");
  if (!modal || !titleEl || !descEl || !acceptBtn || !cancelBtn) return;

  modalTriggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  modalConfirmHandler = onConfirm;
  titleEl.textContent = title;
  descEl.textContent = description;
  acceptBtn.textContent = confirmLabel;
  modal.hidden = false;
  cancelBtn.focus();
}

function closeConfirmModal({ restoreFocus = true } = {}) {
  const modal = document.getElementById("confirm-modal");
  if (!modal || modal.hidden) return;

  modal.hidden = true;
  modalConfirmHandler = null;
  if (restoreFocus && modalTriggerEl && document.contains(modalTriggerEl)) {
    modalTriggerEl.focus();
  }
  modalTriggerEl = null;
}

// ── Health / Status ──────────────────────────────────────────────────────────

async function loadHealthStatus() {
  const pill = document.getElementById("ai-status-pill");
  if (!pill) return;
  try {
    const res = await fetch("/api/health");
    if (!res.ok) throw new Error("Health check failed");
    const data = await res.json();
    const ready = Boolean(data.ai_configured);
    pill.textContent = ready ? "AI Ready" : "Local Mode";
    pill.classList.toggle("ready", ready);
    pill.classList.toggle("local", !ready);
    pill.title = ready
      ? "Gemini API key configured"
      : "Running in local mode (no GEMINI_API_KEY configured)";
  } catch {
    pill.textContent = "Local Mode";
    pill.classList.remove("ready");
    pill.classList.add("local");
  }
}

// ── Auth & App Lifecycle ─────────────────────────────────────────────────────

function switchAuthTab(mode) {
  authMode = mode === "register" ? "register" : "login";
  const isRegister = authMode === "register";

  const tabLogin = document.getElementById("tab-login");
  const tabRegister = document.getElementById("tab-register");
  const emailField = document.getElementById("auth-email-field");
  const emailInput = document.getElementById("auth-email");
  const passwordInput = document.getElementById("auth-password");
  const submitBtn = document.getElementById("auth-submit-btn");
  const errEl = document.getElementById("auth-error");

  if (tabLogin) {
    tabLogin.classList.toggle("active", !isRegister);
    tabLogin.setAttribute("aria-selected", !isRegister ? "true" : "false");
  }
  if (tabRegister) {
    tabRegister.classList.toggle("active", isRegister);
    tabRegister.setAttribute("aria-selected", isRegister ? "true" : "false");
  }
  if (emailField) emailField.hidden = !isRegister;
  if (emailInput) emailInput.required = isRegister;
  if (passwordInput) passwordInput.autocomplete = isRegister ? "new-password" : "current-password";
  if (submitBtn) submitBtn.textContent = isRegister ? "Create account" : "Sign in";
  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }
}

async function handleAuth(e) {
  e.preventDefault();
  const username = document.getElementById("auth-username").value.trim();
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  const errEl = document.getElementById("auth-error");
  const submitBtn = document.getElementById("auth-submit-btn");

  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }

  if (submitBtn) submitBtn.disabled = true;

  try {
    const endpoint = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const body = authMode === "login" ? { username, password } : { username, email, password };
    const data = await api(endpoint, { method: "POST", body: JSON.stringify(body) });
    token = data.access_token;
    localStorage.setItem(TOKEN_KEY, token);
    await initApp(data.user.username);
  } catch (err) {
    if (errEl) {
      errEl.textContent = err.message || "Authentication failed.";
      errEl.hidden = false;
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function logout() {
  token = "";
  currentNoteId = null;
  notesById.clear();
  window.clearTimeout(noteSearchTimer);
  noteSearchTimer = null;
  localStorage.removeItem(TOKEN_KEY);

  closeConfirmModal({ restoreFocus: false });
  closeDrawer({ restoreFocus: false });

  const appScreen = document.getElementById("app-screen");
  const authScreen = document.getElementById("auth-screen");
  if (appScreen) appScreen.hidden = true;
  if (authScreen) authScreen.hidden = false;

  const noteTitle = document.getElementById("note-title");
  if (noteTitle) noteTitle.value = "";
  const noteContent = document.getElementById("note-content");
  if (noteContent) noteContent.value = "";
  const notesSearch = document.getElementById("notes-search");
  if (notesSearch) notesSearch.value = "";
  const deleteNoteBtn = document.getElementById("delete-note-btn");
  if (deleteNoteBtn) deleteNoteBtn.hidden = true;
  const noteAiOutput = document.getElementById("note-ai-output");
  if (noteAiOutput) {
    noteAiOutput.hidden = true;
    noteAiOutput.innerHTML = "";
    noteAiOutput.removeAttribute("aria-busy");
  }

  const tasksList = document.getElementById("tasks-list");
  if (tasksList) tasksList.innerHTML = "";
  const notesList = document.getElementById("notes-list");
  if (notesList) notesList.innerHTML = "";
  const chatMessages = document.getElementById("chat-messages");
  if (chatMessages) chatMessages.innerHTML = "";
  const tasksCount = document.getElementById("tasks-count");
  if (tasksCount) tasksCount.textContent = "0 active";

  const emailInput = document.getElementById("auth-email");
  if (emailInput) emailInput.value = "";
  const passwordInput = document.getElementById("auth-password");
  if (passwordInput) passwordInput.value = "";

  switchAuthTab("login");
}

async function initApp(username) {
  const authScreen = document.getElementById("auth-screen");
  const appScreen = document.getElementById("app-screen");
  const greetingName = document.getElementById("user-greeting-name");

  if (authScreen) authScreen.hidden = true;
  if (appScreen) appScreen.hidden = false;
  if (greetingName) greetingName.textContent = username;

  await Promise.all([
    loadHealthStatus(),
    loadChatHistory(),
    loadTasks({ showSkeleton: true }),
    loadNotes("", { showSkeleton: true }),
  ]);
}

function switchView(view) {
  if (!VIEW_TITLES[view]) return;
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const isActive = btn.dataset.view === view;
    btn.classList.toggle("active", isActive);
    if (isActive) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  });

  document.querySelectorAll(".view").forEach((section) => {
    section.classList.toggle("active", section.id === `view-${view}`);
  });

  const mobileTitle = document.getElementById("mobile-view-title");
  if (mobileTitle) mobileTitle.textContent = VIEW_TITLES[view];

  if (isMobileViewport()) {
    closeDrawer({ restoreFocus: false });
  }
}

// ── Chat ─────────────────────────────────────────────────────────────────────

function appendMessage(role, text, { pending = false, instantScroll = false } = {}) {
  const container = document.getElementById("chat-messages");
  if (!container) return null;

  const safeRole = role === "user" ? "user" : "assistant";
  const div = document.createElement("div");
  div.className = `msg ${safeRole}`;

  if (pending && safeRole === "assistant") {
    div.innerHTML = `
      <div class="typing-indicator" aria-label="Generating response">
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
        <span class="typing-dot"></span>
      </div>
    `;
  } else if (safeRole === "assistant") {
    div.innerHTML = `<div class="markdown-body">${renderMarkdown(text)}</div>`;
  } else {
    div.textContent = text;
  }

  container.appendChild(div);
  scrollChatToBottom(instantScroll);
  return div;
}

async function loadChatHistory() {
  const container = document.getElementById("chat-messages");
  if (!container) return;

  try {
    const msgs = await api("/api/chat/history");
    container.innerHTML = "";
    if (msgs.length === 0) {
      appendMessage(
        "assistant",
        "Hello! I'm **MindVault**. Ask me about your tasks, search your notes, or tell me to create a task.",
        { instantScroll: true }
      );
    } else {
      msgs.forEach((m) => appendMessage(m.role, m.content, { instantScroll: true }));
    }
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      showToast(err.message || "Failed to load chat history.", "error");
    }
  }
}

function clearChat() {
  openConfirmModal({
    title: "Clear chat history?",
    description: "This permanently removes all conversation messages from your workspace.",
    confirmLabel: "Clear history",
    onConfirm: async () => {
      try {
        await api("/api/chat/history", { method: "DELETE" });
        await loadChatHistory();
        showToast("Chat history cleared.", "success");
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          showToast(err.message || "Failed to clear chat history.", "error");
        }
      }
    },
  });
}

function usePrompt(text) {
  const input = document.getElementById("chat-input");
  if (!input) return;
  input.value = text;
  input.focus();
}

async function sendChat(e) {
  e.preventDefault();
  const input = document.getElementById("chat-input");
  const sendBtn = document.getElementById("chat-send-btn");
  if (!input) return;

  const message = input.value.trim();
  if (!message) return;
  input.value = "";

  appendMessage("user", message);
  const assistantEl = appendMessage("assistant", "", { pending: true });
  if (!assistantEl) return;

  if (sendBtn) sendBtn.disabled = true;

  try {
    const res = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message }),
    });

    if (res.status === 401) {
      logout();
      return;
    }

    if (!res.ok) {
      const errBody = await res.json().catch(() => null);
      const errMsg = formatApiError(errBody, "Chat request failed");
      assistantEl.innerHTML = `<div class="markdown-body"><p class="error-text">${escapeHtml(errMsg)}</p></div>`;
      showToast(errMsg, "error");
      return;
    }

    if (!res.body) {
      assistantEl.innerHTML = `<div class="markdown-body"><p class="error-text">Empty response stream.</p></div>`;
      showToast("Empty response stream.", "error");
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let buffer = "";
    let bodyEl = null;

    const ensureBodyEl = () => {
      if (!bodyEl) {
        assistantEl.innerHTML = '<div class="markdown-body"></div>';
        bodyEl = assistantEl.querySelector(".markdown-body");
      }
      return bodyEl;
    };

    const processLine = (rawLine) => {
      const line = rawLine.replace(/\r$/, "");
      if (!line.startsWith("data: ")) return;
      const jsonStr = line.slice(6).trim();
      if (!jsonStr) return;

      let payload;
      try {
        payload = JSON.parse(jsonStr);
      } catch {
        return;
      }

      if (payload.chunk) {
        fullText += payload.chunk;
        ensureBodyEl().innerHTML = renderMarkdown(fullText);
        const container = document.getElementById("chat-messages");
        if (container) container.scrollTop = container.scrollHeight;
      }
      if (payload.done) {
        loadTasks();
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          buffer.split("\n").forEach(processLine);
        }
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        processLine(line);
      }
    }

    if (!fullText) {
      ensureBodyEl().innerHTML = "<p>No response received.</p>";
    }
    scrollChatToBottom();
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      const msg = err.message || "Unable to reach MindVault.";
      assistantEl.innerHTML = `<div class="markdown-body"><p class="error-text">${escapeHtml(msg)}</p></div>`;
      showToast(msg, "error");
    }
  } finally {
    if (sendBtn) sendBtn.disabled = false;
  }
}

// ── Tasks ────────────────────────────────────────────────────────────────────

function renderTaskSkeletons(list) {
  list.innerHTML = Array.from({ length: 3 })
    .map(
      () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-line w-85"></div>
        <div class="skeleton-line w-55"></div>
      </div>`
    )
    .join("");
}

async function loadTasks({ showSkeleton = false } = {}) {
  const list = document.getElementById("tasks-list");
  const countEl = document.getElementById("tasks-count");
  if (!list) return;

  if (showSkeleton && list.children.length === 0) {
    renderTaskSkeletons(list);
  }

  try {
    const tasks = await api("/api/tasks");
    const activeCount = tasks.filter((t) => t.status !== "DONE").length;
    if (countEl) countEl.textContent = `${activeCount} active`;

    if (tasks.length === 0) {
      list.innerHTML = `<div class="empty-state">No tasks yet. Add your first task above.</div>`;
      return;
    }

    list.innerHTML = tasks
      .map((t) => {
        const safeId = Number(t.id);
        const priority = ["HIGH", "MEDIUM", "LOW"].includes(t.priority) ? t.priority : "MEDIUM";
        const safeStatus = ["TODO", "IN_PROGRESS", "DONE"].includes(t.status) ? t.status : "TODO";
        const dueText = t.due_date ? `Due ${escapeHtml(t.due_date)}` : "No due date";
        const safeTitle = escapeHtml(t.title);
        return `
      <div class="task-item" data-id="${safeId}" data-status="${safeStatus}">
        <div class="task-main">
          <span class="task-title">${safeTitle}</span>
          <span class="task-due tabular-nums">${dueText}</span>
        </div>
        <div class="task-meta">
          <span class="badge ${priority}">${escapeHtml(priority)}</span>
          <select class="control-select task-status-select" data-task-id="${safeId}" aria-label="Status for ${safeTitle}">
            <option value="TODO" ${safeStatus === "TODO" ? "selected" : ""}>Todo</option>
            <option value="IN_PROGRESS" ${safeStatus === "IN_PROGRESS" ? "selected" : ""}>In Progress</option>
            <option value="DONE" ${safeStatus === "DONE" ? "selected" : ""}>Done</option>
          </select>
          <button type="button" class="btn-icon btn-danger-ghost task-delete-btn" data-task-id="${safeId}" aria-label="Delete task ${safeTitle}">
            <svg class="icon" aria-hidden="true"><use href="#icon-trash"></use></svg>
          </button>
        </div>
      </div>`;
      })
      .join("");
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      list.innerHTML = `<div class="empty-state">Unable to load tasks right now.</div>`;
      showToast(err.message || "Failed to load tasks.", "error");
    }
  }
}

async function createTask(e) {
  e.preventDefault();
  const titleInput = document.getElementById("task-title");
  const prioritySelect = document.getElementById("task-priority");
  const dueInput = document.getElementById("task-due");
  const submitBtn = document.getElementById("task-submit-btn");

  const title = titleInput ? titleInput.value.trim() : "";
  if (!title) {
    titleInput?.focus();
    showToast("Please enter a task title.", "error");
    return;
  }

  const priority = prioritySelect ? prioritySelect.value : "MEDIUM";
  const due_date = dueInput && dueInput.value ? dueInput.value : null;

  if (submitBtn) submitBtn.disabled = true;
  try {
    await api("/api/tasks", { method: "POST", body: JSON.stringify({ title, priority, due_date }) });
    if (titleInput) titleInput.value = "";
    if (dueInput) dueInput.value = "";
    await loadTasks();
    showToast("Task added.", "success");
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      showToast(err.message || "Failed to create task.", "error");
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function updateTaskStatus(id, status) {
  try {
    await api(`/api/tasks/${Number(id)}`, { method: "PUT", body: JSON.stringify({ status }) });
    await loadTasks();
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      showToast(err.message || "Failed to update task status.", "error");
      await loadTasks();
    }
  }
}

async function deleteTask(id) {
  try {
    await api(`/api/tasks/${Number(id)}`, { method: "DELETE" });
    await loadTasks();
    showToast("Task deleted.", "info");
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      showToast(err.message || "Failed to delete task.", "error");
    }
  }
}

// ── Notes ────────────────────────────────────────────────────────────────────

function renderNoteSkeletons(list) {
  list.innerHTML = Array.from({ length: 3 })
    .map(
      () => `
      <div class="skeleton-card" aria-hidden="true">
        <div class="skeleton-line w-85"></div>
        <div class="skeleton-line w-55"></div>
      </div>`
    )
    .join("");
}

async function loadNotes(query = "", { showSkeleton = false } = {}) {
  const list = document.getElementById("notes-list");
  if (!list) return;

  if (showSkeleton && list.children.length === 0) {
    renderNoteSkeletons(list);
  }

  const url = query ? `/api/notes?q=${encodeURIComponent(query)}` : "/api/notes";
  try {
    const notes = await api(url);
    notesById.clear();
    notes.forEach((n) => notesById.set(Number(n.id), n));

    if (notes.length === 0) {
      list.innerHTML = `<div class="empty-state">${
        query ? `No notes match "${escapeHtml(query)}".` : "No notes yet. Create one to start your vault."
      }</div>`;
      return;
    }

    list.innerHTML = notes
      .map((n) => {
        const safeId = Number(n.id);
        const isActive = safeId === currentNoteId;
        const preview = stripMarkdownPreview(n.content);
        return `
      <button type="button" class="note-item ${isActive ? "active" : ""}" data-id="${safeId}">
        <span class="note-item-title">${escapeHtml(n.title)}</span>
        <span class="note-item-meta tabular-nums">${escapeHtml(formatNoteDate(n.updated_at))}</span>
        ${preview ? `<span class="note-item-preview">${escapeHtml(preview)}</span>` : ""}
      </button>`;
      })
      .join("");
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      list.innerHTML = `<div class="empty-state">Unable to load notes right now.</div>`;
      showToast(err.message || "Failed to load notes.", "error");
    }
  }
}

function searchNotes() {
  const searchInput = document.getElementById("notes-search");
  const query = searchInput ? searchInput.value.trim() : "";
  loadNotes(query);
}

function newNote() {
  currentNoteId = null;
  const titleInput = document.getElementById("note-title");
  const contentInput = document.getElementById("note-content");
  const deleteBtn = document.getElementById("delete-note-btn");
  const aiOutput = document.getElementById("note-ai-output");

  if (titleInput) titleInput.value = "";
  if (contentInput) contentInput.value = "";
  if (deleteBtn) deleteBtn.hidden = true;
  if (aiOutput) {
    aiOutput.hidden = true;
    aiOutput.innerHTML = "";
    aiOutput.removeAttribute("aria-busy");
  }
  document.querySelectorAll(".note-item").forEach((el) => el.classList.remove("active"));
  titleInput?.focus();
}

function selectNote(id) {
  const note = notesById.get(Number(id));
  if (!note) return;

  currentNoteId = Number(note.id);
  const titleInput = document.getElementById("note-title");
  const contentInput = document.getElementById("note-content");
  const deleteBtn = document.getElementById("delete-note-btn");
  const aiOutput = document.getElementById("note-ai-output");

  if (titleInput) titleInput.value = note.title || "";
  if (contentInput) contentInput.value = note.content || "";
  if (deleteBtn) deleteBtn.hidden = false;
  if (aiOutput) {
    aiOutput.hidden = true;
    aiOutput.innerHTML = "";
    aiOutput.removeAttribute("aria-busy");
  }
  document.querySelectorAll(".note-item").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.id) === currentNoteId);
  });
}

async function saveNote() {
  const titleInput = document.getElementById("note-title");
  const contentInput = document.getElementById("note-content");
  const deleteBtn = document.getElementById("delete-note-btn");
  const saveBtn = document.getElementById("save-note-btn");
  const searchInput = document.getElementById("notes-search");

  const title = titleInput ? titleInput.value.trim() : "";
  const content = contentInput ? contentInput.value : "";

  if (!title) {
    titleInput?.focus();
    showToast("Please enter a note title.", "error");
    return;
  }

  if (saveBtn) saveBtn.disabled = true;
  try {
    if (currentNoteId) {
      await api(`/api/notes/${Number(currentNoteId)}`, {
        method: "PUT",
        body: JSON.stringify({ title, content }),
      });
      showToast("Note saved.", "success");
    } else {
      const created = await api("/api/notes", {
        method: "POST",
        body: JSON.stringify({ title, content }),
      });
      currentNoteId = Number(created.id);
      if (deleteBtn) deleteBtn.hidden = false;
      showToast("Note created.", "success");
    }
    await loadNotes(searchInput ? searchInput.value.trim() : "");
  } catch (err) {
    if (!isUnauthorizedError(err)) {
      showToast(err.message || "Failed to save note.", "error");
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function deleteCurrentNote() {
  if (!currentNoteId) return;
  const targetId = Number(currentNoteId);

  openConfirmModal({
    title: "Delete note?",
    description: "This permanently deletes the selected note and cannot be undone.",
    confirmLabel: "Delete note",
    onConfirm: async () => {
      try {
        await api(`/api/notes/${targetId}`, { method: "DELETE" });
        newNote();
        const searchInput = document.getElementById("notes-search");
        await loadNotes(searchInput ? searchInput.value.trim() : "");
        showToast("Note deleted.", "info");
      } catch (err) {
        if (!isUnauthorizedError(err)) {
          showToast(err.message || "Failed to delete note.", "error");
        }
      }
    },
  });
}

async function runNoteAI(action) {
  if (!currentNoteId) {
    showToast("Save this note before running an AI action.", "info");
    return;
  }

  const out = document.getElementById("note-ai-output");
  const aiButtons = document.querySelectorAll(".note-ai-btn");
  if (!out) return;

  out.hidden = false;
  out.setAttribute("aria-busy", "true");
  out.innerHTML = `
    <div class="skeleton-block">
      <div class="skeleton-label">Analyzing note</div>
      <div class="skeleton-line w-85"></div>
      <div class="skeleton-line w-70"></div>
      <div class="skeleton-line w-55"></div>
    </div>
  `;

  aiButtons.forEach((btn) => {
    btn.disabled = true;
  });

  try {
    const data = await api(`/api/notes/${Number(currentNoteId)}/ai`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
    out.setAttribute("aria-busy", "false");
    out.innerHTML = renderMarkdown(data.result);
  } catch (err) {
    out.setAttribute("aria-busy", "false");
    if (!isUnauthorizedError(err)) {
      const msg = err.message || "Failed to run AI action.";
      out.innerHTML = `<p class="error-text">${escapeHtml(msg)}</p>`;
      showToast(msg, "error");
    }
  } finally {
    aiButtons.forEach((btn) => {
      btn.disabled = false;
    });
  }
}

// ── Event Wiring & Boot ──────────────────────────────────────────────────────

function bindEvents() {
  // Auth controls
  document.getElementById("tab-login")?.addEventListener("click", () => switchAuthTab("login"));
  document.getElementById("tab-register")?.addEventListener("click", () => switchAuthTab("register"));
  document.getElementById("auth-form")?.addEventListener("submit", handleAuth);

  // Theme toggles
  document.getElementById("theme-toggle-btn")?.addEventListener("click", toggleTheme);
  document.getElementById("mobile-theme-toggle")?.addEventListener("click", toggleTheme);

  // Mobile drawer
  document.getElementById("mobile-menu-btn")?.addEventListener("click", openDrawer);
  document.getElementById("sidebar-close-btn")?.addEventListener("click", () => closeDrawer({ restoreFocus: true }));
  document.getElementById("sidebar-backdrop")?.addEventListener("click", () => closeDrawer({ restoreFocus: true }));

  // Sidebar navigation & sign out
  document.querySelector(".nav-links")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".nav-btn");
    if (!btn || !btn.dataset.view) return;
    switchView(btn.dataset.view);
  });
  document.getElementById("logout-btn")?.addEventListener("click", logout);

  // Chat controls
  document.getElementById("clear-chat-btn")?.addEventListener("click", clearChat);
  document.querySelector(".prompt-chips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip || !chip.dataset.prompt) return;
    usePrompt(chip.dataset.prompt);
  });
  document.getElementById("chat-form")?.addEventListener("submit", sendChat);

  // Tasks controls & delegation
  document.getElementById("task-form")?.addEventListener("submit", createTask);
  const tasksList = document.getElementById("tasks-list");
  tasksList?.addEventListener("change", (e) => {
    const select = e.target.closest(".task-status-select");
    if (!select) return;
    updateTaskStatus(select.dataset.taskId, select.value);
  });
  tasksList?.addEventListener("click", (e) => {
    const btn = e.target.closest(".task-delete-btn");
    if (!btn) return;
    deleteTask(btn.dataset.taskId);
  });

  // Notes controls & delegation
  const notesSearch = document.getElementById("notes-search");
  notesSearch?.addEventListener("input", () => {
    window.clearTimeout(noteSearchTimer);
    noteSearchTimer = window.setTimeout(searchNotes, 180);
  });
  notesSearch?.addEventListener("search", () => {
    window.clearTimeout(noteSearchTimer);
    searchNotes();
  });
  document.getElementById("new-note-btn")?.addEventListener("click", newNote);
  document.getElementById("notes-list")?.addEventListener("click", (e) => {
    const item = e.target.closest(".note-item");
    if (!item || !item.dataset.id) return;
    selectNote(item.dataset.id);
  });
  document.getElementById("save-note-btn")?.addEventListener("click", saveNote);
  document.getElementById("delete-note-btn")?.addEventListener("click", deleteCurrentNote);
  document.querySelector(".note-actions")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".note-ai-btn");
    if (!btn || !btn.dataset.aiAction) return;
    runNoteAI(btn.dataset.aiAction);
  });

  // Confirmation modal
  const modal = document.getElementById("confirm-modal");
  document.getElementById("confirm-modal-close")?.addEventListener("click", () => closeConfirmModal());
  document.getElementById("confirm-modal-cancel")?.addEventListener("click", () => closeConfirmModal());
  document.getElementById("confirm-modal-accept")?.addEventListener("click", async () => {
    const handler = modalConfirmHandler;
    closeConfirmModal({ restoreFocus: true });
    if (typeof handler === "function") {
      await handler();
    }
  });
  modal?.addEventListener("click", (e) => {
    if (e.target === modal) closeConfirmModal();
  });

  // Global Escape key handling for modal and mobile drawer
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (modal && !modal.hidden) {
      closeConfirmModal();
      return;
    }
    const sidebar = document.getElementById("app-sidebar");
    if (sidebar && sidebar.classList.contains("is-open")) {
      closeDrawer({ restoreFocus: true });
    }
  });

  // Sync drawer inert/aria-hidden across desktop <-> mobile breakpoint transitions
  const desktopMq = window.matchMedia("(min-width: 768px)");
  const handleViewportChange = () => {
    if (desktopMq.matches) {
      closeDrawer({ restoreFocus: false });
    }
    syncDrawerAccessibility();
  };
  if (typeof desktopMq.addEventListener === "function") {
    desktopMq.addEventListener("change", handleViewportChange);
  } else {
    window.addEventListener("resize", handleViewportChange);
  }
}

applyTheme(getPreferredTheme());
switchAuthTab("login");
bindEvents();
syncDrawerAccessibility();

(async () => {
  if (token) {
    try {
      const user = await api("/api/auth/me");
      await initApp(user.username);
    } catch {
      logout();
    }
  }
})();
