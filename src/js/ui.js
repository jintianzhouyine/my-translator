/**
 * Transcript UI — continuous paragraph flow display with speaker diarization
 * 
 * Design: Paragraph pairs or side-by-side source/translation panels.
 * - Translated text: white (primary color)
 * - Original text: smaller secondary text above its translation when enabled
 * - Provisional text (being recognized): dimmed
 * - Speaker labels: shown when speaker changes (e.g. "Speaker 1:")
 * - Language badges: shown when detected language changes (e.g. "🇯🇵 JA")
 * - Confidence: low-confidence segments highlighted
 */

import { languageName } from './locale.js';
import { retainDesktopSubtitleContext } from './desktop-subtitles.js';

export class TranscriptUI {
    constructor(container) {
        this.container = container;
        this.contentEl = null;
        this.maxChars = 1200;
        this.fontSize = 16;
        this.viewMode = 'single'; // 'single' or 'dual'
        this.showOriginal = true;

        // Segments: each has { original, translation, status, speaker, language, confidence }
        this.segments = [];
        this._desktopSegments = [];
        this._nextOriginalIndex = 0;
        // sessionLog: parallel array — never trimmed, holds complete session history
        this.sessionLog = [];
        this.provisionalText = '';
        this.provisionalSpeaker = null;
        this.provisionalLanguage = null;
        // Source-side provisional (OpenAI Realtime: source ASR is separate from target).
        // Soniox leaves this empty; its provisionalText carries the source-language ASR.
        this.sourceProvisionalText = '';
        // Provider hint — Soniox puts source-language in provisionalText; OpenAI
        // splits source/target streams; Qwen supplies source text on paired items.
        // Backing field for the `provider` getter/setter below.
        this._provider = 'soniox';
        this.currentSpeaker = null; // Track current speaker to detect changes
        this.currentLanguage = null; // Track current language to detect changes
        this.lastConfidence = null; // Last confidence score from Soniox
        this.onChange = null;
        this.audioSource = 'system';
    }

    get provider() {
        return this._provider;
    }

    set provider(value) {
        this._provider = value;
        const overlay = document.getElementById('overlay-view');
        if (overlay) {
            const wantsDual = this.viewMode === 'dual' && this.showOriginal;
            overlay.classList.toggle('dual-view', wantsDual);
        }
    }

    /**
     * Update display settings
     */
    configure({ maxLines, showOriginal, fontSize, fontColor, viewMode }) {
        if (maxLines !== undefined) this.maxChars = maxLines * 160;
        if (fontSize !== undefined) {
            this.fontSize = fontSize;
            this.container.style.setProperty('--transcript-font-size', `${fontSize}px`);
        }
        if (fontColor !== undefined) {
            this.fontColor = fontColor;
            this.container.style.setProperty('--transcript-font-color', fontColor);
        }
        if (showOriginal !== undefined) this.showOriginal = showOriginal !== false;
        if (viewMode !== undefined) this.viewMode = viewMode;
        const overlay = document.getElementById('overlay-view');
        overlay?.classList.toggle('dual-view', this.viewMode === 'dual' && this.showOriginal);
        // Preserve the idle/listening state when changing display preferences.
        if (this.segments.length || this.provisionalText || this.sourceProvisionalText) this._render();
    }

    /**
     * Add finalized original text (pending translation)
     */
    addOriginal(text, speaker, language) {
        this._removeListening();
        const seg = {
            original: text,
            translation: null,
            status: 'original',
            speaker: speaker || null,
            language: language || null,
            confidence: this.lastConfidence,
            createdAt: Date.now(),
            audioSource: this.audioSource,
        };
        this._appendSegment(seg);
        // Keep the same utterance for FIFO translation, even if the main view trims it.
        this.sessionLog.push(seg);
        if (speaker) this.currentSpeaker = speaker;
        if (language) this.currentLanguage = language;
        this._cleanupStaleOriginals();
        this._render();
    }

