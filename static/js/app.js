"use strict";

const $ = (sel) => document.querySelector(sel);

const els = {
  sbTime: $("#sbTime"),
  urlInput: $("#urlInput"),
  clearBtn: $("#clearBtn"),
  formatSeg: $("#formatSeg"),
  qualityChips: $("#qualityChips"),
  downloadBtn: $("#downloadBtn"),
  btnLabel: $("#btnLabel"),
  jobCard: $("#jobCard"),
  jobThumb: $("#jobThumb"),
  jobThumbFallback: $("#jobThumbFallback"),
  jobKicker: $("#jobKicker"),
  jobTitle: $("#jobTitle"),
  jobSub: $("#jobSub"),
  jobBar: $("#jobBar"),
  jobPct: $("#jobPct"),
  jobSpeed: $("#jobSpeed"),
  jobEta: $("#jobEta"),
  jobFiles: $("#jobFiles"),
  jobError: $("#jobError"),
  jobCancel: $("#jobCancel"),
  jobRetry: $("#jobRetry"),
  jobDismiss: $("#jobDismiss"),
  emptyState: $("#emptyState"),
  libList: $("#libList"),
  libEmpty: $("#libEmpty"),
  libCount: $("#libCount"),
  tabCount: $("#tabCount"),
  backdrop: $("#backdrop"),
  settingsSheet: $("#settingsSheet"),
  settingsBtn: $("#settingsBtn"),
  themeSeg: $("#themeSeg"),
  dlPath: $("#dlPath"),
  ytVer: $("#ytVer"),
  ffVer: $("#ffVer"),
  clearHistory: $("#clearHistory"),
  playerModal: $("#playerModal"),
  playerVideo: $("#playerVideo"),
  playerAudio: $("#playerAudio"),
  playerClose: $("#playerClose"),
  toast: $("#toast"),
};

const state = {
  jobs: [],
  current: null,
  pollTimer: null,
  format: "mp4",
  quality: "best",
  theme: localStorage.getItem("reelfetch-theme") || "system",
  toastTimer: null,
};

const ACTIVE_STATUSES = ["queued", "resolving", "downloading", "processing"];
const STATUS_TEXT = {
  queued: "Preparing",
  resolving: "Preparing",
  downloading: "Downloading",
  processing: "Finishing",
  done: "Ready",
  error: "Failed",
  cancelled: "Cancelled",
};

/* -------------------------------------------------------------------------- */
/* utils                                                                      */
/* -------------------------------------------------------------------------- */
function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function fmtSize(bytes) {
  if (!bytes) return "0 MB";
  let value = Number(bytes);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function fmtDuration(seconds) {
  if (!seconds) return "";
  const total = Math.round(Number(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
}

function toast(message, ms = 2600) {
  els.toast.textContent = message;
  els.toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove("show"), ms);
}

async function api(path, options = {}) {
  const opts = { ...options };
  if (opts.method && opts.method !== "GET") {
    opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  }
  const res = await fetch(path, opts);
  let data = {};
  try {
    data = await res.json();
  } catch (_err) {
    /* non-JSON response */
  }
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function isActive(job) {
  return job && ACTIVE_STATUSES.includes(job.status);
}

function modeLabel(job) {
  if (job.mode === "mp3") return "MP3";
  if (job.mode === "both") return "MP4 + MP3";
  return "MP4";
}

function qualityLabel(job) {
  if (job.mode === "mp3") return job.quality === "128" ? "128kbps" : "320kbps";
  return job.quality === "1080p" ? "1080p" : job.quality === "720p" ? "720p" : "Best";
}

function statusLabel(job) {
  return STATUS_TEXT[job.status] || "Preparing";
}

/* -------------------------------------------------------------------------- */
/* theme                                                                      */
/* -------------------------------------------------------------------------- */
function applyTheme() {
  const dark =
    state.theme === "dark" ||
    (state.theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#000000" : "#eef1f6");
  els.themeSeg.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === state.theme);
  });
}

/* -------------------------------------------------------------------------- */
/* format + quality                                                           */
/* -------------------------------------------------------------------------- */
const QUALITY_OPTIONS = {
  mp4: [
    { id: "best", label: "Best" },
    { id: "1080p", label: "1080p" },
    { id: "720p", label: "720p" },
  ],
  mp3: [
    { id: "320", label: "320kbps" },
    { id: "128", label: "128kbps" },
  ],
  both: [
    { id: "best", label: "Best" },
    { id: "1080p", label: "1080p" },
    { id: "720p", label: "720p" },
  ],
};

function buttonLabelForFormat() {
  if (state.format === "mp3") return "Download MP3";
  if (state.format === "both") return "Download Both";
  return "Download MP4";
}

function renderQualityChips() {
  const list = QUALITY_OPTIONS[state.format] || QUALITY_OPTIONS.mp4;
  if (!list.some((q) => q.id === state.quality)) {
    state.quality = list[0].id;
  }
  els.qualityChips.innerHTML = list
    .map(
      (q) =>
        `<button type="button" class="chip${q.id === state.quality ? " active" : ""}" data-quality="${q.id}">${q.label}</button>`
    )
    .join("");
  els.btnLabel.textContent = buttonLabelForFormat();
}

function setFormat(format) {
  state.format = format;
  if (format === "mp3") {
    if (!["320", "128"].includes(state.quality)) state.quality = "320";
  } else if (!["best", "1080p", "720p"].includes(state.quality)) {
    state.quality = "best";
  }
  els.formatSeg.querySelectorAll("button").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.format === format);
  });
  renderQualityChips();
}

