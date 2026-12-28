/**
 * UI Shell — activity-first navigation for the main overlay window.
 *
 * Owns the visible activity and sidebar selection. Side effects of entering/leaving an activity
 * (pausing the live session, draining TTS, rendering the session list)
 * stay in app.js, which listens for the `activity-changed` CustomEvent
 * dispatched from here.
 */

const ACTIVITIES = ['live', 'audio-file', 'read', 'library'];

let currentActivity = 'live';

export function getActivity() {
    return currentActivity;
}

export function setActivity(id) {
    if (!ACTIVITIES.includes(id) || id === currentActivity) return;
    const previous = currentActivity;
    currentActivity = id;

    document.querySelectorAll('.activity-tab').forEach((btn) => {
        const active = btn.dataset.activity === id;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-current', active ? 'page' : 'false');
        if (active) document.getElementById('activity-title').textContent = btn.title;
    });
    document.querySelectorAll('.activity-panel').forEach((p) => {
        p.classList.toggle('active', p.dataset.activity === id);
    });
    // Body class lets CSS adapt shared chrome (e.g. hide floating controls
    // outside Live) without JS touching each element.
    ACTIVITIES.forEach((a) => document.body.classList.toggle(`activity-${a}`, a === id));

    document.dispatchEvent(new CustomEvent('activity-changed', {
        detail: { activity: id, previous },
    }));
}

/** Red "recording" dot on the Live tab while a session runs in background. */
export function setLiveBadge(on) {
    document.getElementById('live-tab-badge')?.classList.toggle('visible', !!on);
}

export function initShell() {
    document.querySelectorAll('.activity-tab').forEach((btn) => {
        btn.setAttribute('aria-current', btn.dataset.activity === currentActivity ? 'page' : 'false');
        btn.addEventListener('click', () => setActivity(btn.dataset.activity));
    });
    document.body.classList.add('activity-live');

    // Auto-hide interaction watchers (armed only while a live session runs)
    window.addEventListener('mousemove', onChromeInteract, { passive: true });
    window.addEventListener('keydown', onChromeInteract);
}

/* ── Chrome hide/show — ONE mechanism for manual Compact and auto-hide ──
 * Manual compact stays enabled until explicitly dismissed. */

const AUTO_HIDE_IDLE_MS = 3000;

let manualCompact = false;
let chromeHidden = false;
let autoWatching = false;
let autoHideEnabled = localStorage.getItem('auto_hide_toolbar') === '1';
let idleTimer = null;
let lastInteract = 0;

function setChromeHidden(hide) {
    chromeHidden = hide;
    document.getElementById('overlay-view')?.classList.toggle('compact-mode', hide);
}

function armIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        if (autoWatching && autoHideEnabled && !manualCompact &&
            currentActivity === 'live' && !anyMenuOpen() && !document.querySelector('#settings-view.active')) {
            setChromeHidden(true);
        }
    }, AUTO_HIDE_IDLE_MS);
}

function onChromeInteract() {
    const now = Date.now();
    if (now - lastInteract < 100) return; // throttle for transcript-stream perf
    lastInteract = now;
    if (!autoWatching) return;
    if (chromeHidden && !manualCompact) setChromeHidden(false);
    armIdleTimer();
}

/** Called by app when a live session starts/stops. */
export function startAutoHideWatch() {
    if (autoWatching) return;
    autoWatching = true;
    armIdleTimer();
}

export function stopAutoHideWatch() {
    autoWatching = false;
    clearTimeout(idleTimer);
    if (!manualCompact && chromeHidden) setChromeHidden(false);
}

/** Manual Compact from the ⋯ menu — sticky until toggled back. */
export function toggleManualCompact() {
    manualCompact = !chromeHidden;
    setChromeHidden(manualCompact);
    return manualCompact;
}

export function isAutoHideEnabled() {
    return autoHideEnabled;
}

export function setAutoHideEnabled(on) {
    autoHideEnabled = !!on;
    localStorage.setItem('auto_hide_toolbar', on ? '1' : '0');
    if (on && autoWatching) armIdleTimer();
    if (!on && !manualCompact && chromeHidden) setChromeHidden(false);
}

// Only one popover can be open. Each close path updates its trigger.
let closeMenu = null;