    /**
     * Apply translation to the oldest untranslated segment
     */
    addTranslation(text) {
        // The session log includes source turns trimmed from either display. Advance
        // once through each entry so long meetings do not rescan their full history.
        let seg;
        while (this._nextOriginalIndex < this.sessionLog.length) {
            const entry = this.sessionLog[this._nextOriginalIndex++];
            if (entry.status === 'original') {
                seg = entry;
                break;
            }
        }
        if (seg) {
            seg.translation = text;
            seg.status = 'translated';
        } else {
            const newSeg = {
                original: '',
                translation: text,
                status: 'translated',
                speaker: null,
                createdAt: Date.now(),
                audioSource: this.audioSource,
            };
            this._appendSegment(newSeg);
            this.sessionLog.push({ ...newSeg });
        }
        this._render();
    }

    // Qwen streams two independent directions and may deliver the source after
    // the translation. Explicit IDs prevent cross-speaker or cross-direction pairing.
    upsertQwenSegment({ id, original = '', translation = '', direction, speaker, language, isFinal = false }) {
        this._removeListening();
        let segment = this.segments.find((entry) => entry.id === id)
            || this._desktopSegments.find((entry) => entry.id === id);
        const logged = this.sessionLog.find((entry) => entry.id === id);
        if (!segment && !logged) {
            segment = { id, createdAt: Date.now(), confidence: null };
            this._appendSegment(segment);
        }
        const value = {
            ...(segment || logged), original, translation, direction, speaker: speaker || null,
            language: language || null, status: isFinal || logged ? 'translated' : 'provisional',
        };
        if (segment) Object.assign(segment, value);
        if (logged) Object.assign(logged, value);
        else if (isFinal) this.sessionLog.push({ ...value });
        this._render();
    }

    _speakerLabel(segment) {
        if (segment.direction) {
            const label = segment.direction === 'outbound' ? '我 → 对方' : '对方 → 我';
            return segment.direction === 'inbound' && segment.speaker
                ? `${label} · 发言人 ${segment.speaker}` : label;
        }
        return segment.speaker ? `说话者 ${segment.speaker}` : '';
    }

    /**
     * Update provisional (in-progress) text
     */
    setProvisional(text, speaker, language) {
        this._removeListening();
        this.provisionalText = text;
        this.provisionalSpeaker = speaker || null;
        this.provisionalLanguage = language || null;
        this._render();
    }

    /**
     * Clear provisional text
     */
    clearProvisional({ resetPending = false } = {}) {
        if (resetPending) this._nextOriginalIndex = this.sessionLog.length;
        const display = this.segments.filter(segment => segment.status !== 'provisional');
        const desktop = this._desktopSegments.filter(segment => segment.status !== 'provisional');
        // An idle Stop must preserve the placeholder when only the FIFO was reset.
        if (resetPending && !this.provisionalText && !this.sourceProvisionalText
            && display.length === this.segments.length && desktop.length === this._desktopSegments.length) return;
        this.segments = display;
        this._desktopSegments = desktop;
        this.provisionalText = '';
        this.provisionalSpeaker = null;
        this.provisionalLanguage = null;
        this.sourceProvisionalText = '';
        this._render();
    }

    /**
     * Set source-side provisional (OpenAI Realtime only). Renders on the source
     * panel in dual view or above the target in bilingual single view.
     */
    setSourceProvisional(text) {
        this._removeListening();
        this.sourceProvisionalText = text || '';
        this._render();
    }

    clearSourceProvisional() {
        this.sourceProvisionalText = '';
        this._render();
    }

    /**
     * Check if there is any content to display
     */
    hasContent() {
        return this.segments.length > 0 || this.provisionalText ||
            this.sourceProvisionalText || !!this.container.querySelector('.listening-indicator');
    }

    /**
     * Show placeholder state
     */
    showPlaceholder() {
        this.container.innerHTML = `
      <div class="transcript-placeholder">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.4">
          <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
          <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
          <line x1="12" y1="19" x2="12" y2="23"/>
          <line x1="8" y1="23" x2="16" y2="23"/>
        </svg>
        <p>点击 ▶ 开始翻译</p>
        <p class="shortcut-hint">⌘ Enter</p>
      </div>
    `;
        this.segments = [];
        this._desktopSegments = [];
        this._nextOriginalIndex = 0;
        this.sessionLog = [];
        this.provisionalText = '';
        this.provisionalSpeaker = null;
        this.provisionalLanguage = null;
        this.sourceProvisionalText = '';
        this.currentSpeaker = null;
        this.currentLanguage = null;
        this.lastConfidence = null;
        this.contentEl = null;
        this._notifyChange();
    }