/* -------------------------------------------------------------------------- */
/* download flow                                                              */
/* -------------------------------------------------------------------------- */
function setBusy(busy) {
  const active = state.current && isActive(state.current);
  els.downloadBtn.disabled = busy || Boolean(active);
  if (!busy) els.btnLabel.textContent = buttonLabelForFormat();
}

function setThumb(job) {
  if (job.thumbnail) {
    els.jobThumb.src = job.thumbnail;
    els.jobThumb.style.display = "block";
    els.jobThumbFallback.style.display = "none";
  } else {
    els.jobThumb.removeAttribute("src");
    els.jobThumb.style.display = "none";
    els.jobThumbFallback.style.display = "grid";
    els.jobThumbFallback.textContent =
      job.mode === "mp3" ? "♪" : job.mode === "both" ? "▦" : "▶";
  }
}

function buildSub(job) {
  const parts = [];
  if (job.uploader) parts.push(job.uploader);
  if (job.duration) parts.push(fmtDuration(job.duration));
  if (job.files && job.files.length) {
    const total = job.files.reduce((sum, f) => sum + f.size, 0);
    parts.push(fmtSize(total));
  } else if (isActive(job)) {
    parts.push(`${modeLabel(job)} · ${qualityLabel(job)}`);
  } else if (job.status === "done") {
    parts.push(modeLabel(job));
  }
  return parts.join(" · ") || "—";
}

function renderJobFiles(job) {
  if (!job.files || !job.files.length) {
    els.jobFiles.classList.add("hidden");
    els.jobFiles.innerHTML = "";
    return;
  }
  els.jobFiles.innerHTML = job.files
    .map(
      (f) => `
      <div class="file-row">
        <div class="file-icon${f.kind === "mp3" ? " audio" : ""}">${f.kind.toUpperCase()}</div>
        <div class="file-info">
          <div class="file-name">${esc(f.name)}</div>
          <div class="file-meta">${fmtSize(f.size)} · ${f.kind === "mp3" ? "Audio" : "Video"}</div>
        </div>
        <button class="btn soft tiny" data-action="open" data-url="${esc(f.url)}?inline=1" data-kind="${esc(f.kind)}">Open</button>
        <button class="btn soft tiny" data-action="save" data-url="${esc(f.url)}" data-name="${esc(f.name)}">Save</button>
      </div>`
    )
    .join("");
  els.jobFiles.classList.remove("hidden");
}

