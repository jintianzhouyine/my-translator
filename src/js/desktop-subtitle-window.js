import {
    DESKTOP_SUBTITLE_FONT_FAMILIES, normalizeDesktopSubtitleAppearance,
} from './desktop-subtitle-appearance.js';

function applySpeakerStyle(lane, style) {
    lane.style.setProperty('--subtitle-font-family', DESKTOP_SUBTITLE_FONT_FAMILIES[style.fontFamily]);
    lane.style.setProperty('--subtitle-font-size', `${style.fontSize}px`);
    lane.style.setProperty('--subtitle-color', style.color);
    lane.style.setProperty('--subtitle-align', style.align);
    lane.style.setProperty('--subtitle-weight', style.bold ? '700' : '400');
    lane.style.setProperty('--subtitle-style', style.italic ? 'italic' : 'normal');
}

function createTurn(doc) {
    const turn = doc.createElement('div');
    turn.className = 'subtitle-turn';
    for (const role of ['original', 'translation']) {
        const line = doc.createElement('p');
        line.className = `subtitle-${role}`;
        turn.append(line);
    }
    return turn;
}

function updateHistory(doc, history, rows) {
    while (history.children.length > rows.length) history.lastElementChild.remove();
    rows.forEach((row, index) => {
        let turn = history.children[index];
        if (!turn) {
            turn = createTurn(doc);
            history.append(turn);
        }
        for (const [line, value] of [[turn.firstElementChild, row.original], [turn.lastElementChild, row.translation]]) {
            const text = typeof value === 'string' ? value : '';
            if (line.textContent !== text) line.textContent = text;
            line.hidden = !text;
        }
    });
}

const SPEAKER_LANES = [['我', 'subtitle-self'], ['对方', 'subtitle-peer'], ['混合音频', 'subtitle-mixed']];

/** Keep both speakers in view, preserving an unlocked reader's position in each column. */
export function renderDesktopSubtitle(doc, payload = {}) {
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const locked = payload.locked === true;
    const appearance = normalizeDesktopSubtitleAppearance(payload.appearance);
    doc.getElementById('subtitle-lines').style.opacity = String(appearance.opacity);
    let hasText = false;
    for (const [speaker, id] of SPEAKER_LANES) {
        const lane = doc.getElementById(id);
        applySpeakerStyle(lane, speaker === '对方' ? appearance.peer : appearance.self);
        const history = lane.lastElementChild;
        const turns = rows.filter(row => row?.speaker === speaker && (row.original || row.translation));
        updateHistory(doc, history.firstElementChild, turns);
        lane.hidden = !turns.length;
        if (turns.length) hasText = true;
        // The reversed scroll container's bottom is zero, while its single child
        // keeps transcript and screen-reader order chronological.
        if (locked) history.scrollTop = 0;
    }
    doc.getElementById('subtitle-empty').hidden = hasText;
    doc.getElementById('desktop-subtitle').classList.toggle('is-locked', locked);
    doc.getElementById('subtitle-controls').hidden = locked;
    doc.getElementById('subtitle-lock').disabled = locked;
}

export async function initDesktopSubtitleWindow({ doc = document, tauri = window.__TAURI__ } = {}) {
    const invoke = tauri.core.invoke;
    const appWindow = tauri.window.getCurrentWindow();
    let updateCount = 0;
    let currentPayload = {};
    let locking = false;
    const render = payload => {
        currentPayload = payload || {};
        renderDesktopSubtitle(doc, currentPayload);
    };
    const hint = doc.getElementById('subtitle-hint');
    const reportError = error => { hint.textContent = `操作失败：${error.message || error}`; };
    await appWindow.listen('desktop-subtitle-update', event => {
        updateCount++;
        render(event.payload);
    });
    const beforeRead = updateCount;
    try {
        const payload = await invoke('get_desktop_subtitle');
        // A newer pushed update takes precedence over a slow initial read.
        if (updateCount === beforeRead) render(payload);
    } catch (error) { reportError(error); }

    doc.getElementById('subtitle-close').addEventListener('click', () => {
        if (currentPayload.locked === true) return;
        void invoke('close_desktop_subtitle').catch(reportError);
    });
    doc.getElementById('subtitle-lock').addEventListener('click', async () => {
        if (currentPayload.locked === true || locking) return;
        locking = true;
        const button = doc.getElementById('subtitle-lock');
        button.disabled = true;
        try { await invoke('lock_desktop_subtitle'); }
        catch (error) { reportError(error); }
        finally { locking = false; button.disabled = currentPayload.locked === true; }
    });
    doc.getElementById('desktop-subtitle').addEventListener('pointerdown', event => {
        if (currentPayload.locked === true || event.button !== 0 || event.target.closest('button')) return;
        // Let the scrollbar handle pointer input when reading earlier turns.
        if (event.target.classList?.contains('subtitle-history')) return;
        void appWindow.startDragging().catch(reportError);
    });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    void initDesktopSubtitleWindow().catch(error => {
        document.getElementById('subtitle-hint').textContent = `字幕初始化失败：${error.message || error}`;
    });
}