    /**
     * Show listening state
     */
    showListening() {
        // Remove existing indicators first (prevent duplicates)
        this.container.querySelectorAll('.listening-indicator').forEach(el => el.remove());

        const placeholder = this.container.querySelector('.transcript-placeholder');
        if (placeholder) placeholder.remove();

        this._ensureContent();

        const indicator = document.createElement('div');
        indicator.className = 'listening-indicator';
        indicator.innerHTML = `
            <div class="listening-waves">
                <span></span><span></span><span></span><span></span><span></span>
            </div>
            <p>正在聆听…</p>
        `;
        this.contentEl.appendChild(indicator);
    }

    /**
     * Show status message in transcript area (e.g. loading model)
     */
    showStatusMessage(message) {
        this._ensureContent();
        let statusEl = this.contentEl.querySelector('.pipeline-status');
        if (!statusEl) {
            statusEl = document.createElement('div');
            statusEl.className = 'pipeline-status';
            statusEl.style.cssText = 'text-align:center; padding:8px; color:rgba(255,255,255,0.5); font-size:13px;';
            this.contentEl.appendChild(statusEl);
        }
        statusEl.textContent = message;
    }

    /**
     * Remove status message
     */
    removeStatusMessage() {
        if (this.contentEl) {
            const statusEl = this.contentEl.querySelector('.pipeline-status');
            if (statusEl) statusEl.remove();
        }
    }

    /**
     * Get transcript as plain text for copying
     */
    getPlainText() {
        let lines = [];
        for (const seg of this.segments) {
            if (seg.original) lines.push(seg.original);
            if (seg.translation) lines.push(seg.translation);
            if (seg.original || seg.translation) lines.push('');
        }
        if (this.provisionalText) lines.push(this.provisionalText);
        return lines.join('\n').trim();
    }

    /**
     * Get formatted content for saving to file (markdown with metadata)
     */
    getFormattedContent(metadata = {}) {
        if (this.segments.length === 0) return null;

        const lines = [];

        // Metadata header
        lines.push('---');
        lines.push(`date: ${new Date().toISOString()}`);
        if (metadata.model) lines.push(`model: ${metadata.model}`);
        if (metadata.sourceLang) lines.push(`source_language: ${metadata.sourceLang}`);
        if (metadata.targetLang) lines.push(`target_language: ${metadata.targetLang}`);
        if (metadata.duration) lines.push(`recording_duration: ${metadata.duration}`);
        if (metadata.audioSource) lines.push(`audio_source: ${metadata.audioSource}`);
        lines.push(`segments: ${this.segments.length}`);
        lines.push('---');
        lines.push('');

        // Transcript entries
        for (const seg of this.segments) {
            if (this._speakerLabel(seg)) lines.push(`**${this._speakerLabel(seg)}：**`);
            if (seg.original) lines.push(`> ${seg.original}`);
            if (seg.translation) lines.push(seg.translation);
            lines.push('');
        }

        return lines.join('\n').trim();
    }

    /**
     * Check if there are segments to save
     */
    hasSegments() {
        return this.segments.length > 0;
    }

    /**
     * Check if sessionLog has content (full session, not display buffer)
     */
    hasSessionContent() {
        return this.sessionLog.length > 0;
    }

    /**
     * Get full session text from sessionLog (never trimmed).
     * Returns formatted markdown with all segments.
     */
    getFullSessionText(metadata = {}) {
        if (this.sessionLog.length === 0) return null;

        const lines = [];

        // YAML frontmatter
        lines.push('---');
        const now = new Date();
        lines.push(`date: ${now.toISOString().slice(0, 10)}`);
        lines.push(`time: ${now.toTimeString().slice(0, 8)}`);
        if (metadata.duration) lines.push(`duration: ${metadata.duration}`);
        if (metadata.sourceLang) lines.push(`source_lang: ${metadata.sourceLang}`);
        if (metadata.targetLang) lines.push(`target_lang: ${metadata.targetLang}`);
        if (metadata.mode) lines.push(`mode: ${metadata.mode}`);
        if (metadata.audioSource) lines.push(`audio_source: ${metadata.audioSource}`);
        if (metadata.model) lines.push(`model: ${metadata.model}`);
        lines.push(`segments: ${this.sessionLog.length}`);
        lines.push('---');
        lines.push('');

        // Transcript entries
        for (const seg of this.sessionLog) {
            if (this._speakerLabel(seg)) lines.push(`**${this._speakerLabel(seg)}：**`);
            if (seg.original) lines.push(`> ${seg.original}`);
            if (seg.translation) lines.push(seg.translation);
            lines.push('');
        }

        return lines.join('\n').trim();
    }