export function bindMenu(triggerId, menuId) {
    const trigger = document.getElementById(triggerId);
    const menu = document.getElementById(menuId);
    const close = () => {
        menu.style.display = 'none';
        trigger.setAttribute('aria-expanded', 'false');
        if (closeMenu === close) closeMenu = null;
    };
    trigger.setAttribute('aria-controls', menuId);
    close();
    trigger.addEventListener('click', () => {
        const wasOpen = closeMenu === close;
        closeMenu?.();
        if (wasOpen) return;
        menu.style.display = '';
        menu.scrollTop = 0;
        trigger.setAttribute('aria-expanded', 'true');
        closeMenu = close;
    });
    document.addEventListener('click', e => {
        if (closeMenu === close && !menu.contains(e.target) && !trigger.contains(e.target)) close();
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && closeMenu === close) {
            close();
            trigger.focus();
        }
    });
    return { close };
}

export function anyMenuOpen() {
    return !!closeMenu || !!document.querySelector('dialog[open]')
        || Array.from(document.querySelectorAll('.modal-overlay')).some(el => !el.hidden && el.style.display !== 'none');
}

/* ── Window modes: overlay (small, floating) ↔ expanded (comfortable) ──
 * Sizes persist per-mode in localStorage (same store the app already uses
 * for window_state), so no backend settings round-trip is needed. */

const DEFAULT_SIZES = { expanded: { w: 1100, h: 720 }, overlay: { w: 850, h: 380 } };

let appWindowRef = null;
let windowMode = localStorage.getItem('window_mode') === 'overlay' ? 'overlay' : 'expanded';
let applyingMode = false; // guard: programmatic setSize must not overwrite saved sizes
let resizeSaveTimer = null;

export function getWindowMode() {
    return windowMode;
}

async function currentLogicalSize() {
    const factor = await appWindowRef.scaleFactor();
    const size = await appWindowRef.innerSize();
    return { w: Math.round(size.width / factor), h: Math.round(size.height / factor) };
}

async function saveSizeForMode(mode) {
    try {
        localStorage.setItem(`win_size_${mode}`, JSON.stringify(await currentLogicalSize()));
    } catch { /* size save is best-effort */ }
}

export async function applyWindowMode(mode) {
    if (!appWindowRef || applyingMode || (mode !== 'overlay' && mode !== 'expanded')) return;
    const LogicalSize = window.__TAURI__.dpi?.LogicalSize ?? window.__TAURI__.window.LogicalSize;

    applyingMode = true;
    clearTimeout(resizeSaveTimer);
    try {
        if (mode !== windowMode) await saveSizeForMode(windowMode);
        windowMode = mode;
        localStorage.setItem('window_mode', mode);
        document.body.classList.toggle('expanded', mode === 'expanded');
        let target;
        try { target = JSON.parse(localStorage.getItem('win_size_' + mode)); } catch { }
        if (!Number.isFinite(target?.w) || !Number.isFinite(target?.h)) target = DEFAULT_SIZES[mode];
        // Logical pixels keep saved window sizes usable after a DPI or display change.
        const width = Math.max(820, Math.min(target.w, window.screen?.availWidth || target.w));
        const height = Math.max(320, Math.min(target.h, window.screen?.availHeight || target.h));
        await appWindowRef.setSize(new LogicalSize(width, height));
    } catch { /* Keep the current native size when the window is not resizable. */ }
    finally { applyingMode = false; }
    const btn = document.getElementById('btn-window-mode');
    if (btn) {
        btn.title = mode === 'expanded' ? '切换为悬浮小窗' : '展开窗口';
        btn.setAttribute('aria-label', btn.title);
        btn.querySelector('use')?.setAttribute('href', mode === 'expanded' ? '#i-collapse' : '#i-expand');
    }
}

export async function toggleWindowMode() {
    await applyWindowMode(windowMode === 'expanded' ? 'overlay' : 'expanded');
}

export async function initWindowModes(appWindow) {
    appWindowRef = appWindow;
    document.getElementById('btn-window-mode')?.addEventListener('click', () => toggleWindowMode());

    // User resizes update the remembered size of the CURRENT mode (debounced).
    try {
        await appWindow.onResized(() => {
            if (applyingMode) return;
            clearTimeout(resizeSaveTimer);
            const mode = windowMode;
            resizeSaveTimer = setTimeout(() => saveSizeForMode(mode), 500);
        });
    } catch { /* onResized unavailable — sizes just won't persist */ }

    await applyWindowMode(windowMode);
}