function renderJob(job) {
  state.current = job;
  els.jobCard.classList.remove("hidden");
  els.emptyState.classList.add("hidden");

  els.jobKicker.textContent = statusLabel(job);
  els.jobTitle.textContent = job.title || (isActive(job) ? "Finding video…" : "Download");
  els.jobSub.textContent = buildSub(job);
  setThumb(job);

  const progress = Math.max(0, Math.min(100, Number(job.progress) || 0));
  els.jobBar.style.width = `${progress}%`;
  els.jobPct.textContent = `${Math.round(progress)}%`;
  els.jobSpeed.textContent = job.speed || "";
  els.jobEta.textContent = job.eta || "";

  if (job.error) {
    els.jobError.textContent = job.error;
    els.jobError.classList.remove("hidden");
  } else {
    els.jobError.classList.add("hidden");
  }

  if (isActive(job)) {
    els.jobFiles.classList.add("hidden");
    els.jobFiles.innerHTML = "";
    els.jobCancel.classList.remove("hidden");
    els.jobRetry.classList.add("hidden");
    els.jobDismiss.classList.add("hidden");
  } else {
    els.jobCancel.classList.add("hidden");
    renderJobFiles(job);
    if (job.status === "error") {
      els.jobRetry.classList.remove("hidden");
      els.jobDismiss.classList.remove("hidden");
    } else if (job.status === "cancelled") {
      els.jobRetry.classList.add("hidden");
      els.jobDismiss.classList.remove("hidden");
    } else {
      els.jobRetry.classList.add("hidden");
      els.jobDismiss.classList.remove("hidden");
    }
  }
}

function clearJob() {
  state.current = null;
  clearTimeout(state.pollTimer);
  state.pollTimer = null;
  els.jobCard.classList.add("hidden");
  els.jobFiles.classList.add("hidden");
  els.jobFiles.innerHTML = "";
  els.jobError.classList.add("hidden");
  els.jobError.textContent = "";
  els.jobBar.style.width = "0%";
  els.jobPct.textContent = "0%";
  els.jobSpeed.textContent = "";
  els.jobEta.textContent = "";
  setBusy(false);
  syncEmptyState();
}

function startPolling(jobId) {
  clearTimeout(state.pollTimer);
  const tick = async () => {
    try {
      const data = await api(`/api/jobs/${jobId}`);
      const job = data.job;
      state.current = job;
      renderJob(job);
      if (isActive(job)) {
        state.pollTimer = setTimeout(tick, 650);
        return;
      }
      clearTimeout(state.pollTimer);
      onSettled(job);
    } catch (_err) {
      clearTimeout(state.pollTimer);
      if (state.current && state.current.id === jobId) {
        renderJob({ ...state.current, error: "Lost connection while checking the download." });
      }
    }
  };
  tick();
}

function onSettled(job) {
  setBusy(false);
  if (job.status === "done") {
    loadLibrary();
    toast("Download ready");
  } else if (job.status === "error") {
    loadLibrary();
  }
}

async function startDownload() {
  if (state.current && isActive(state.current)) {
    toast("Wait for the current download to finish");
    return;
  }
  let url = els.urlInput.value.trim();
  if (!url) {
    toast("Paste a link first");
    els.urlInput.focus();
    return;
  }
  if (!/^https?:\/\//i.test(url) && /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/|\\|$)/i.test(url)) {
    url = `https://${url}`;
  }
  if (!/^https?:\/\/\S+$/i.test(url)) {
    toast("Enter a valid http(s) link");
    return;
  }

  setBusy(true);
  try {
    const data = await api("/api/download", {
      method: "POST",
      body: JSON.stringify({ url, mode: state.format, quality: state.quality }),
    });
    els.urlInput.value = url;
    els.clearBtn.classList.remove("hidden");
    renderJob(data.job);
    startPolling(data.job.id);
  } catch (err) {
    setBusy(false);
    toast(err.message || "Could not start the download.");
  }
}