    /**
     * Clear session log (call after saving)
     */
    clearSession() {
        this.sessionLog = [];
        this._nextOriginalIndex = 0;
    }

    /**
     * Clear display buffer only (segments array).
     * sessionLog is NOT cleared — use clearSession() explicitly.
     */
    clear() {
        this.container.innerHTML = '';
        this.segments = [];
        this._desktopSegments = [];
        this._nextOriginalIndex = this.sessionLog.length;
        this.provisionalText = '';
        this.provisionalSpeaker = null;
        this.provisionalLanguage = null;
        this.sourceProvisionalText = '';
        this.currentSpeaker = null;
        this.currentLanguage = null;
        this.lastConfidence = null;
        this.contentEl = null;
        this._notifyChange();
    }

    /**
     * Update confidence score
     */
    setConfidence(confidence) {
        this.lastConfidence = confidence;
    }

    // ─── Internal ──────────────────────────────────────────

    _ensureContent() {
        if (!this.contentEl) {
            this.container.innerHTML = '';
            this.contentEl = document.createElement('div');
            this.contentEl.className = 'transcript-flow';
            this.container.appendChild(this.contentEl);
        }
    }

    _removeListening() {
        const indicator = this.container.querySelector('.listening-indicator');
        if (indicator) indicator.remove();
    }

    _render() {
        this._ensureContent();
        this._trimSegments();

        if (this.viewMode === 'dual' && this.showOriginal) {
            this._renderDual();
        } else {
            this._renderSingle();
        }
        this._notifyChange();
    }

    _appendSegment(segment) {
        this.segments.push(segment);
        this._desktopSegments.push(segment);
    }

    _notifyChange() {
        this._desktopSegments = retainDesktopSubtitleContext(this._desktopSegments, this.audioSource);
        this.onChange?.({
            segments: this._desktopSegments.map(segment => ({ ...segment })),
            provisionalText: this.provisionalText,
            sourceProvisionalText: this.sourceProvisionalText,
            provider: this.provider,
            audioSource: this.audioSource,
        });
    }

    _renderSingle() {
        let html = '';
        let lastRenderedSpeaker = null;
        let lastRenderedLang = null;

        for (const seg of this.segments) {
            const original = this.showOriginal ? seg.original : '';
            const translation = seg.status === 'translated' || seg.status === 'provisional'
                ? seg.translation : '';
            if (!original && !translation) continue;
            const speakerLabel = this._speakerLabel(seg);
            if (speakerLabel && speakerLabel !== lastRenderedSpeaker) {
                html += `<span class="speaker-label">${this._esc(speakerLabel)}：</span> `;
                lastRenderedSpeaker = speakerLabel;
            }
            if (seg.language && seg.language !== lastRenderedLang) {
                html += `<span class="lang-badge">${this._langEmoji(seg.language)}</span> `;
                lastRenderedLang = seg.language;
            }

            html += '<div class="seg-block">';
            if (original) html += `<div class="seg-original">${this._esc(original)}</div>`;
            else if (this.showOriginal && this.provider === 'qwen' && translation) {
                html += '<div class="seg-source-waiting">等待原文…</div>';
            }
            if (translation) {
                const confidenceClass = (seg.confidence != null && seg.confidence < 0.7) ? ' low-confidence' : '';
                const cls = seg.status === 'provisional' ? 'seg-provisional' : `seg-translated${confidenceClass}`;
                html += `<div class="${cls}">${this._esc(translation)}</div>`;
            }
            html += '</div>';
        }

        // Use the provider, not source arrival timing: OpenAI's target may arrive
        // before ASR. Qwen normally uses the ID-paired segments above.
        const targetStream = this.provider === 'openai' || this.provider === 'qwen';
        const source = this.showOriginal ? (targetStream ? this.sourceProvisionalText : this.provisionalText) : '';
        const target = targetStream ? this.provisionalText : '';
        if (source || target) {
            if (this.provisionalSpeaker && this.provisionalSpeaker !== lastRenderedSpeaker) {
                html += `<span class="speaker-label">说话者 ${this._esc(String(this.provisionalSpeaker))}：</span> `;
            }
            if (this.provisionalLanguage && this.provisionalLanguage !== lastRenderedLang) {
                html += `<span class="lang-badge">${this._langEmoji(this.provisionalLanguage)}</span> `;
            }
            html += '<div class="seg-block">';
            if (source) html += `<div class="seg-original seg-provisional">${this._esc(source)}</div>`;
            if (target) html += `<div class="seg-translated">${this._esc(target)}</div>`;
            html += '</div>';
        }

        this.contentEl.innerHTML = html;
        // #transcript-content is the scroller since the activity-shell redesign
        // (its parent #transcript-container is overflow:hidden). Scroll whichever
        // actually overflows so this stays correct if the layout shifts again.
        const parent = this.container.parentElement;
        const scroller = (this.container.scrollHeight > this.container.clientHeight || !parent)
            ? this.container : parent;
        this._smartScroll(scroller);
    }

