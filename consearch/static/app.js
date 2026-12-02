(() => {
  const STORAGE_KEY = "consearch.threads.v1";
  const ACTIVE_KEY = "consearch.active.v1";
  const THEME_KEY = "consearch.theme.v1";

  const el = {
    homeLink: document.getElementById("home-link"),
    historyBtn: document.getElementById("history-btn"),
    historyCount: document.getElementById("history-count"),
    sourcesBtn: document.getElementById("sources-btn"),
    registryCount: document.getElementById("registry-count"),
    attachBtn: document.getElementById("attach-btn"),
    fileInput: document.getElementById("file-input"),
    newChatBtn: document.getElementById("new-chat-btn"),
    themeToggleBtn: document.getElementById("theme-toggle-btn"),
    welcomeState: document.getElementById("welcome-state"),
    landingForm: document.getElementById("landing-form"),
    landingInput: document.getElementById("landing-input"),
    landingSubmit: document.getElementById("landing-submit"),
    landingStatus: document.getElementById("landing-status"),
    threadView: document.getElementById("thread-view"),
    messagesContainer: document.getElementById("messages-container"),
    errorBanner: document.getElementById("error-banner"),
    ingestToast: document.getElementById("ingest-toast"),
    askForm: document.getElementById("ask-form"),
    questionInput: document.getElementById("question-input"),
    sendBtn: document.getElementById("send-btn"),
    resetSessionBtn: document.getElementById("reset-session-btn"),
    drawerBackdrop: document.getElementById("drawer-backdrop"),
    drawer: document.getElementById("drawer"),
    drawerTitle: document.getElementById("drawer-title"),
    drawerBody: document.getElementById("drawer-body"),
    closeDrawerBtn: document.getElementById("close-drawer-btn"),
  };

  let threads = loadThreads();
  if (!threads.length) {
    threads = [createThreadObject()];
  }
  const savedActive = localStorage.getItem(ACTIVE_KEY);
  let activeThreadId =
    savedActive && threads.some((t) => t.id === savedActive) ? savedActive : threads[0].id;
  saveThreads();

  let currentRegistry = [];
  let drawerMode = null; // "history" | "sources" | null
  let historyFilter = "";
  let editingThreadId = null;
  let confirmClearAll = false;
  let isBusy = false;

  // --- Helpers ---
  function generateId() {
    if (window.crypto?.randomUUID) return crypto.randomUUID();
    return "s-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function createThreadObject(title = "New search") {
    const now = Date.now();
    return { id: generateId(), title, turns: [], createdAt: now, updatedAt: now };
  }

  function loadThreads() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.map((t) => ({
            ...t,
            turns: Array.isArray(t.turns) ? t.turns : [],
            createdAt: t.createdAt || Date.now(),
            updatedAt: t.updatedAt || t.createdAt || Date.now(),
          }))
        : [];
    } catch {
      return [];
    }
  }

  function saveThreads() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(threads));
      localStorage.setItem(ACTIVE_KEY, activeThreadId);
    } catch {
      // ignore storage quota errors
    }
    updateHistoryCount();
  }

  function activeThread() {
    return threads.find((t) => t.id === activeThreadId) || threads[0];
  }

  function threadHistoryPayload(thread) {
    const history = [];
    const sourceMap = new Map();
    for (const turn of thread.turns) {
      history.push({ role: "user", content: turn.question });
      history.push({ role: "assistant", content: turn.answer });
      for (const s of turn.sources || []) {
        if (!sourceMap.has(s.id)) sourceMap.set(s.id, s);
      }
    }
    return { history, sources: Array.from(sourceMap.values()) };
  }

  function uniqueSourceCount(thread) {
    const ids = new Set();
    for (const turn of thread.turns) {
      for (const s of turn.sources || []) ids.add(s.url || s.id);
    }
    return ids.size;
  }

  function formatRelativeTime(ts) {
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1) return "Yesterday";
    if (diffDay < 7) return `${diffDay}d ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    return /^https?:\/\//i.test(url) ? url : null;
  }

  function formatDomain(url) {
    if (!url) return "";
    if (url.startsWith("local://")) return "local file";
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  }

  function renderMarkdown(rawText, turnIndex) {
    const escaped = escapeHtml(rawText || "");
    const codeBlocks = [];

    const text = escaped.replace(/```(\w*)\n([\s\S]*?)```/g, (_, _lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre><code>${code.trimEnd()}</code></pre>`);
      return `@@CB_${idx}@@`;
    });

    const lines = text.split("\n");
    const out = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
    };

    const inline = (s) => {
      let res = s
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
      res = res.replace(/\[(\d{1,3})\]/g, (_, num) => {
        return `<button type="button" class="cite-link" data-turn="${turnIndex}" data-cite="${num}">[${num}]</button>`;
      });
      return res;
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const cbMatch = line.match(/^@@CB_(\d+)@@$/);
      if (cbMatch) {
        closeLists();
        out.push(codeBlocks[Number(cbMatch[1])]);
        continue;
      }
      if (!line.trim()) {
        closeLists();
        continue;
      }
      const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        closeLists();
        const level = Math.min(5, hMatch[1].length + 2);
        out.push(`<h${level}>${inline(hMatch[2])}</h${level}>`);
        continue;
      }
      const ulMatch = line.match(/^[-*]\s+(.+)$/);
      if (ulMatch) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${inline(ulMatch[1])}</li>`);
        continue;
      }
      const olMatch = line.match(/^\d+\.\s+(.+)$/);
      if (olMatch) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${inline(olMatch[1])}</li>`);
        continue;
      }
      closeLists();
      out.push(`<p>${inline(line)}</p>`);
    }
    closeLists();

    return out.join("\n").replace(/@@CB_(\d+)@@/g, (_, idx) => codeBlocks[Number(idx)]);
  }

  // --- Theme ---
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_KEY, theme);
    el.themeToggleBtn.textContent = theme === "dark" ? "Light" : "Dark";
  }

  // --- API calls ---
  async function fetchConfig() {
    try {
      const res = await fetch("/api/config");
      if (!res.ok) throw new Error();
      const cfg = await res.json();
      if (!cfg.configured) {
        el.landingStatus.textContent = "Note: LLM_API_KEY is not set in .env.";
      }
    } catch {
      el.landingStatus.textContent = "Cannot reach backend. Start with: python -m consearch --web";
    }
  }

  async function refreshRegistry() {
    const thread = activeThread();
    try {
      const res = await fetch(`/sessions/${encodeURIComponent(thread.id)}/sources`);
      if (!res.ok) return;
      let sources = await res.json();

      // Hydrate backend session automatically if server restarted while client retained turns
      if (!sources.length && thread.turns.length) {
        const payload = threadHistoryPayload(thread);
        const restoreRes = await fetch(`/sessions/${encodeURIComponent(thread.id)}/restore`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (restoreRes.ok) {
          sources = await restoreRes.json();
        } else {
          sources = payload.sources;
        }
      }

      currentRegistry = sources;
      el.registryCount.textContent = String(currentRegistry.length);
      if (drawerMode === "sources") renderDrawer();
    } catch {
      // ignore
    }
  }

  async function uploadFiles(files) {
    if (!files.length) return;
    const added = [];
    for (const file of files) {
      try {
        const content = await file.text();
        const res = await fetch(`/sessions/${encodeURIComponent(activeThreadId)}/ingest`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: file.name, content }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Upload failed");
        added.push(`[${data.id}] ${data.title}`);
      } catch (err) {
        showError(`Failed to index ${file.name}: ${err.message}`);
        return;
      }
    }
    clearError();
    showIngestToast(`Indexed into session memory: ${added.join(", ")}`);
    await refreshRegistry();
  }

  function showIngestToast(msg) {
    if (activeThread().turns.length) {
      el.ingestToast.textContent = msg;
      el.ingestToast.classList.remove("hidden");
      setTimeout(() => el.ingestToast.classList.add("hidden"), 4500);
    } else {
      el.landingStatus.style.color = "var(--ok-text)";
      el.landingStatus.textContent = msg;
    }
  }

  // --- UI Rendering ---
  function updateHistoryCount() {
    const nonEmpty = threads.filter((t) => t.turns.length > 0).length;
    el.historyCount.textContent = nonEmpty ? String(nonEmpty) : "";
  }

  function renderView() {
    const thread = activeThread();
    const hasContent = thread.turns.length > 0 || isBusy;

    el.welcomeState.classList.toggle("hidden", hasContent);
    el.threadView.classList.toggle("hidden", !hasContent);

    if (!hasContent) {
      el.messagesContainer.innerHTML = "";
      return;
    }

    el.messagesContainer.innerHTML = thread.turns
      .map((turn, idx) => {
        const rewritten =
          turn.standaloneQuery &&
          turn.standaloneQuery.trim().toLowerCase() !== turn.question.trim().toLowerCase();

        const traceHtml =
          turn.trace && turn.trace.length
            ? `
            <details>
              <summary class="trace-toggle">${turn.steps} search ${turn.steps === 1 ? "step" : "steps"}</summary>
              <div class="trace-box">
                ${turn.trace.map((step, i) => `<div class="trace-line">${i + 1}. ${escapeHtml(step)}</div>`).join("")}
              </div>
            </details>`
            : "";

        const sourcesHtml =
          turn.sources && turn.sources.length
            ? `
            <div class="entry-sources">
              <div class="sources-label">Sources</div>
              <ol class="sources-ol">
                ${turn.sources
                  .map((s) => {
                    const href = safeUrl(s.url);
                    const label = href
                      ? `<a class="source-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a>`
                      : `<span>${escapeHtml(s.title)}</span>`;
                    return `
                      <li class="source-row" id="turn-${idx}-src-${s.id}">
                        <span class="source-idx">[${s.id}]</span>
                        <div>
                          ${label}
                          <span class="source-url">${escapeHtml(formatDomain(s.url))}</span>
                        </div>
                      </li>`;
                  })
                  .join("")}
              </ol>
            </div>`
            : "";

        return `
          <article class="entry">
            <h2 class="entry-query">${escapeHtml(turn.question)}</h2>
            ${rewritten ? `<p class="entry-rewritten">Rewritten query: "${escapeHtml(turn.standaloneQuery)}"</p>` : ""}
            <div class="entry-answer">${renderMarkdown(turn.answer, idx)}</div>
            <div class="entry-meta">
              ${traceHtml}
              <button type="button" class="copy-link" data-copy-turn="${idx}">Copy answer</button>
            </div>
            ${sourcesHtml}
          </article>
        `;
      })
      .join("");

    el.messagesContainer.querySelectorAll(".cite-link").forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = document.getElementById(`turn-${btn.dataset.turn}-src-${btn.dataset.cite}`);
        if (!row) return;
        row.scrollIntoView({ behavior: "smooth", block: "nearest" });
        row.classList.add("flash");
        setTimeout(() => row.classList.remove("flash"), 1400);
      });
    });

    el.messagesContainer.querySelectorAll(".copy-link").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const t = thread.turns[Number(btn.dataset.copyTurn)];
        if (!t) return;
        try {
          await navigator.clipboard.writeText(t.answer);
          btn.textContent = "Copied";
          setTimeout(() => (btn.textContent = "Copy answer"), 1500);
        } catch {
          // ignore
        }
      });
    });

    if (drawerMode === "history") renderDrawer();
  }

  function appendLoader(question) {
    el.welcomeState.classList.add("hidden");
    el.threadView.classList.remove("hidden");

    const article = document.createElement("article");
    article.className = "entry";
    article.innerHTML = `
      <h2 class="entry-query">${escapeHtml(question)}</h2>
      <p class="searching-note">Searching sources and synthesizing answer...</p>
    `;
    el.messagesContainer.appendChild(article);
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  }

  // --- Drawer ---
  function openDrawer(mode) {
    drawerMode = mode;
    confirmClearAll = false;
    editingThreadId = null;
    el.drawer.classList.remove("hidden");
    el.drawerBackdrop.classList.remove("hidden");
    renderDrawer();
    if (mode === "history") {
      const filterEl = document.getElementById("history-filter-input");
      if (filterEl) filterEl.focus();
    }
  }

  function closeDrawer() {
    drawerMode = null;
    editingThreadId = null;
    confirmClearAll = false;
    el.drawer.classList.add("hidden");
    el.drawerBackdrop.classList.add("hidden");
  }

  function renderDrawer() {
    if (drawerMode === "sources") {
      el.drawerTitle.textContent = `Session sources (${currentRegistry.length})`;
      if (!currentRegistry.length) {
        el.drawerBody.innerHTML = `<p class="drawer-empty">No sources indexed yet in this conversation.</p>`;
        return;
      }
      el.drawerBody.innerHTML = currentRegistry
        .map((s) => {
          const href = safeUrl(s.url);
          const link = href
            ? `<a class="source-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a>`
            : `<span>${escapeHtml(s.title)}</span>`;
          return `
            <div class="drawer-item">
              <span class="source-idx">[${s.id}]</span>
              <div style="flex:1; min-width:0;">
                <div>${link}</div>
                <div class="source-url" style="margin-left:0;">${escapeHtml(s.kind)} &middot; ${escapeHtml(formatDomain(s.url))}</div>
              </div>
            </div>`;
        })
        .join("");
      return;
    }

    if (drawerMode === "history") {
      const savedThreads = threads
        .filter((t) => t.turns.length > 0)
        .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));

      el.drawerTitle.textContent = `History (${savedThreads.length})`;

      const q = historyFilter.trim().toLowerCase();
      const filtered = q
        ? savedThreads.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              t.turns.some(
                (turn) =>
                  turn.question.toLowerCase().includes(q) ||
                  turn.answer.toLowerCase().includes(q)
              )
          )
        : savedThreads;

      const controlsHtml = savedThreads.length
        ? `
          <div class="history-controls">
            <input
              id="history-filter-input"
              type="text"
              class="history-filter"
              placeholder="Filter conversations..."
              value="${escapeHtml(historyFilter)}"
              aria-label="Filter conversations"
            />
            <button type="button" id="clear-all-history-btn" class="history-action-btn danger">
              ${confirmClearAll ? "Confirm clear?" : "Clear all"}
            </button>
          </div>`
        : "";

      const listHtml = !savedThreads.length
        ? `<p class="drawer-empty">Completed searches appear here automatically.</p>`
        : !filtered.length
        ? `<p class="drawer-empty">No conversations match "${escapeHtml(historyFilter)}".</p>`
        : filtered
            .map((t) => {
              const turnCount = t.turns.length;
              const srcCount = uniqueSourceCount(t);
              const lastTurn = t.turns[turnCount - 1];
              const preview = lastTurn ? lastTurn.answer.replace(/\s+/g, " ").trim() : "";
              const when = formatRelativeTime(t.updatedAt || t.createdAt);
              const isEditing = editingThreadId === t.id;

              const titleSection = isEditing
                ? `<input type="text" class="history-rename-input" data-rename-input="${escapeHtml(t.id)}" value="${escapeHtml(t.title)}" aria-label="Rename conversation" />`
                : `<button type="button" class="drawer-item-btn" data-thread="${escapeHtml(t.id)}">${escapeHtml(t.title)}</button>`;

              return `
                <div class="history-item ${t.id === activeThreadId ? "active" : ""}">
                  <div class="history-item-top">
                    ${titleSection}
                    <div class="history-item-actions">
                      <button type="button" class="history-action-btn" data-rename="${escapeHtml(t.id)}" title="Rename conversation">${isEditing ? "Save" : "Rename"}</button>
                      <button type="button" class="history-action-btn danger" data-del="${escapeHtml(t.id)}" title="Delete conversation">&times;</button>
                    </div>
                  </div>
                  <div class="history-meta">
                    <span>${escapeHtml(when)}</span>
                    <span>&middot;</span>
                    <span>${turnCount} ${turnCount === 1 ? "turn" : "turns"}</span>
                    ${srcCount ? `<span>&middot;</span><span>${srcCount} ${srcCount === 1 ? "source" : "sources"}</span>` : ""}
                  </div>
                  ${preview ? `<div class="history-snippet">${escapeHtml(preview)}</div>` : ""}
                </div>`;
            })
            .join("");

      el.drawerBody.innerHTML = controlsHtml + listHtml;

      const filterInput = document.getElementById("history-filter-input");
      if (filterInput) {
        filterInput.addEventListener("input", (e) => {
          historyFilter = e.target.value;
          const pos = e.target.selectionStart;
          renderDrawer();
          const refreshed = document.getElementById("history-filter-input");
          if (refreshed) {
            refreshed.focus();
            refreshed.setSelectionRange(pos, pos);
          }
        });
      }

      const clearAllBtn = document.getElementById("clear-all-history-btn");
      if (clearAllBtn) {
        clearAllBtn.addEventListener("click", async () => {
          if (!confirmClearAll) {
            confirmClearAll = true;
            renderDrawer();
            return;
          }
          await clearAllHistory();
        });
      }

      el.drawerBody.querySelectorAll("[data-thread]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (isBusy) return;
          activeThreadId = btn.dataset.thread;
          saveThreads();
          clearError();
          renderView();
          refreshRegistry();
          closeDrawer();
        });
      });

      el.drawerBody.querySelectorAll("[data-rename]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.rename;
          if (editingThreadId === id) {
            commitRename(id);
          } else {
            editingThreadId = id;
            renderDrawer();
            const inp = el.drawerBody.querySelector(`[data-rename-input="${CSS.escape(id)}"]`);
            if (inp) {
              inp.focus();
              inp.select();
            }
          }
        });
      });

      el.drawerBody.querySelectorAll("[data-rename-input]").forEach((inp) => {
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitRename(inp.dataset.renameInput);
          } else if (e.key === "Escape") {
            editingThreadId = null;
            renderDrawer();
          }
        });
      });

      el.drawerBody.querySelectorAll("[data-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (isBusy) return;
          await deleteThreadById(btn.dataset.del);
        });
      });
    }
  }

  function commitRename(id) {
    const inp = el.drawerBody.querySelector(`[data-rename-input="${CSS.escape(id)}"]`);
    const thread = threads.find((t) => t.id === id);
    if (inp && thread) {
      const next = inp.value.trim();
      if (next) thread.title = next;
      saveThreads();
    }
    editingThreadId = null;
    renderDrawer();
  }

  async function deleteThreadById(id) {
    try {
      await fetch(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch {
      // ignore
    }
    threads = threads.filter((t) => t.id !== id);
    if (!threads.length) {
      const fresh = createThreadObject();
      threads = [fresh];
      activeThreadId = fresh.id;
    } else if (activeThreadId === id) {
      const nextSaved = threads.find((t) => t.turns.length > 0) || threads[0];
      activeThreadId = nextSaved.id;
    }
    saveThreads();
    renderView();
    refreshRegistry();
    if (drawerMode === "history") renderDrawer();
  }

  async function clearAllHistory() {
    if (isBusy) return;
    await Promise.all(
      threads.map((t) =>
        fetch(`/sessions/${encodeURIComponent(t.id)}`, { method: "DELETE" }).catch(() => {})
      )
    );
    const fresh = createThreadObject();
    threads = [fresh];
    activeThreadId = fresh.id;
    currentRegistry = [];
    historyFilter = "";
    confirmClearAll = false;
    el.registryCount.textContent = "0";
    saveThreads();
    clearError();
    renderView();
    renderDrawer();
  }

  function showError(msg) {
    el.errorBanner.textContent = msg;
    el.errorBanner.classList.remove("hidden");
    el.landingStatus.style.color = "var(--error-text)";
    el.landingStatus.textContent = msg;
  }

  function clearError() {
    el.errorBanner.textContent = "";
    el.errorBanner.classList.add("hidden");
    el.landingStatus.textContent = "";
  }

  function setBusy(busy) {
    isBusy = busy;
    el.landingSubmit.disabled = busy;
    el.sendBtn.disabled = busy || !el.questionInput.value.trim();
  }

  // --- Submit Question ---
  async function submitQuestion(raw) {
    const question = raw.trim();
    if (!question || isBusy) return;

    clearError();
    const thread = activeThread();
    if (!thread.turns.length && thread.title === "New search") {
      thread.title = question.length > 52 ? question.slice(0, 52) + "..." : question;
    }

    const payload = { session_id: thread.id, question };
    if (thread.turns.length) {
      const hydration = threadHistoryPayload(thread);
      payload.history = hydration.history;
      payload.sources = hydration.sources;
    }

    el.landingInput.value = "";
    el.questionInput.value = "";
    el.questionInput.style.height = "auto";
    setBusy(true);
    appendLoader(question);

    try {
      const res = await fetch("/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `Error ${res.status}`);

      thread.turns.push({
        question,
        standaloneQuery: data.standalone_query || "",
        answer: data.answer,
        sources: data.sources || [],
        steps: data.steps || 0,
        trace: data.trace || [],
      });
      thread.updatedAt = Date.now();
      saveThreads();
      refreshRegistry();
    } catch (err) {
      showError(err.message || "Search failed.");
    } finally {
      setBusy(false);
      renderView();
      window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
      el.questionInput.focus();
    }
  }

  function startNewThread() {
    if (isBusy) return;
    // Reuse an existing blank thread instead of accumulating empty entries
    const blank = threads.find((t) => t.turns.length === 0);
    if (blank) {
      activeThreadId = blank.id;
    } else {
      const t = createThreadObject();
      threads.unshift(t);
      activeThreadId = t.id;
    }
    currentRegistry = [];
    el.registryCount.textContent = "0";
    saveThreads();
    clearError();
    renderView();
    closeDrawer();
    el.landingInput.focus();
  }

  async function resetActiveSession() {
    if (isBusy) return;
    const thread = activeThread();
    try {
      await fetch(`/sessions/${encodeURIComponent(thread.id)}`, { method: "DELETE" });
    } catch {
      // ignore
    }
    thread.turns = [];
    thread.title = "New search";
    thread.updatedAt = Date.now();
    currentRegistry = [];
    el.registryCount.textContent = "0";
    saveThreads();
    clearError();
    renderView();
    el.landingInput.focus();
  }

  // --- Events ---
  el.homeLink.addEventListener("click", (e) => {
    e.preventDefault();
    startNewThread();
  });
  el.newChatBtn.addEventListener("click", startNewThread);
  el.resetSessionBtn.addEventListener("click", resetActiveSession);
  el.historyBtn.addEventListener("click", () => openDrawer("history"));
  el.sourcesBtn.addEventListener("click", () => openDrawer("sources"));
  el.closeDrawerBtn.addEventListener("click", closeDrawer);
  el.drawerBackdrop.addEventListener("click", closeDrawer);

  el.themeToggleBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });

  el.attachBtn.addEventListener("click", () => el.fileInput.click());
  el.fileInput.addEventListener("change", (e) => {
    uploadFiles(Array.from(e.target.files));
    e.target.value = "";
  });

  el.landingForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitQuestion(el.landingInput.value);
  });

  document.querySelectorAll(".example-link").forEach((btn) => {
    btn.addEventListener("click", () => submitQuestion(btn.dataset.query));
  });

  el.questionInput.addEventListener("input", () => {
    el.questionInput.style.height = "auto";
    el.questionInput.style.height = Math.min(el.questionInput.scrollHeight, 140) + "px";
    el.sendBtn.disabled = isBusy || !el.questionInput.value.trim();
  });

  el.questionInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!isBusy && el.questionInput.value.trim()) {
        submitQuestion(el.questionInput.value);
      }
    }
  });

  el.askForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submitQuestion(el.questionInput.value);
  });

  // --- Init ---
  applyTheme(localStorage.getItem(THEME_KEY) || "light");
  updateHistoryCount();
  renderView();
  fetchConfig();
  refreshRegistry();
})();
