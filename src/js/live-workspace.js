import { languageName } from './locale.js';
import { QWEN_LANGS, QWEN_SPEECH_LANGS } from './qwen-langs.js';

export const ENGINES = { soniox: 'Soniox', qwen: 'Qwen', openai: 'OpenAI', local: '本地 MLX' };
export const OPENAI_TARGETS = ['en','es','pt','fr','de','it','ru','hi','id','vi','ja','ko','zh'];
export const LOCAL_SOURCES = ['auto', 'ja', 'en', 'zh', 'ko', 'vi'];

// Use the same direction for the controls, saved session metadata and live capture.
// A Soniox two-way preference should survive a visit to a single-direction engine.
export function liveDirection(s) {
    if (s.translation_mode === 'qwen') {
        const duplex = s.qwen_duplex_enabled !== false;
        const mine = s.qwen_my_language || 'zh';
        const peer = s.qwen_peer_language || 'en';
        return { duplex, source: duplex ? peer : 'auto', target: mine,
            label: duplex ? languageName(mine) + ' ↔ ' + languageName(peer) : '自动检测 → ' + languageName(mine) };
    }
    const duplex = s.translation_mode === 'soniox' && s.translation_type === 'two_way';
    const source = duplex ? s.language_a || 'ja' : s.source_language || 'auto';
    const target = duplex ? s.language_b || 'vi' : s.target_language || 'vi';
    return { duplex, source, target, label: languageName(source) + (duplex ? ' ↔ ' : ' → ') + languageName(target) };
}

export function languagePatch(mode, duplex, from, to) {
    if (!from || !to) throw new Error('请先选择两种语言');
    if (from === to && duplex) throw new Error('双向翻译需要选择两种不同的语言');
    if (mode === 'qwen') {
        return duplex ? { qwen_my_language: from, qwen_peer_language: to } : { qwen_my_language: to };
    }
    if (mode === 'soniox' && duplex) return { translation_type: 'two_way', language_a: from, language_b: to };
    const patch = { source_language: from, target_language: to };
    if (mode === 'soniox') patch.translation_type = 'one_way';
    return patch;
}

// The language popover is an isolated draft. The only operation that writes to
// the profile is form submission. Dismissal and opening Settings discard it.
export function bindLanguages({ getSettings, apply, openSettings, menu }) {
    const el = id => document.getElementById(id);
    const form = el('language-options');
    const from = el('quick-from'), to = el('quick-to'), type = el('quick-type');
    const hint = el('quick-hint');
    // Settings filters its select options per engine. Keep the unfiltered
    // options here so a cancelled draft cannot change the live menu.
    const languages = new Map(['select-lang-a', 'select-lang-b', 'select-source-lang', 'select-target-lang']
        .map(id => [id, Array.from(el(id).options, option => [option.value, option.textContent])]));
    let saved;
    type.innerHTML = el('select-translation-type').innerHTML;
    function fill(select, options, value) {
        const entries = typeof options === 'string'
            ? languages.get(options)
            : options.map(lang => typeof lang === 'string' ? [lang, languageName(lang)] : [lang.code, lang.name]);
        select.replaceChildren(...entries.map(([code, name]) => new Option(name, code)));
        if (entries.some(([code]) => code === value)) select.value = value;
    }
    function render() {
        const mode = saved.translation_mode;
        const qwen = mode === 'qwen';
        const { duplex, source, target } = liveDirection({ ...saved, translation_type: type.value });
        el('quick-direction').hidden = mode !== 'soniox';
        el('quick-from-label').textContent = qwen && duplex ? '我阅读的字幕' : duplex ? '语言 A' : '原文';
        el('quick-to-label').textContent = qwen && duplex ? '对方听到的译音' : duplex ? '语言 B' : '译文';
        from.disabled = qwen && !duplex;
        if (qwen) {
            fill(from, duplex ? QWEN_LANGS : ['auto'], duplex ? target : 'auto');
            fill(to, duplex ? QWEN_SPEECH_LANGS : QWEN_LANGS, duplex ? source : target);
        } else {
            fill(from, duplex ? 'select-lang-a' : mode === 'local' ? LOCAL_SOURCES : 'select-source-lang', source);
            fill(to, duplex ? 'select-lang-b' : mode === 'openai' ? OPENAI_TARGETS : 'select-target-lang', target);
        }
        hint.textContent = '';
    }
    el('btn-languages').addEventListener('click', () => {
        saved = getSettings();
        type.value = liveDirection(saved).duplex ? 'two_way' : 'one_way';
        render();
    });
    type.addEventListener('change', render);
    el('btn-language-settings').addEventListener('click', () => { menu.close(); openSettings(); });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const submit = form.querySelector('[type=submit]');
        if (submit.disabled) return;
        submit.disabled = true;
        try {
            const patch = languagePatch(saved.translation_mode, type.value === 'two_way', from.value, to.value);
            if (await apply(patch)) menu.close();
        } catch (err) {
            hint.textContent = err.message;
        } finally {
            submit.disabled = false;
        }
    });
}

export function formatElapsed(ms) {
    const seconds = Math.floor(ms / 1000);
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
        .map(n => String(n).padStart(2, '0')).join(':');
}

// Measure active intervals only. Repaint from a monotonic clock after sleep
// or throttled background timers instead of counting timer callbacks.
export class SessionClock {
    constructor(label) {
        this.label = label;
        this.elapsed = 0;
        this.started = null;
    }
    setRunning(running) {
        if (running === (this.started !== null)) return;
        if (running) {
            this.started = performance.now();
            this.timer = setInterval(() => {
                this.label.textContent = formatElapsed(this.elapsed + performance.now() - this.started);
            }, 500);
        } else {
            clearInterval(this.timer);
            this.elapsed += performance.now() - this.started;
            this.started = null;
            this.label.textContent = formatElapsed(this.elapsed);
        }
    }
    reset() {
        this.setRunning(false);
        this.elapsed = 0;
        this.label.textContent = formatElapsed(0);
    }
}