    _renderDual() {
        // Save scroll state before re-render
        const oldSrcPanel = this.contentEl.querySelector('.panel-source');
        const oldTgtPanel = this.contentEl.querySelector('.panel-translation');
        const srcScrollState = oldSrcPanel ? this._getScrollState(oldSrcPanel) : { nearBottom: true, scrollTop: 0 };
        const tgtScrollState = oldTgtPanel ? this._getScrollState(oldTgtPanel) : { nearBottom: true, scrollTop: 0 };

        let srcHtml = '';
        let tgtHtml = '';
        let lastSpeaker = null;
        let lastLang = null;

        for (const seg of this.segments) {
            let speakerHtml = '';
            const speakerLabel = this._speakerLabel(seg);
            if (speakerLabel && speakerLabel !== lastSpeaker) {
                speakerHtml = `<div class="speaker-label">${this._esc(speakerLabel)}：</div>`;
                lastSpeaker = speakerLabel;
            }

            let langHtml = '';
            if (seg.language && seg.language !== lastLang) {
                langHtml = `<span class="lang-badge">${this._langEmoji(seg.language)}</span> `;
                lastLang = seg.language;
            }

            if (seg.status === 'translated' && seg.translation) {
                const confidenceClass = (seg.confidence !== null && seg.confidence < 0.7) ? ' low-confidence' : '';
                srcHtml += speakerHtml + langHtml;
                srcHtml += seg.original ? `<div class="seg-text">${this._esc(seg.original)}</div>`
                    : '<div class="seg-source-waiting">等待原文…</div>';
                tgtHtml += speakerHtml ? '<div class="speaker-label">&nbsp;</div>' : '';
                tgtHtml += `<div class="seg-text${confidenceClass}">${this._esc(seg.translation)}</div>`;
            } else if (seg.status === 'provisional') {
                srcHtml += speakerHtml + langHtml + `<div class="seg-text pending">${this._esc(seg.original || '…')}</div>`;
                tgtHtml += (speakerHtml ? '<div class="speaker-label">&nbsp;</div>' : '')
                    + `<div class="seg-text pending">${this._esc(seg.translation || '…')}</div>`;
            } else if (seg.status === 'original' && seg.original) {
                srcHtml += speakerHtml + langHtml;
                srcHtml += `<div class="seg-text pending">${this._esc(seg.original)}</div>`;
                tgtHtml += speakerHtml ? '<div class="speaker-label">&nbsp;</div>' : '';
                tgtHtml += `<div class="seg-text pending">...</div>`;
            }
        }

        // Two providers feed provisional text differently:
        // - Soniox: provisionalText is the source-language ASR (no separate source channel).
        // - OpenAI Realtime: sourceProvisionalText is source ASR; provisionalText is target.
        // Use explicit provider flag — checking !!sourceProvisionalText fails when
        // whisper lags behind translation, dumping target deltas into the source panel.
        if (this.sourceProvisionalText || this.provisionalText) {
            const usingOpenAi = this.provider === 'openai' || this.provider === 'qwen';
            const srcText = usingOpenAi ? this.sourceProvisionalText : this.provisionalText;
            const tgtText = usingOpenAi ? this.provisionalText : '';
            if (srcText) srcHtml += `<div class="seg-text pending">${this._esc(srcText)}</div>`;
            tgtHtml += `<div class="seg-text pending">${tgtText ? this._esc(tgtText) : '...'}</div>`;
        }

        this.contentEl.innerHTML = `
            <div class="panel-source">${srcHtml}</div>
            <div class="panel-translation">${tgtHtml}</div>
        `;

        // Restore scroll: auto-scroll if was near bottom, otherwise keep position
        const srcPanel = this.contentEl.querySelector('.panel-source');
        const tgtPanel = this.contentEl.querySelector('.panel-translation');
        if (srcPanel) {
            if (srcScrollState.nearBottom) {
                srcPanel.scrollTop = srcPanel.scrollHeight;
            } else {
                srcPanel.scrollTop = srcScrollState.scrollTop;
            }
        }
        if (tgtPanel) {
            if (tgtScrollState.nearBottom) {
                tgtPanel.scrollTop = tgtPanel.scrollHeight;
            } else {
                tgtPanel.scrollTop = tgtScrollState.scrollTop;
            }
        }
    }