/* -------------------------------------------------------------------------- */
/* library                                                                    */
/* -------------------------------------------------------------------------- */
const ICONS = {
  play: `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>`,
  save: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><path d="m8 11 4 4 4-4"/><path d="M5 19h14"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="m6 7 1 14h10l1-14"/></svg>`,
};

function libraryItem(job) {
  const thumb = job.thumbnail || "";
  const icon = job.mode === "mp3" ? "♪" : job.mode === "both" ? "▦" : "▶";
  const primary = job.files.find((f) => f.kind === "mp4") || job.files[0];
  const total = job.files.reduce((sum, f) => sum + f.size, 0);
  const label = job.mode === "both" ? "MP4 + MP3" : job.mode.toUpperCase();
  const meta = [
    label,
    job.files.length ? fmtSize(total) : "",
    job.duration ? fmtDuration(job.duration) : "",
    job.status === "done" ? "Ready" : job.status === "error" ? "Unavailable" : "Cancelled",
  ]
    .filter(Boolean)
    .join(" · ");

  const thumbHTML = thumb
    ? `<img src="${esc(thumb)}" alt="" loading="lazy" onerror="this.style.display='none'">`
    : `<span>${icon}</span>`;

  return `
    <div class="lib-item">
      <div class="lib-thumb">${thumbHTML}</div>
      <div class="lib-info">
        <div class="lib-title">${esc(job.title || "Untitled")}</div>
        <div class="lib-meta">${esc(meta)}</div>
      </div>
      <div class="lib-actions">
        ${
          primary && job.status === "done"
            ? `<button class="icon-btn small" data-action="play" data-url="${esc(primary.url)}?inline=1" data-kind="${esc(primary.kind)}" aria-label="Play">${ICONS.play}</button>`
            : ""
        }
        ${
          primary && job.status === "done"
            ? `<button class="icon-btn small" data-action="save" data-url="${esc(primary.url)}" data-name="${esc(primary.name)}" aria-label="Save">${ICONS.save}</button>`
            : ""
        }
        <button class="icon-btn small" data-action="delete" data-id="${esc(job.id)}" aria-label="Delete">${ICONS.trash}</button>
      </div>
    </div>`;
}

function renderLibrary(jobs) {
  els.libCount.textContent = String(jobs.length);
  els.tabCount.textContent = String(jobs.length);
  if (!jobs.length) {
    els.libList.innerHTML = "";
    els.libEmpty.classList.remove("hidden");
    return;
  }
  els.libEmpty.classList.add("hidden");
  els.libList.innerHTML = jobs.map(libraryItem).join("");
}

function syncEmptyState() {
  if (state.current && isActive(state.current)) return;
  els.emptyState.classList.toggle("hidden", state.jobs.length > 0);
}

async function loadLibrary() {
  try {
    const data = await api("/api/jobs");
    state.jobs = data.jobs || [];
    renderLibrary(state.jobs);
    syncEmptyState();
    if (state.jobs.length) {
      if (!state.current || !isActive(state.current)) {
        renderJob(state.jobs[0]);
        setBusy(false);
      }
    } else if (!state.current) {
      clearJob();
    }
  } catch (_err) {
    /* ignore transient errors */
  }
}

function saveFile(url, name) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name || "download";
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast("Saved to your downloads");
}

function openPlayer(url, kind) {
  if (kind === "mp3") {
    els.playerVideo.pause();
    els.playerVideo.classList.add("hidden");
    els.playerAudio.classList.remove("hidden");
    els.playerAudio.src = url;
  } else {
    els.playerAudio.pause();
    els.playerAudio.classList.add("hidden");
    els.playerVideo.classList.remove("hidden");
    els.playerVideo.src = url;
  }
  els.playerModal.classList.remove("hidden");
}

function closePlayer() {
  els.playerVideo.pause();
  els.playerAudio.pause();
  els.playerVideo.removeAttribute("src");
  els.playerAudio.removeAttribute("src");
  els.playerVideo.load();
  els.playerAudio.load();
  els.playerModal.classList.add("hidden");
}

/* -------------------------------------------------------------------------- */
/* events                                                                     */
/* -------------------------------------------------------------------------- */
els.downloadBtn.addEventListener("click", startDownload);

els.urlInput.addEventListener("input", () => {
  els.clearBtn.classList.toggle("hidden", els.urlInput.value.length === 0);
});

els.urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    startDownload();
  }
});

els.clearBtn.addEventListener("click", () => {
  els.urlInput.value = "";
  els.clearBtn.classList.add("hidden");
  els.urlInput.focus();
});

els.formatSeg.addEventListener("click", (event) => {
  const btn = event.target.closest("button[data-format]");
  if (!btn) return;
  setFormat(btn.dataset.format);
});

els.qualityChips.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-quality]");
  if (!btn) return;
  state.quality = btn.dataset.quality;
  renderQualityChips();
});

els.jobFiles.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-action]");
  if (!btn) return;
  if (btn.dataset.action === "open") openPlayer(btn.dataset.url, btn.dataset.kind);
  if (btn.dataset.action === "save") saveFile(btn.dataset.url, btn.dataset.name);
});

els.jobCancel.addEventListener("click", async () => {
  if (!state.current) return;
  els.jobCancel.disabled = true;
  try {
    await api(`/api/jobs/${state.current.id}`, { method: "DELETE" });
  } catch (_err) {
    /* ignore */
  }
  clearJob();
  toast("Download cancelled");
});

els.jobRetry.addEventListener("click", async () => {
  if (!state.current) return;
  const oldId = state.current.id;
  els.jobRetry.disabled = true;
  try {
    const data = await api(`/api/jobs/${oldId}/retry`, { method: "POST" });
    renderJob(data.job);
    startPolling(data.job.id);
  } catch (err) {
    els.jobRetry.disabled = false;
    toast(err.message || "Could not retry.");
  }
});

els.jobDismiss.addEventListener("click", clearJob);

els.libList.addEventListener("click", async (event) => {
  const btn = event.target.closest("[data-action]");
  if (!btn) return;
  const { action, id, url, name, kind } = btn.dataset;
  if (action === "play") openPlayer(url, kind);
  if (action === "save") saveFile(url, name);
  if (action === "delete") {
    if (!confirm("Remove this download from your library?")) return;
    try {
      await api(`/api/jobs/${id}`, { method: "DELETE" });
    } catch (_err) {
      toast("Could not remove that item.");
      return;
    }
    if (state.current && state.current.id === id) clearJob();
    await loadLibrary();
    toast("Removed from library");
  }
});

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const target = tab.dataset.tab;
    const isDownload = target === "download";
    $("#view-download").classList.toggle("hidden", !isDownload);
    $("#view-library").classList.toggle("hidden", isDownload);
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    if (!isDownload) loadLibrary();
  });
});

/* settings */
function openSettings() {
  els.settingsSheet.classList.add("open");
  els.backdrop.classList.add("show");
  api("/api/system")
    .then((data) => {
      els.dlPath.textContent = data.downloads_path;
      els.ytVer.textContent = data.yt_dlp_version;
      els.ffVer.textContent = data.ffmpeg_version
        ? data.ffmpeg_version.slice(0, 110)
        : "Not found";
    })
    .catch(() => {});
}

function closeSettings() {
  els.settingsSheet.classList.remove("open");
  els.backdrop.classList.remove("show");
}

els.settingsBtn.addEventListener("click", openSettings);
els.backdrop.addEventListener("click", closeSettings);

els.themeSeg.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-theme]");
  if (!btn) return;
  state.theme = btn.dataset.theme;
  localStorage.setItem("reelfetch-theme", state.theme);
  applyTheme();
});

window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", () => {
    if (state.theme === "system") applyTheme();
  });

els.clearHistory.addEventListener("click", async () => {
  if (!confirm("Clear all downloads and history? Files on this device will be deleted.")) return;
  try {
    await api("/api/clear", { method: "POST" });
    clearJob();
    await loadLibrary();
    toast("History cleared");
  } catch (_err) {
    toast("Could not clear history.");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (els.settingsSheet.classList.contains("open")) closeSettings();
  if (!els.playerModal.classList.contains("hidden")) closePlayer();
});

els.playerClose.addEventListener("click", closePlayer);
els.playerModal.addEventListener("click", (event) => {
  if (event.target === els.playerModal) closePlayer();
});

/* -------------------------------------------------------------------------- */
/* init                                                                       */
/* -------------------------------------------------------------------------- */
function updateClock() {
  els.sbTime.textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

setFormat("mp4");
applyTheme();
updateClock();
setInterval(updateClock, 30000);
els.jobThumb.onerror = () => {
  els.jobThumb.style.display = "none";
  els.jobThumbFallback.style.display = "grid";
};
loadLibrary();
