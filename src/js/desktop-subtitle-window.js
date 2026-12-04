import { bindSubtitleCursorReveal } from './desktop-subtitle-cursor.js';
import {
    DESKTOP_SUBTITLE_FONT_FAMILIES, normalizeDesktopSubtitleAppearance,
} from './desktop-subtitle-appearance.js';

function applyTextStyle(lane, prefix, style) {
    lane.style.setProperty(prefix + '-font-family', DESKTOP_SUBTITLE_FONT_FAMILIES[style.fontFamily]);
    lane.style.setProperty(prefix + '-font-size', `${style.fontSize}px`);
    lane.style.setProperty(prefix + '-color', style.color);
    lane.style.setProperty(prefix + '-align', style.align);
    lane.style.setProperty(prefix + '-weight', style.bold ? '700' : '400');
    lane.style.setProperty(prefix + '-style', style.italic ? 'italic' : 'normal');
    lane.style.setProperty(prefix + '-shadow', style.shadow ? 'var(--subtitle-text-shadow)' : 'none');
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

const LANES = [
    { id: 'subtitle-self', speaker: '我', viewer: '我看', other: '对方', style: 'self', otherStyle: 'peer' },
    { id: 'subtitle-peer', speaker: '对方', viewer: '对方看', other: '我', style: 'peer', otherStyle: 'self' },
    { id: 'subtitle-mixed', speaker: '混合音频', viewer: '混合音频', other: '混合音频', style: 'self', otherStyle: 'self' },
];

/** Project each recognized turn into its columns without disturbing an unlocked reader's scroll. */
export function renderDesktopSubtitle(doc, payload = {}) {
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const locked = payload.locked === true;
    const appearance = normalizeDesktopSubtitleAppearance(payload.appearance);
    doc.getElementById('subtitle-lines').style.opacity = String(appearance.opacity);
    let hasText = false;
    const byViewer = payload.grouping === 'viewer';
    // A delayed or filtered translation still belongs on the same side of the window.
    const reserveViewerColumns = byViewer && rows.some(row =>
        (row?.speaker === '我' || row?.speaker === '对方') && (row.original || row.translation));
    for (const { id, speaker, viewer, other, style, otherStyle } of LANES) {
        const lane = doc.getElementById(id);
        const label = byViewer ? viewer : speaker;
        if (lane.firstElementChild.textContent !== label) lane.firstElementChild.textContent = label;
        applyTextStyle(lane, '--subtitle', appearance[style]);
        applyTextStyle(lane, '--translation', appearance[(byViewer ? otherStyle : style) + 'Translation']);
        const history = lane.lastElementChild;
        const translationSpeaker = byViewer ? other : speaker;
        const turns = [];
        for (const row of rows) {
            const original = row?.speaker === speaker ? row.original : '';
            const translation = row?.speaker === translationSpeaker ? row.translation : '';
            if (original || translation) turns.push({ original, translation });
        }
        updateHistory(doc, history.firstElementChild, turns);
        const emptyViewer = reserveViewerColumns && id !== 'subtitle-mixed' && !turns.length;
        lane.hidden = !turns.length && !emptyViewer;
        lane.classList.toggle('empty-viewer-column', emptyViewer);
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
    const updateCursorReveal = bindSubtitleCursorReveal(doc, () => invoke('get_desktop_subtitle_cursor'));
    let updateCount = 0;
    let currentPayload = {};
    let locking = false;
    const render = payload => {
        currentPayload = payload || {};
        renderDesktopSubtitle(doc, currentPayload);
        updateCursorReveal(currentPayload);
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