    _getScrollState(el) {
        return {
            nearBottom: (el.scrollHeight - el.scrollTop - el.clientHeight) < 100,
            scrollTop: el.scrollTop
        };
    }

    _smartScroll(el) {
        const isNearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 100;
        if (isNearBottom) {
            el.scrollTop = el.scrollHeight;
        }
    }

    _trimSegments() {
        let totalLen = 0;
        for (const seg of this.segments) {
            totalLen += (seg.translation || seg.original || '').length;
        }
        while (totalLen > this.maxChars && this.segments.length > 2) {
            const removed = this.segments.shift();
            totalLen -= (removed.translation || removed.original || '').length;
        }
    }

    /**
     * Remove stale original segments that never received translation.
     * - Originals older than 10s are removed
     * - Max 3 pending originals allowed (oldest dropped)
     */
    _cleanupStaleOriginals() {
        const now = Date.now();
        const STALE_MS = 10000; // 10 seconds
        const MAX_PENDING = 3;

        // A new source after a long pause must not inherit an unanswered old
        // turn. Recent sources can still be matched after the main view trims them.
        while (this._nextOriginalIndex < this.sessionLog.length) {
            const entry = this.sessionLog[this._nextOriginalIndex];
            if (entry.status === 'original' && now - entry.createdAt <= STALE_MS) break;
            this._nextOriginalIndex++;
        }
        const visible = this.segments.filter(seg => seg.status === 'original' && now - seg.createdAt <= STALE_MS)
            .slice(-MAX_PENDING);
        this.segments = this.segments.filter(seg => seg.status !== 'original' || visible.includes(seg));
    }

    _esc(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * Get language flag emoji + code
     */
    _langEmoji(langCode) {
        const flags = {
            'en': '🇬🇧', 'ja': '🇯🇵', 'ko': '🇰🇷', 'zh': '🇨🇳',
            'vi': '🇻🇳', 'fr': '🇫🇷', 'de': '🇩🇪', 'es': '🇪🇸',
            'th': '🇹🇭', 'id': '🇮🇩', 'pt': '🇵🇹', 'ru': '🇷🇺',
            'ar': '🇸🇦', 'hi': '🇮🇳', 'it': '🇮🇹', 'nl': '🇳🇱',
            'pl': '🇵🇱', 'tr': '🇹🇷', 'sv': '🇸🇪', 'da': '🇩🇰',
            'no': '🇳🇴', 'fi': '🇫🇮', 'el': '🇬🇷', 'cs': '🇨🇿',
            'ro': '🇷🇴', 'hu': '🇭🇺', 'uk': '🇺🇦', 'he': '🇮🇱',
            'ms': '🇲🇾', 'tl': '🇵🇭', 'bn': '🇧🇩', 'ta': '🇱🇰',
        };
        const flag = flags[langCode] || '🌐';
        return `${flag} ${languageName(langCode)}`;
    }
}
