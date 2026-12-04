import {
    DESKTOP_SUBTITLE_MAX_TURNS, normalizeDesktopSubtitleCursorRadius, normalizeDesktopSubtitleGrouping,
    normalizeDesktopSubtitleMaxTurns, readDesktopSubtitleAppearance,
} from './desktop-subtitle-appearance.js';

export { readDesktopSubtitleAppearance } from './desktop-subtitle-appearance.js';

const CONTENT_MODES = new Set(['both', 'original', 'translation']);
const SPEAKERS = new Set(['self', 'peer', 'both']);

function text(value) { return typeof value === 'string' ? value : ''; }

function speakerOf(segment, audioSource) {
    if (segment.direction === 'outbound') return 'self';
    if (segment.direction === 'inbound') return 'peer';
    // Final segments retain the capture source they were recognized from even
    // after the next session switches its active input.
    const source = segment.audioSource || audioSource;
    if (source === 'microphone') return 'self';
    if (source === 'system') return 'peer';
    return null;
}

// Walk backwards to keep the newest turns per direction, then restore recognition order.
function recentBySpeaker(segments, audioSource, limit, include) {
    const counts = new Map();
    const selected = [];
    for (let index = segments.length - 1; index >= 0; index--) {
        const segment = segments[index];
        if (!segment) continue;
        const speaker = speakerOf(segment, audioSource);
        const count = counts.get(speaker) || 0;
        if (count < limit && include(segment, speaker)) {
            selected.push(segment);
            counts.set(speaker, count + 1);
        }
    }
    return selected.reverse();
}

/** Keep enough candidates for any display mode, independent of the app's character limit. */
export function retainDesktopSubtitleContext(segments, audioSource) {
    if (segments.length <= DESKTOP_SUBTITLE_MAX_TURNS) return segments;
    const newest = include => recentBySpeaker(segments, audioSource, DESKTOP_SUBTITLE_MAX_TURNS, include);
    // Keep finalized history even while provisional turns temporarily occupy the window.
    // A Qwen item may also be announced before either text arrives.
    const kept = new Set(newest(s => !s.original && !s.translation));
    for (const field of ['original', 'translation']) {
        for (const provisional of [false, true]) {
            const recent = newest(s => s[field] && (s.status === 'provisional') === provisional);
            for (const segment of recent) kept.add(segment);
        }
    }
    return segments.filter(segment => kept.has(segment));
}

export function desktopSubtitlePayload(settings = {}, snapshot = {}) {
    const enabled = settings.desktop_subtitle_enabled === true;
    const payload = {
        enabled, locked: settings.desktop_subtitle_locked === true,
        grouping: normalizeDesktopSubtitleGrouping(settings.desktop_subtitle_grouping),
        cursorReveal: settings.desktop_subtitle_cursor_reveal === true,
        cursorRadius: normalizeDesktopSubtitleCursorRadius(settings.desktop_subtitle_cursor_radius),
        appearance: readDesktopSubtitleAppearance(settings), rows: [],
    };
    if (!enabled) return payload;
    const content = CONTENT_MODES.has(settings.desktop_subtitle_content) ? settings.desktop_subtitle_content : 'both';
    const selectedSpeaker = SPEAKERS.has(settings.desktop_subtitle_speaker) ? settings.desktop_subtitle_speaker : 'self';
    const audioSource = snapshot.audioSource || settings.audio_source || 'system';
    const maxTurns = normalizeDesktopSubtitleMaxTurns(settings.desktop_subtitle_max_turns);
    let segments = Array.isArray(snapshot.segments) ? snapshot.segments : [];
    const provisional = text(snapshot.provisionalText);
    const sourceProvisional = text(snapshot.sourceProvisionalText);
    if (provisional || sourceProvisional) {
        // Unpaired live streams occupy their own turn; never borrow text from an older final.
        const live = snapshot.provider === 'openai'
            ? { original: sourceProvisional, translation: provisional }
            : { original: provisional || sourceProvisional, translation: '' };
        segments = [...segments, live];
    }

    const showOriginal = content !== 'translation';
    const showTranslation = content !== 'original';
    const visible = recentBySpeaker(segments, audioSource, maxTurns, (segment, speaker) =>
        (selectedSpeaker === 'both' || speaker === selectedSpeaker)
        && ((showOriginal && text(segment.original)) || (showTranslation && text(segment.translation))));
    payload.rows = visible.map(segment => {
        const speaker = speakerOf(segment, audioSource);
        return {
            speaker: speaker === 'self' ? '我' : speaker === 'peer' ? '对方' : '混合音频',
            original: showOriginal ? text(segment.original) : '',
            translation: showTranslation ? text(segment.translation) : '',
        };
    });
    return payload;
}

/** Keeps the native window synchronized while coalescing streaming IPC writes. */
export class DesktopSubtitles {
    constructor({ invoke, onError = () => {} }) {
        Object.assign(this, { invoke, onError });
        this.settings = {};
        this.snapshot = {};
        this._pending = null;
        this._queuedKey = null;
        this._flushPromise = null;
        this._failureNotified = false;
    }

    configure(settings = {}) {
        this.settings = { ...settings };
        return this._publish();
    }

    update(snapshot = {}) {
        this.snapshot = {
            ...snapshot,
            segments: Array.isArray(snapshot.segments) ? snapshot.segments.map(segment => ({ ...segment })) : [],
        };
        return this._publish();
    }

    clear() {
        this.snapshot = {};
        return this._publish();
    }

    _publish() {
        const payload = desktopSubtitlePayload(this.settings, this.snapshot);
        const key = JSON.stringify(payload);
        if (key === this._queuedKey) return this._flushPromise || Promise.resolve();
        this._queuedKey = key;
        this._pending = payload;
        if (!this._flushPromise) {
            // Defer one microtask to collapse the source/translation updates made
            // during a single recognition callback into one native operation.
            this._flushPromise = Promise.resolve().then(async () => {
                try {
                    while (this._pending) {
                        const pending = this._pending;
                        this._pending = null;
                        try {
                            await this.invoke('set_desktop_subtitle', { payload: pending });
                            this._failureNotified = false;
                        } catch (error) {
                            if (!this._failureNotified) this.onError(`桌面字幕更新失败：${error.message || error}`);
                            this._failureNotified = true;
                            // An identical next update may retry a failed native write.
                            if (this._queuedKey === JSON.stringify(pending)) this._queuedKey = null;
                        }
                    }
                } finally {
                    // Clear synchronously with the empty-queue check; a separate
                    // Promise.finally leaves a microtask gap that can strand a push.
                    this._flushPromise = null;
                }
            });
        }
        return this._flushPromise;
    }
}
