import { ENGINES, liveDirection, OPENAI_TARGETS, LOCAL_SOURCES } from '../src/js/live-workspace.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import vm from 'node:vm';
import { QWEN_LANGS } from '../src/js/qwen-langs.js';
import { validateQwenCall } from '../src/js/qwen-call.js';
import { languageName } from '../src/js/locale.js';
import { QwenSettingsUI as RealQwenSettingsUI } from '../src/js/qwen-settings.js';
import { hasRememberedEngine } from '../src/js/engine-startup.js';
import { DiagnosticLogger } from '../src/js/diagnostics.js';
import { QwenAudioControls as RealQwenAudioControls, isQwenMixSetting } from '../src/js/qwen-audio-controls.js';
import {
    DESKTOP_SUBTITLE_STYLE_PREFIXES, normalizeDesktopSubtitleCursorRadius, normalizeDesktopSubtitleGrouping,
    normalizeDesktopSubtitleMaxTurns, readDesktopSubtitleAppearance,
} from '../src/js/desktop-subtitle-appearance.js';

// Exercise the real controller without importing desktop-only dependencies or booting the app.
const source = readFileSync(new URL('../src/js/app.js', import.meta.url), 'utf8');
const classStart = source.indexOf('class App {');
const classEnd = source.lastIndexOf('// Initialize on DOM ready');
assert.ok(classStart >= 0 && classEnd > classStart, 'App class boundaries must be present');
const appClass = `${source.slice(classStart, classEnd)}\nApp;`;
const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

class Element {
    constructor() {
        this.value = '';
        this.style = { display: '', setProperty(name, value) { this[name] = value; } };
        this.dataset = {};
        this.disabled = false;
        this.checked = false;
        this.innerHTML = '';
        this.children = [];
        this.open = false;
        this.modalOpens = 0;
        this.listeners = new Map();
        const classes = new Set();
        this.classList = {
            contains: name => classes.has(name),
            toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
        };
        this.twoWayOption = { disabled: false };
    }
    querySelector(selector) { return selector === 'option[value="two_way"]' ? this.twoWayOption : null; }
    querySelectorAll() { return this.children || []; }
    get options() { return this.children; }
    addEventListener(event, callback) {
        if (!this.listeners.has(event)) this.listeners.set(event, []);
        this.listeners.get(event).push(callback);
    }
    dispatch(event) {
        for (const callback of this.listeners.get(event) || []) callback({ target: this, type: event });
    }
    setAttribute(name, value) { this[name] = value; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; this.value = ''; }
    showModal() { this.open = true; this.modalOpens++; }
    close() { this.open = false; }
}

const configured = {
    translation_mode: 'soniox', soniox_api_key: 'test-soniox', openai_api_key: 'test-openai',
    qwen_api_key: 'test-qwen', qwen_workspace_id: 'workspace-test', qwen_region: 'cn-beijing',
    qwen_duplex_enabled: true, qwen_my_language: 'zh', qwen_peer_language: 'en',
    qwen_output_device: 'virtual-output', qwen_glossary_outbound: {}, qwen_glossary_inbound: {},
    source_language: 'tl', target_language: 'cy', translation_type: 'two_way',
    language_a: 'ja', language_b: 'vi',
};

const desktopAppearance = {
    desktop_subtitle_enabled: true, desktop_subtitle_content: 'both', desktop_subtitle_speaker: 'self',
    desktop_subtitle_opacity: 1, desktop_subtitle_font_family: 'system', desktop_subtitle_font_size: 32,
    desktop_subtitle_font_color: '#fff4a8', desktop_subtitle_font_bold: true,
    desktop_subtitle_font_italic: false, desktop_subtitle_locked: false,
};

function fixture(initialSettings = {}) {
    let saved = { ...configured, ...initialSettings };
    const pendingSaves = [];
    const events = [];
    const started = [];
    const toasts = [];
    const chunks = [];
    const windowListeners = new Map();
    const desktopConfigurations = [];
    const desktopSnapshots = [];
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            const control = new Element();
            control.type = id.startsWith('check-') ? 'checkbox' : id.startsWith('range-') ? 'range'
                : id.endsWith('-font-color') ? 'color' : '';
            elements.set(id, control);
        }
        return elements.get(id);
    };
    const pills = ['standard', 'qwen', 'openai'].map(engineClass => {
        const button = new Element();
        button.dataset.engineClass = engineClass;
        return button;
    });
    pills[0].classList.toggle('active', true);
    element('engine-pill').children = pills;
    element('section-qwen-options').style.display = 'none';
    element('select-translation-mode').value = 'soniox';
    element('select-translation-type').value = configured.translation_type;
    for (const [id, value] of [['select-source-lang', 'tl'], ['select-target-lang', 'cy']]) {
        element(id).innerHTML = html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`))[1];
        element(id).value = value;
    }
    const styleTargets = [...html.matchAll(/name="subtitle-style-target" value="(\w+)"( checked)?/g)].map(match => {
        const radio = new Element();
        radio.value = match[1];
        radio.checked = Boolean(match[2]);
        return radio;
    });
    const document = {
        getElementById: element,
        createElement: () => new Element(),
        querySelectorAll: selector => {
            if (selector === 'input[name="subtitle-style-target"]') return styleTargets;
            return selector === '#engine-pill .engine-pill-btn' ? pills : [];
        },
        querySelector: selector => {
            if (selector === 'input[name="subtitle-style-target"]:checked') return styleTargets.find(radio => radio.checked);
            return selector === 'input[name="audio-source"]:checked' ? { value: 'system' } : null;
        },
    };
    const settingsManager = {
        async load() { events.push('settings:load'); return { ...saved }; },
        onChange() {},
        get: () => ({ ...saved }),
        save(patch) {
            const pending = { ...deferred(), patch: structuredClone(patch) };
            pendingSaves.push(pending);
            events.push('settings:save');
            return pending.promise.then(() => { saved = { ...saved, ...patch }; });
        },
    };
    const App = vm.runInNewContext(appClass, {
        ENGINES, liveDirection, OPENAI_TARGETS, LOCAL_SOURCES,
        settingsManager, document, QWEN_LANGS, validateQwenCall, languageName, hasRememberedEngine, isQwenMixSetting, DiagnosticLogger,
        readDesktopSubtitleAppearance, normalizeDesktopSubtitleMaxTurns,
        DESKTOP_SUBTITLE_STYLE_PREFIXES, normalizeDesktopSubtitleCursorRadius, normalizeDesktopSubtitleGrouping,
        window: { __TAURI__: { core: {} } },
        TranscriptUI: class {
            configure() {}
            hasContent() { return false; }
        },
        QwenSettingsUI: class {
            init() { events.push('qwen-settings:init'); }
            apply(settings) { this.settings = { ...settings }; }
            setVisible(visible) { element('section-qwen-options').style.display = visible ? '' : 'none'; }
        },
        QwenAudioControls: class extends RealQwenAudioControls {
            constructor(options) { super({ ...options, document }); }
        },
        DesktopSubtitles: class {
            configure(settings) { desktopConfigurations.push(structuredClone(settings)); }
            update(snapshot) { desktopSnapshots.push(structuredClone(snapshot)); }
            clear() { events.push('desktop:clear'); }
        },
        AudioFileTranslation: class {
            constructor() { this.busy = false; this.snapshot = { state: 'ready' }; }
            async start() { events.push('file:start'); }
            async cancel() { events.push('file:cancel'); }
        },
        AudioFileUI: class {
            constructor(options) { Object.assign(this, options); }
            init() {}
            onLeave() { events.push('file:pause-player'); }
            setSnapshot(snapshot) { this.snapshot = snapshot; }
        },
        getCurrentWindow: () => ({
            async listen(event, callback) { windowListeners.set(event, callback); return () => windowListeners.delete(event); },
        }),
        getActivity: () => 'live',
        console: { log() {}, error() {} },
        invoke: async command => { events.push(`invoke:${command}`); },
        sonioxClient: { disconnect() { events.push('soniox:disconnect'); } },
        elevenLabsTTS: { disconnect() {} }, edgeTTSRust: { disconnect() {} },
        googleTTS: {}, microsoftTTS: {}, googleFreeTTS: {}, tiktokTTS: {}, localTTS: {},
        audioPlayer: { init() {}, stop() { events.push('audio:stop'); } },
        initWindowModes() {},
        sessionStore: {
            init() { events.push('session:init'); },
            beginChunk: chunk => chunks.push(structuredClone(chunk)),
            endChunk() { events.push('session:end'); },
            async persist() { events.push('session:persist'); return 'skipped'; },
        },
    }, { filename: 'app-under-test.js' });
    const app = new App();
    app.isAppleSilicon = true;
    app.qwenSettingsUI = {
        setVisible: visible => { element('section-qwen-options').style.display = visible ? '' : 'none'; },
        read: () => Object.fromEntries(Object.entries(configured).filter(([key]) => key.startsWith('qwen_'))),
    };
    app.transcriptUI = {
        hasContent: () => false,
        showListening() {},
        clearProvisional() { events.push('transcript:clear-provisional'); },
    };
    app._showToast = (message, type) => toasts.push({ message, type });
    app._showView = view => events.push(`view:${view}`);
    app._showSettingsScreen = screen => events.push(`screen:${screen}`);
    app._updateSettingsCards = () => {};
    app._updateStatus = state => events.push(`status:${state}`);
    app._updateTranslationTypeUI = type => events.push(`translation-type:${type}`);
    for (const [method, mode] of [['_startQwenMode', 'qwen'], ['_startSonioxMode', 'soniox'], ['_startOpenAiMode', 'openai']]) {
        app[method] = async settings => started.push({ mode, settings: structuredClone(settings) });
    }
    return { app, element, document, pills, pendingSaves, started, toasts, chunks, events,
        windowListeners, desktopConfigurations, desktopSnapshots,
        saved: () => ({ ...saved }) };
}

function stubDesktopInitialization(app) {
    app._checkPlatformSupport = async () => {};
    app._bindEvents = () => {};
    app._bindCloseHooks = async () => {};
    app._bindKeyboardShortcuts = () => {};
    app._initReadMode = () => {};
    app._initAudioFileTranslation = () => {};
    app._initAboutTab = () => {};
    app._checkForUpdates = () => {};
}

test('cancelling file startup while live pause is pending never uploads after the pause resolves', async () => {
    const f = fixture();
    f.app._initAudioFileTranslation();
    f.app.isRunning = true;
    const paused = deferred();
    f.app.pause = () => paused.promise;
    const starting = f.app.audioFileUI.onStart({ targetLanguage: 'zh', glossaryDirection: 'none' });
    await nextTurn();
    await f.app.audioFileUI.onCancel();
    paused.resolve(); await starting;
    assert.ok(!f.events.includes('file:start'));
    assert.equal(f.app.audioFileUI.snapshot.message, '已取消启动，音频未上传。');
    assert.equal(f.app._isStartingAudioFile, false);
});

test('a running file task blocks live microphone capture and API startup', async () => {
    const f = fixture();
    f.app.audioFileTranslation = { busy: true };
    await f.app.start();
    assert.equal(f.started.length, 0);
    assert.equal(f.app.isRunning, false);
    assert.match(f.toasts[0].message, /音频文件正在处理/);
});

test('real App.init restores saved Qwen mode before the first settings visit or engine click', async () => {
    const f = fixture({ translation_mode: 'qwen' });
    stubDesktopInitialization(f.app);
    await f.app.init();
    assert.equal(f.element('live-lang').textContent, '中文 ↔ 英语');
    assert.equal(f.pills.find(button => button.dataset.engineClass === 'qwen').classList.contains('active'), true);
    assert.equal(f.pills.find(button => button.dataset.engineClass === 'standard').classList.contains('active'), false);
    for (const id of ['select-audio-source', 'section-audio-source', 'section-languages', 'btn-tts']) {
        assert.equal(f.element(id).style.display, 'none', `${id} must be hidden for the saved Qwen mode`);
    }
    assert.equal(f.element('section-qwen-options').style.display, '');
    assert.equal(f.app.qwenSettingsUI.settings.qwen_workspace_id, configured.qwen_workspace_id);
    assert.equal(f.pendingSaves.length, 0, 'restoring the UI must not rewrite settings');
    assert.equal(f.element('engine-picker').style.display, 'none');
    assert.equal(f.started.length, 0, 'restoring the UI must not start a paid session');
});

test('real App.init keeps legacy controls available when the saved engine is Soniox', async () => {
    const f = fixture();
    stubDesktopInitialization(f.app);
    await f.app.init();
    assert.equal(f.pills.find(button => button.dataset.engineClass === 'standard').classList.contains('active'), true);
    assert.equal(f.element('select-audio-source').style.display, '');
    assert.equal(f.element('section-languages').style.display, '');
    assert.equal(f.element('btn-tts').style.display, '');
    assert.equal(f.element('section-qwen-options').style.display, 'none');
    assert.equal(f.pendingSaves.length, 0);
    assert.equal(f.element('engine-picker').style.display, 'none');
});

const unconfigured = {
    translation_mode: 'soniox', engine_selection_completed: false,
    soniox_api_key: '', openai_api_key: '', qwen_api_key: '', qwen_workspace_id: '',
};

test('only a new unconfigured install shows engine onboarding', async () => {
    const f = fixture(unconfigured);
    stubDesktopInitialization(f.app);
    await f.app.init();
    assert.equal(f.element('engine-picker').style.display, '');
    assert.equal(f.pendingSaves.length, 0);
    assert.equal(f.started.length, 0);
});

test('choosing an engine persists onboarding completion and skips it on the next launch without a key', async () => {
    const f = fixture(unconfigured);
    f.app._maybeShowEnginePicker();
    const switching = f.app._selectEngineClass('standard');
    assert.equal(f.element('engine-picker').style.display, '', 'keep onboarding visible until its choice is saved');
    assert.deepEqual(f.pendingSaves[0].patch, { translation_mode: 'soniox', engine_selection_completed: true });
    f.pendingSaves[0].resolve();
    await switching;
    assert.equal(f.element('engine-picker').style.display, 'none');
    const restarted = fixture(f.saved());
    stubDesktopInitialization(restarted.app);
    await restarted.app.init();
    assert.equal(restarted.element('engine-picker').style.display, 'none');
    assert.equal(restarted.pendingSaves.length, 0);
    await restarted.app.start();
    assert.equal(restarted.started.length, 0, 'remembering a choice does not bypass missing-key validation');
    assert.match(restarted.toasts.at(-1).message, /Soniox API/);
});

test('legacy engine configuration skips onboarding without rewriting stored settings', async () => {
    for (const previous of [
        { translation_mode: 'qwen' },
        { translation_mode: 'openai' },
        { translation_mode: 'local' },
        { soniox_api_key: 'existing-key' },
        { qwen_workspace_id: 'existing-workspace' },
    ]) {
        const f = fixture({ ...unconfigured, engine_selection_completed: undefined, ...previous });
        stubDesktopInitialization(f.app);
        await f.app.init();
        assert.equal(f.element('engine-picker').style.display, 'none', JSON.stringify(previous));
        assert.equal(f.pendingSaves.length, 0);
    }
});

test('failed first engine selection keeps onboarding visible and does not remember an unsaved choice', async () => {
    const f = fixture(unconfigured);
    f.app._maybeShowEnginePicker();
    const switching = f.app._selectEngineClass('qwen');
    f.pendingSaves[0].reject(new Error('disk full'));
    assert.equal(await switching, false);
    assert.equal(f.element('engine-picker').style.display, '');
    assert.equal(f.saved().engine_selection_completed, false);
    assert.equal(f.saved().translation_mode, 'soniox');
    assert.match(f.toasts.at(-1).message, /无法保存引擎设置.*disk full/);
    const restarted = fixture(f.saved());
    restarted.app._maybeShowEnginePicker();
    assert.equal(restarted.element('engine-picker').style.display, '');
});

test('leaving settings cancels an in-flight glossary read before it can reopen the preview or replace hidden fields', async () => {
    const f = fixture({ translation_mode: 'qwen' });
    delete f.app._showView; // Exercise the real navigation method and real importer together.
    f.app.qwenSettingsUI = new RealQwenSettingsUI({ document: f.document,
        invoke: async () => assert.fail('navigation must not request audio or save settings') });
    f.app.qwenSettingsUI.apply({ qwen_glossary_outbound: { 原有: 'Original' }, qwen_glossary_inbound: { Original: '原有' } });
    f.element('settings-view').classList.toggle('active', true);
    const reading = deferred();
    const loading = f.app.qwenSettingsUI.glossaryImporter.loadFile({
        name: 'slow.txt', size: 32, arrayBuffer: () => reading.promise,
    }, 'outbound');
    assert.equal(f.element('qwen-glossary-import-status').textContent, '正在读取词表…');
    f.app._showView('overlay');
    assert.equal(f.element('settings-view').classList.contains('active'), false);
    assert.equal(f.element('overlay-view').classList.contains('active'), true);
    reading.resolve(new TextEncoder().encode('迟到词 = Late result').buffer);
    await loading;
    assert.equal(f.element('qwen-import-dialog').open, false);
    assert.equal(f.element('qwen-import-dialog').modalOpens, 0);
    assert.equal(f.app.qwenSettingsUI.glossaryImporter.pending, null);
    assert.equal(f.element('qwen-glossary-import-status').textContent, '');
    assert.equal(f.element('input-qwen-glossary-outbound').value, '原有 = Original');
    assert.equal(f.element('input-qwen-glossary-inbound').value, 'Original = 原有');
    assert.equal(f.pendingSaves.length, 0);
});

test('rapid engine clicks cannot queue competing saves and controls unlock after persistence', async () => {
    const f = fixture();
    const switching = f.app._selectEngineClass('qwen');
    assert.equal(f.element('btn-start').disabled, true);
    assert.ok(f.pills.every(button => button.disabled));
    assert.equal(f.app._selectEngineClass('standard'), undefined);
    assert.equal(f.pendingSaves.length, 1);
    assert.equal(f.saved().translation_mode, 'soniox');
    assert.equal(f.element('select-translation-mode').value, 'soniox');
    f.pendingSaves[0].resolve();
    assert.equal(await switching, true);
    assert.equal(f.saved().translation_mode, 'qwen');
    assert.equal(f.element('select-translation-mode').value, 'qwen');
    assert.equal(f.element('btn-start').disabled, false);
    assert.ok(f.pills.every(button => !button.disabled));

    const back = f.app._selectEngineClass('standard');
    f.pendingSaves[1].resolve();
    await back;
    assert.equal(f.saved().translation_mode, 'soniox');
});

test('starting during an engine save waits and launches only the newly persisted engine', async () => {
    const f = fixture();
    const switching = f.app._selectEngineClass('qwen');
    const starting = f.app.start();
    assert.equal(f.started.length, 0);
    assert.equal(f.chunks.length, 0);
    assert.equal(f.app.isRunning, false);
    f.pendingSaves[0].resolve();
    await Promise.all([switching, starting]);
    assert.deepEqual(f.started.map(call => call.mode), ['qwen']);
    assert.equal(f.started[0].settings.translation_mode, 'qwen');
    assert.deepEqual(f.chunks, [{ engine: 'qwen', sourceLang: 'en', targetLang: 'zh' }]);
    assert.ok(f.pills.every(button => button.disabled), 'running engine remains locked');
});

test('failed engine persistence restores the selected mode, reports the error and cancels a waiting start', async () => {
    const f = fixture();
    const switching = f.app._selectEngineClass('qwen');
    const starting = f.app.start();
    f.pendingSaves[0].reject(new Error('disk full'));
    assert.equal(await switching, false);
    await starting;
    assert.equal(f.saved().translation_mode, 'soniox');
    assert.equal(f.element('select-translation-mode').value, 'soniox');
    assert.equal(f.started.length, 0);
    assert.equal(f.chunks.length, 0);
    assert.equal(f.app.isRunning, false);
    assert.equal(f.element('btn-start').disabled, false);
    assert.ok(f.pills.every(button => !button.disabled));
    assert.match(f.toasts[0].message, /无法保存引擎设置.*disk full/);
    assert.equal(f.toasts[0].type, 'error');
    assert.equal(f.element('section-qwen-options').style.display, 'none');
});

test('Qwen round-trip preserves legacy language choices and two-way mode while toggling dedicated controls', async () => {
    const f = fixture();
    const sourceOptions = f.element('select-source-lang').innerHTML;
    const targetOptions = f.element('select-target-lang').innerHTML;
    const qwen = f.app._selectEngineClass('qwen');
    f.pendingSaves[0].resolve();
    await qwen;
    assert.equal(f.element('section-languages').style.display, 'none');
    assert.equal(f.element('section-audio-source').style.display, 'none');
    assert.equal(f.element('select-audio-source').style.display, 'none');
    assert.equal(f.element('section-qwen-options').style.display, '');
    assert.equal(f.element('select-translation-type').value, 'two_way');
    assert.equal(f.element('select-source-lang').innerHTML, sourceOptions);
    assert.equal(f.element('select-target-lang').innerHTML, targetOptions);
    const back = f.app._selectEngineClass('standard');
    f.pendingSaves[1].resolve();
    await back;
    assert.equal(f.element('select-source-lang').value, 'tl');
    assert.equal(f.element('select-target-lang').value, 'cy');
    assert.equal(f.element('select-translation-type').value, 'two_way');
    assert.equal(f.saved().translation_type, 'two_way');
    assert.equal(f.element('section-languages').style.display, '');
    assert.equal(f.element('section-audio-source').style.display, '');
    assert.equal(f.element('select-audio-source').style.display, '');
    assert.equal(f.element('section-qwen-options').style.display, 'none');
});

test('Qwen pause lets its controller drain capture before clearing or persisting subtitles', async () => {
    const f = fixture();
    const stopped = deferred();
    f.app.translationMode = 'qwen';
    f.app.isRunning = true;
    f.app.qwenCall = { stop: () => { f.events.push('qwen:stop'); return stopped.promise; } };
    const pausing = f.app.pause();
    assert.deepEqual(f.events, ['qwen:stop']);
    assert.equal(f.element('btn-start').disabled, true);
    stopped.resolve();
    await pausing;
    assert.ok(!f.events.includes('invoke:stop_capture'), 'legacy stop would deliver a premature native stop marker');
    assert.ok(f.events.indexOf('qwen:stop') < f.events.indexOf('transcript:clear-provisional'));
    assert.ok(f.events.indexOf('qwen:stop') < f.events.indexOf('session:persist'));
    assert.equal(f.app.isRunning, false);
    assert.equal(f.element('btn-start').disabled, false);
});

test('saving a running Qwen configuration waits for pause and reports a failed settings write without leaving the form', async () => {
    const f = fixture();
    const paused = deferred();
    f.app.isRunning = true;
    f.app.translationMode = 'qwen';
    f.element('select-translation-mode').value = 'qwen';
    f.app.pause = () => { f.events.push('qwen:pause'); return paused.promise; };
    const saving = f.app._saveSettingsFromForm();
    assert.deepEqual(f.events, ['qwen:pause']);
    assert.equal(f.pendingSaves.length, 0);
    paused.resolve();
    await nextTurn(); // Drain the cross-VM promise adoption before observing the write.
    assert.equal(f.pendingSaves.length, 1);
    assert.equal(f.pendingSaves[0].patch.translation_mode, 'qwen');
    assert.equal(f.pendingSaves[0].patch.translation_type, 'two_way');
    assert.equal(f.pendingSaves[0].patch.source_language, 'tl');
    assert.equal(f.pendingSaves[0].patch.target_language, 'cy');
    f.pendingSaves[0].reject(new Error('disk full'));
    await saving;
    assert.ok(!f.events.includes('view:overlay'));
    assert.equal(f.toasts.length, 1);
    assert.equal(f.toasts[0].type, 'error');
    assert.match(f.toasts[0].message, /保存失败.*disk full/);
});

test('editing a managed live call pins its physical devices even after the system default becomes virtual', async () => {
    const f = fixture({ translation_mode: 'qwen', qwen_manage_system_devices: true,
        qwen_microphone_device: '', qwen_system_device: '' });
    f.app.isRunning = true;
    f.app.qwenCall = { run: { routeId: 'active-route', closing: false, settings: {
        ...f.saved(), qwen_microphone_device: 'Physical mic', qwen_system_device: 'Headphones',
    } } };
    f.app.qwenSettingsUI = new RealQwenSettingsUI({ document: f.document, invoke: async () => ({
        inputs: [
            { id: 'Physical mic', name: 'Physical mic', is_default: false },
            { id: 'virtual-output', name: 'BlackHole 2ch', is_default: true },
        ],
        outputs: [
            { id: 'Headphones', name: 'Headphones', is_default: true },
            { id: 'virtual-output', name: 'BlackHole 2ch', is_default: false },
        ],
        supports_system_device_selection: false,
    }) });
    f.app._refreshKeyStatus = () => {};
    f.app._updateTTSProviderUI = () => {};
    f.app._populateSettingsForm();
    await f.app.qwenSettingsUI.refreshDevices();
    assert.equal(f.element('select-qwen-microphone').value, 'Physical mic');
    assert.equal(f.element('select-qwen-system-device').value, 'Headphones');
    assert.equal(f.saved().qwen_microphone_device, '', 'opening a form does not persist changes');
    f.element('input-qwen-workspace').value = 'new-workspace';
    f.app.pause = async () => { f.events.push('qwen:pause'); };
    const saving = f.app._saveSettingsFromForm();
    await nextTurn();
    assert.ok(f.events.includes('qwen:pause'), 'validation accepts the pinned physical route');
    assert.equal(f.pendingSaves.length, 1);
    assert.equal(f.pendingSaves[0].patch.qwen_microphone_device, 'Physical mic');
    assert.equal(f.pendingSaves[0].patch.qwen_system_device, 'Headphones');
    f.pendingSaves[0].resolve();
    await saving;
    assert.equal(f.saved().qwen_microphone_device, 'Physical mic');
});

function settingsForm(initial, { fileOnly = false } = {}) {
    const f = fixture(initial);
    f.app._fileSettings = fileOnly;
    f.app.qwenSettingsUI = new RealQwenSettingsUI({
        document: f.document,
        invoke: async command => {
            f.events.push(command);
            return { inputs: [], outputs: [] };
        },
    });
    f.app._refreshKeyStatus = () => {};
    f.app._updateTTSProviderUI = () => {};
    f.app.pause = async () => f.events.push('pause');
    f.app._populateSettingsForm();
    return f;
}

test('saving a display edit preserves legacy values, ignores missing call devices and keeps recording', async () => {
    const f = settingsForm({
        translation_mode: 'qwen', qwen_output_device: '', qwen_workspace_id: '',
        qwen_glossary_inbound: { 'A=B': '旧词条' }, font_size: 16, overlay_opacity: 0.856,
        local_tts_speed: 1.6, microsoft_v2_voice: 'custom', tts_speed: 1.75, tts_enabled: true,
    });
    f.app.isRunning = true;
    f.element('range-font-size').value = '22';
    f.element('select-microsoft-voice').value = 'late-catalog-choice';
    const saving = f.app._saveSettingsFromForm();
    assert.deepEqual(f.pendingSaves[0].patch, { font_size: 22 });
    assert.ok(!f.events.includes('pause'));
    f.pendingSaves[0].resolve();
    await saving;
    assert.equal(f.saved().local_tts_speed, 1.6);
    assert.equal(f.saved().microsoft_v2_voice, 'custom');
    assert.equal(f.saved().tts_speed, 1.75);
    assert.equal(f.saved().tts_enabled, true);
    assert.deepEqual(f.saved().qwen_glossary_inbound, { 'A=B': '旧词条' });
});

test('saving an untouched form does not pause, write settings or mark onboarding complete', async () => {
    const f = settingsForm({ translation_mode: 'qwen', qwen_output_device: '', engine_selection_completed: false });
    f.app.isRunning = true;
    await f.app._saveSettingsFromForm();
    assert.equal(f.pendingSaves.length, 0);
    assert.ok(!f.events.includes('pause'));
    assert.ok(f.events.includes('view:overlay'));
    assert.equal(f.saved().engine_selection_completed, false);
});

test('file settings save just Qwen credentials and terms without touching the live engine or devices', async () => {
    const f = settingsForm({ translation_mode: 'soniox', qwen_output_device: '', qwen_duplex_enabled: true },
        { fileOnly: true });
    f.app._initAudioFileTranslation();
    const showView = f.app._showView;
    f.app._showView = (view, origin) => assert.deepEqual([view, origin], ['settings', 'audio-file']);
    f.app.audioFileUI.onOpenSettings();
    f.app._showView = showView;
    f.app.qwenSettingsUI.setVisible(true, { fileOnly: true });
    assert.ok(!f.events.includes('list_audio_devices'));
    f.element('input-qwen-key').value = '  new-test-key  ';
    f.element('input-qwen-workspace').value = 'new-space';
    f.element('select-qwen-region').value = 'ap-southeast-1';
    f.element('input-qwen-glossary-outbound').value = '术语 = term';
    f.element('input-qwen-glossary-inbound').value = 'Term = 译词';
    f.element('select-qwen-microphone').value = 'hidden-device';
    f.element('check-qwen-duplex').checked = false;
    f.element('range-font-size').value = '66';
    const saving = f.app._saveSettingsFromForm();
    assert.deepEqual(f.pendingSaves[0].patch, {
        qwen_api_key: 'new-test-key', qwen_workspace_id: 'new-space', qwen_region: 'ap-southeast-1',
        qwen_glossary_outbound: { '术语': 'term' }, qwen_glossary_inbound: { Term: '译词' },
    });
    f.pendingSaves[0].resolve();
    await saving;
    assert.equal(f.saved().translation_mode, 'soniox');
    assert.equal(f.saved().qwen_duplex_enabled, true);
    assert.ok(!f.events.includes('pause'));
});

test('file settings reject malformed workspace IDs and glossary rows without closing the form', async () => {
    const f = settingsForm({ qwen_output_device: '' }, { fileOnly: true });
    f.element('input-qwen-workspace').value = 'invalid/id';
    await f.app._saveSettingsFromForm();
    assert.match(f.toasts.at(-1).message, /业务空间/);
    f.element('input-qwen-workspace').value = 'valid-id';
    f.element('input-qwen-glossary-inbound').value = 'missing translation';
    await f.app._saveSettingsFromForm();
    assert.match(f.toasts.at(-1).message, /第 1 行/);
    assert.equal(f.pendingSaves.length, 0);
    assert.ok(!f.events.includes('view:overlay'));
    assert.equal(f.element('settings-view').inert, false);
});

test('a pending form save blocks duplicate commits and unlocks the same draft after a write failure', async () => {
    const f = settingsForm({ font_size: 16 });
    f.element('range-font-size').value = '21';
    const saving = f.app._saveSettingsFromForm();
    assert.equal(f.element('btn-save-settings').disabled, true);
    assert.equal(f.element('settings-view').inert, true);
    await f.app._saveSettingsFromForm();
    assert.equal(f.pendingSaves.length, 1);
    f.pendingSaves[0].reject(new Error('disk full'));
    await saving;
    assert.ok(!f.events.includes('view:overlay'));
    assert.equal(f.element('btn-save-settings').disabled, false);
    assert.equal(f.element('settings-view').inert, false);
    const retry = f.app._saveSettingsFromForm();
    assert.deepEqual(f.pendingSaves[1].patch, { font_size: 21 });
    f.pendingSaves[1].resolve();
    await retry;
    assert.equal(f.saved().font_size, 21);
    assert.ok(f.events.includes('view:overlay'));
});

test('opening settings without an active managed route preserves default device choices', () => {
    for (const run of [null, { routeId: null }, { routeId: 'stopping-route', closing: true },
        { routeId: 'manual-route', settings: { qwen_manage_system_devices: false } }]) {
        const f = fixture({ translation_mode: 'qwen', qwen_microphone_device: '', qwen_system_device: '' });
        f.app.qwenCall = { run };
        let applied;
        f.app.qwenSettingsUI.apply = settings => { applied = settings; };
        f.app._refreshKeyStatus = () => {};
        f.app._updateTTSProviderUI = () => {};
        f.app._populateSettingsForm();
        assert.equal(applied.qwen_microphone_device, '');
        assert.equal(applied.qwen_system_device, '');
        assert.equal(f.pendingSaves.length, 0);
    }
});


test('live bilingual preference saves only display content without pausing a running call', async () => {
    const f = fixture({ show_original: true });
    f.app.isRunning = true;
    f.app.pause = () => { throw new Error('display-only change must not pause capture'); };
    const configurations = [];
    f.app.transcriptUI.configure = settings => configurations.push(settings);
    const save = f.app._setShowOriginal(false);
    assert.deepEqual(f.pendingSaves[0].patch, { show_original: false });
    assert.equal(f.element('btn-bilingual-subtitles').disabled, true);
    f.pendingSaves[0].resolve();
    await save;
    assert.equal(f.saved().show_original, false);
    assert.equal(f.element('check-show-original').checked, false);
    assert.equal(f.element('btn-bilingual-subtitles')['aria-pressed'], 'false');
    assert.equal(f.element('btn-bilingual-subtitles').disabled, false);
    assert.equal(configurations.at(-1).showOriginal, false);
    assert.equal(f.app.isRunning, true);
});

test('failed bilingual preference save restores the previous control state', async () => {
    const f = fixture({ show_original: true });
    f.app.transcriptUI.configure = () => {};
    f.element('check-show-original').checked = false;
    const save = f.app._setShowOriginal(false);
    f.pendingSaves[0].reject(new Error('disk full'));
    await save;
    assert.equal(f.saved().show_original, true);
    assert.equal(f.element('check-show-original').checked, true);
    assert.equal(f.element('btn-bilingual-subtitles').disabled, false);
    assert.match(f.toasts.at(-1).message, /字幕设置保存失败.*disk full/);
});

test('display-only notification preserves narration and does not reconfigure audio routing', () => {
    const f = fixture({ show_original: true });
    f.app._appliedSettings = f.saved();
    f.app.ttsEnabled = true;
    f.app.transcriptUI.configure = () => {};
    f.app._updateSourceButtons = () => { throw new Error('must not reconfigure audio'); };
    f.app._updateTTSButton = () => { throw new Error('must not reset narration'); };
    f.app._applySettings({ ...f.saved(), show_original: false });
    assert.equal(f.app.ttsEnabled, true);
    assert.equal(f.element('check-show-original').checked, false);
});

test('desktop subtitle preferences preserve a running call, narration, and capture routing', async () => {
    const f = fixture({ desktop_subtitle_enabled: false, desktop_subtitle_content: 'both', desktop_subtitle_speaker: 'self' });
    await f.app._initDesktopSubtitles();
    f.app._appliedSettings = f.saved();
    f.app.isRunning = true;
    f.app.ttsEnabled = true;
    f.app.transcriptUI.configure = () => {};
    f.app.pause = () => { throw new Error('display preferences must not pause the call'); };
    f.app._updateSourceButtons = () => { throw new Error('display preferences must not reset capture'); };
    f.app._updateTTSButton = () => { throw new Error('display preferences must not reset narration'); };
    const settings = { ...f.saved(), desktop_subtitle_enabled: true,
        desktop_subtitle_content: 'translation', desktop_subtitle_speaker: 'peer' };
    f.app._applySettings(settings);
    assert.equal(f.app.isRunning, true);
    assert.equal(f.app.ttsEnabled, true);
    assert.equal(f.element('check-desktop-subtitle').checked, true);
    assert.equal(f.element('select-desktop-subtitle-content').value, 'translation');
    assert.equal(f.element('select-desktop-subtitle-speaker').value, 'peer');
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_enabled, true);
});

test('desktop subtitle preference save failure restores all controls and reports the failure', async () => {
    const f = fixture({ desktop_subtitle_enabled: false, desktop_subtitle_content: 'both', desktop_subtitle_speaker: 'self' });
    await f.app._initDesktopSubtitles();
    f.element('check-desktop-subtitle').checked = true;
    f.element('select-desktop-subtitle-content').value = 'translation';
    f.element('select-desktop-subtitle-speaker').value = 'peer';
    const saving = f.app._setDesktopSubtitleSettings({ desktop_subtitle_enabled: true,
        desktop_subtitle_content: 'translation', desktop_subtitle_speaker: 'peer' });
    assert.equal(f.pendingSaves.length, 1);
    f.pendingSaves[0].reject(new Error('disk full'));
    await saving;
    assert.equal(f.saved().desktop_subtitle_enabled, false);
    assert.equal(f.element('check-desktop-subtitle').checked, false);
    assert.equal(f.element('select-desktop-subtitle-content').value, 'both');
    assert.equal(f.element('select-desktop-subtitle-speaker').value, 'self');
    assert.equal(f.element('btn-desktop-subtitle').disabled, false);
    assert.match(f.toasts.at(-1).message, /字幕.*保存失败.*disk full/);
});

test('closing the native desktop subtitle window persists its disabled state', async () => {
    const f = fixture({ desktop_subtitle_enabled: true, desktop_subtitle_content: 'both', desktop_subtitle_speaker: 'self' });
    await f.app._initDesktopSubtitles();
    const close = f.windowListeners.get('desktop-subtitle-closed');
    assert.equal(typeof close, 'function');
    close({ payload: null });
    await nextTurn();
    assert.deepEqual(f.pendingSaves[0].patch, { desktop_subtitle_enabled: false });
    f.pendingSaves[0].resolve();
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_enabled, false);
    assert.equal(f.element('check-desktop-subtitle').checked, false);
});

test('closing desktop subtitles during another preference save queues the disabled state', async () => {
    const f = fixture({ desktop_subtitle_enabled: true, desktop_subtitle_content: 'both', desktop_subtitle_speaker: 'self' });
    await f.app._initDesktopSubtitles();
    const saving = f.app._setDesktopSubtitleSettings({ desktop_subtitle_content: 'original' });
    f.windowListeners.get('desktop-subtitle-closed')({ payload: null });
    f.pendingSaves[0].resolve();
    await nextTurn();
    assert.equal(f.pendingSaves.length, 2, 'the close must survive a pending display preference write');
    assert.deepEqual(f.pendingSaves[1].patch, { desktop_subtitle_enabled: false });
    f.pendingSaves[1].resolve();
    await saving;
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_enabled, false);
    assert.equal(f.saved().desktop_subtitle_content, 'original');
    assert.equal(f.element('btn-desktop-subtitle').disabled, false);
});

test('desktop subtitles receive independent transcript snapshots with the active capture source', async () => {
    const f = fixture();
    await f.app._initDesktopSubtitles();
    f.app.currentSource = 'microphone';
    const snapshot = { segments: [{ id: 'out:1', direction: 'outbound', original: '你好', translation: 'Hello' }],
        provisionalText: '', sourceProvisionalText: '', provider: 'qwen' };
    assert.equal(typeof f.app.transcriptUI.onChange, 'function');
    f.app.transcriptUI.onChange(snapshot);
    const received = f.desktopSnapshots.at(-1);
    assert.equal(received.audioSource, 'microphone');
    assert.equal(received.provider, 'qwen');
    assert.equal(received.segments[0].translation, 'Hello');
    f.app.transcriptUI.onChange({ ...snapshot, audioSource: 'system' });
    assert.equal(f.desktopSnapshots.at(-1).audioSource, 'system', 'recognition source metadata takes precedence over mutable controls');
});

test('desktop appearance and lock notifications preserve active audio and synchronize display controls', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    f.app._appliedSettings = f.saved();
    f.app.isRunning = true;
    f.app.ttsEnabled = true;
    f.app.transcriptUI.configure = () => {};
    f.app.pause = () => { throw new Error('appearance changes must not pause capture'); };
    f.app._updateSourceButtons = () => { throw new Error('appearance changes must not reset audio routing'); };
    f.app._updateTTSButton = () => { throw new Error('appearance changes must not reset narration'); };
    const changed = {
        desktop_subtitle_opacity: 0.45, desktop_subtitle_font_family: 'serif', desktop_subtitle_font_size: 48,
        desktop_subtitle_font_color: '#aabbcc', desktop_subtitle_font_bold: false,
        desktop_subtitle_font_italic: true, desktop_subtitle_locked: true,
    };
    f.app._applySettings({ ...f.saved(), ...changed });
    assert.equal(f.app.isRunning, true);
    assert.equal(f.app.ttsEnabled, true);
    assert.equal(Number(f.element('range-desktop-subtitle-opacity').value), 45);
    assert.equal(f.element('desktop-subtitle-opacity-value').textContent, '45%');
    assert.equal(f.element('select-desktop-subtitle-font-family').value, 'serif');
    assert.equal(Number(f.element('range-desktop-subtitle-font-size').value), 48);
    assert.match(f.element('desktop-subtitle-font-size-value').textContent, /48/);
    assert.equal(f.element('input-desktop-subtitle-font-color').value, '#aabbcc');
    assert.equal(f.element('check-desktop-subtitle-font-bold').checked, false);
    assert.equal(f.element('check-desktop-subtitle-font-italic').checked, true);
    assert.equal(f.element('check-desktop-subtitle-locked').checked, true);
    const unlock = f.element('btn-desktop-subtitle-lock');
    assert.equal(unlock.disabled, false, 'locked overlay remains unlockable from the main window');
    assert.match(unlock.textContent, /解锁/);
    assert.equal(unlock['aria-pressed'], 'true');
    for (const [key, value] of Object.entries(changed)) assert.equal(f.desktopConfigurations.at(-1)[key], value);
});

test('desktop appearance save failure restores style and lock controls to persisted values', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    const saving = f.app._setDesktopSubtitleSettings({ desktop_subtitle_opacity: 0.4,
        desktop_subtitle_font_family: 'mono', desktop_subtitle_font_size: 56, desktop_subtitle_font_color: '#123456',
        desktop_subtitle_font_bold: false, desktop_subtitle_font_italic: true, desktop_subtitle_locked: true });
    f.pendingSaves[0].reject(new Error('disk full'));
    await saving;
    assert.equal(Number(f.element('range-desktop-subtitle-opacity').value), 100);
    assert.equal(f.element('select-desktop-subtitle-font-family').value, 'system');
    assert.equal(Number(f.element('range-desktop-subtitle-font-size').value), 32);
    assert.equal(f.element('input-desktop-subtitle-font-color').value, '#fff4a8');
    assert.equal(f.element('check-desktop-subtitle-font-bold').checked, true);
    assert.equal(f.element('check-desktop-subtitle-font-italic').checked, false);
    assert.equal(f.element('check-desktop-subtitle-locked').checked, false);
    assert.equal(f.element('btn-desktop-subtitle-lock').disabled, false);
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_locked, false);
    assert.match(f.toasts.at(-1).message, /保存失败.*disk full/);
});

test('native desktop lock event updates the overlay immediately and queues persistence after a style save', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    const lock = f.windowListeners.get('desktop-subtitle-lock-requested');
    assert.equal(typeof lock, 'function');
    const saving = f.app._setDesktopSubtitleSettings({ desktop_subtitle_font_size: 44 });
    lock({ payload: null });
    const lockConfiguration = f.desktopConfigurations.length - 1;
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_locked, true);
    f.pendingSaves[0].resolve();
    await nextTurn();
    assert.equal(f.pendingSaves.length, 2);
    assert.deepEqual(f.pendingSaves[1].patch, { desktop_subtitle_locked: true });
    f.pendingSaves[1].resolve();
    await saving;
    assert.equal(f.saved().desktop_subtitle_locked, true);
    assert.equal(f.saved().desktop_subtitle_font_size, 44);
    assert.equal(f.element('check-desktop-subtitle-locked').checked, true);
    assert.equal(f.element('btn-desktop-subtitle-lock').disabled, false);
    assert.match(f.element('btn-desktop-subtitle-lock').textContent, /解锁/);
    assert.ok(f.desktopConfigurations.slice(lockConfiguration).every(settings => settings.desktop_subtitle_locked),
        'an earlier style save must never temporarily unlock the native window');
});

test('a rejected native lock preference save restores the unlocked overlay and main-window controls', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    f.windowListeners.get('desktop-subtitle-lock-requested')({ payload: null });
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_locked, true);
    assert.deepEqual(f.pendingSaves[0].patch, { desktop_subtitle_locked: true });
    f.pendingSaves[0].reject(new Error('disk full'));
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_locked, false);
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_locked, false);
    assert.equal(f.element('check-desktop-subtitle-locked').checked, false);
    assert.equal(f.element('btn-desktop-subtitle-lock').disabled, false);
    assert.match(f.toasts.at(-1).message, /保存失败.*disk full/);
});

test('desktop sliders preview immediately and committing opacity preserves an uncommitted font-size preview', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    f.app._bindDesktopSubtitleControls();
    f.app._applyDesktopSubtitleDisplay(f.saved());
    const opacity = f.element('range-desktop-subtitle-opacity');
    const fontSize = f.element('range-desktop-subtitle-font-size');
    opacity.value = '55';
    opacity.dispatch('input');
    fontSize.value = '48';
    fontSize.dispatch('input');
    assert.equal(f.pendingSaves.length, 0, 'input previews must not create disk writes');
    assert.equal(f.saved().desktop_subtitle_opacity, 1);
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_opacity, 0.55);
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_font_size, 48);
    opacity.dispatch('change');
    assert.deepEqual(f.pendingSaves[0].patch, { desktop_subtitle_opacity: 0.55 });
    f.pendingSaves[0].resolve();
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_opacity, 0.55);
    assert.equal(f.saved().desktop_subtitle_font_size, 32);
    assert.equal(Number(fontSize.value), 48, 'saving another field must not reset an in-progress preview');
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_font_size, 48);
    fontSize.dispatch('change');
    assert.deepEqual(f.pendingSaves[1].patch, { desktop_subtitle_font_size: 48 });
    f.pendingSaves[1].resolve();
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_font_size, 48);
});

test('desktop controls store four independent text styles and apply grouping and cursor preferences', async () => {
    const f = fixture({ ...desktopAppearance, desktop_subtitle_peer_font_size: 32, font_size: 18 });
    await f.app._initDesktopSubtitles();
    f.app._bindDesktopSubtitleControls();
    f.app._applyDesktopSubtitleDisplay(f.saved());
    const selectStyle = value => {
        const radios = f.document.querySelectorAll('input[name="subtitle-style-target"]');
        for (const radio of radios) radio.checked = radio.value === value;
        const selected = radios.find(radio => radio.checked);
        assert.ok(selected, `missing style selector ${value}`);
        selected.dispatch('change');
    };
    const change = async (id, input, key, expected) => {
        assert.ok(html.includes(`id="${id}"`), `missing control ${id}`);
        const control = f.element(id);
        if (control.type === 'checkbox') control.checked = input;
        else control.value = input;
        if (control.type === 'range' || control.type === 'color') {
            control.dispatch('input');
            assert.equal(f.desktopConfigurations.at(-1)[key], expected);
        }
        control.dispatch('change');
        assert.deepEqual(f.pendingSaves.at(-1).patch, { [key]: expected });
        f.pendingSaves.at(-1).resolve();
        await nextTurn();
        assert.equal(f.saved()[key], expected);
    };
    selectStyle('peer');
    await change('range-desktop-subtitle-font-size', '44', 'desktop_subtitle_peer_font_size', 44);
    await change('select-desktop-subtitle-font-family', 'mono', 'desktop_subtitle_peer_font_family', 'mono');
    await change('input-desktop-subtitle-font-color', '#abcdef', 'desktop_subtitle_peer_font_color', '#abcdef');
    await change('select-desktop-subtitle-align', 'left', 'desktop_subtitle_peer_align', 'left');
    await change('check-desktop-subtitle-font-bold', false, 'desktop_subtitle_peer_font_bold', false);
    await change('check-desktop-subtitle-font-italic', true, 'desktop_subtitle_peer_font_italic', true);
    selectStyle('self');
    await change('select-desktop-subtitle-align', 'right', 'desktop_subtitle_align', 'right');
    selectStyle('peerTranslation');
    await change('check-desktop-subtitle-font-shadow', false, 'desktop_subtitle_peer_translation_font_shadow', false);
    selectStyle('selfTranslation');
    assert.equal(f.element('check-desktop-subtitle-font-shadow').checked, true);
    await change('range-desktop-subtitle-font-size', '24', 'desktop_subtitle_translation_font_size', 24);
    assert.equal(f.element('desktop-subtitle-font-size-value').textContent, '24px');
    await change('range-desktop-subtitle-max-turns', '4', 'desktop_subtitle_max_turns', 4);
    await change('select-desktop-subtitle-grouping', 'viewer', 'desktop_subtitle_grouping', 'viewer');
    assert.match(f.element('desktop-subtitle-grouping-hint').textContent, /我的原文和对方的译文/);
    assert.equal(f.element('desktop-subtitle-radius-field').disabled, true);
    await change('check-desktop-subtitle-cursor-reveal', true, 'desktop_subtitle_cursor_reveal', true);
    assert.equal(f.element('desktop-subtitle-radius-field').disabled, false);
    await change('range-desktop-subtitle-cursor-radius', '130', 'desktop_subtitle_cursor_radius', 130);
    assert.equal(f.element('desktop-subtitle-cursor-radius-value').textContent, '130px');
    assert.equal(f.element('desktop-subtitle-max-turns-value').textContent, '4 轮');
    selectStyle('peerTranslation');
    assert.equal(f.element('check-desktop-subtitle-font-shadow').checked, false);
    selectStyle('peer');
    assert.equal(f.element('desktop-subtitle-font-size-value').textContent, '44px');
    selectStyle('self');
    assert.equal(f.element('desktop-subtitle-font-size-value').textContent, '32px');
    assert.equal(f.saved().desktop_subtitle_font_color, '#fff4a8');
    assert.equal(f.saved().font_size, 18);
});

test('desktop color preview rolls back after a rejected change save and permits a later retry', async () => {
    const f = fixture(desktopAppearance);
    await f.app._initDesktopSubtitles();
    f.app._bindDesktopSubtitleControls();
    f.app._applyDesktopSubtitleDisplay(f.saved());
    const color = f.element('input-desktop-subtitle-font-color');
    color.value = '#123456';
    color.dispatch('input');
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_font_color, '#123456');
    assert.equal(f.pendingSaves.length, 0);
    color.dispatch('change');
    f.pendingSaves[0].reject(new Error('disk full'));
    await nextTurn();
    assert.equal(color.value, '#fff4a8');
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_font_color, '#fff4a8');
    assert.equal(color.disabled, false);
    color.value = '#654321';
    color.dispatch('change');
    f.pendingSaves[1].resolve();
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_font_color, '#654321');
});

test('the main-window lock menu can unlock a click-through desktop subtitle window', async () => {
    const f = fixture({ ...desktopAppearance, desktop_subtitle_locked: true });
    await f.app._initDesktopSubtitles();
    f.app._bindDesktopSubtitleControls();
    f.app._applyDesktopSubtitleDisplay(f.saved());
    const unlock = f.element('btn-desktop-subtitle-lock');
    assert.equal(unlock.disabled, false);
    assert.match(unlock.textContent, /解锁/);
    unlock.dispatch('click');
    assert.deepEqual(f.pendingSaves[0].patch, { desktop_subtitle_locked: false });
    f.pendingSaves[0].resolve();
    await nextTurn();
    assert.equal(f.saved().desktop_subtitle_locked, false);
    assert.equal(f.element('check-desktop-subtitle-locked').checked, false);
    assert.equal(f.desktopConfigurations.at(-1).desktop_subtitle_locked, false);
    assert.equal(unlock.disabled, false);
});

test('live readiness uses the same checks as Start and avoids invalid engine sessions', async () => {
    for (const [settings, reason] of [
        [{ soniox_api_key: '' }, /Soniox API/],
        [{ translation_mode: 'qwen', qwen_output_device: '' }, /虚拟设备/],
        [{ translation_mode: 'openai', target_language: 'cy' }, /不支持/],
    ]) {
        const f = fixture(settings);
        f.app._updateEmptyState();
        assert.equal(f.element('status-text').textContent, '待配置');
        assert.match(f.element('empty-hint').textContent, reason);
        await f.app.start();
        assert.equal(f.toasts.at(-1).message, f.element('empty-hint').textContent);
        assert.ok(f.events.includes('view:settings'));
        assert.equal(f.chunks.length, 0);
    }
});

test('viewing an OpenAI draft keeps inactive Soniox direction and unsupported language choices', () => {
    const f = fixture();
    f.app._updateModeUI('openai');
    assert.equal(f.element('select-translation-type').disabled, true);
    assert.equal(f.element('select-translation-type').value, 'two_way');
    assert.equal(f.element('select-target-lang').value, 'cy');
    f.app._updateModeUI('soniox');
    assert.equal(f.element('select-translation-type').disabled, false);
    assert.equal(f.element('select-translation-type').value, 'two_way');
    assert.equal(f.element('select-target-lang').value, 'cy');
    assert.equal(f.pendingSaves.length, 0);
});

test('source changes serialize capture, roll back on write failure and respect navigation', async () => {
    for (const result of ['failed', 'navigated', 'saved']) {
        const f = fixture();
        f.app.isRunning = true;
        f.app.pause = async () => { f.app.isRunning = false; };
        const change = f.app._setSource('microphone');
        await nextTurn();
        assert.equal(f.element('select-audio-source').disabled, true);
        await f.app._toggleLive();
        await f.app._setSource('both');
        assert.equal(f.started.length, 0);
        assert.equal(f.pendingSaves.length, 1);
        if (result === 'navigated') f.app._navigationVersion++;
        if (result === 'failed') f.pendingSaves[0].reject(new Error('storage unavailable'));
        else f.pendingSaves[0].resolve();
        await change;
        assert.equal(f.element('select-audio-source').disabled, false);
        assert.equal(f.element('select-audio-source').value, result === 'failed' ? 'system' : 'microphone');
        assert.equal(f.started.length, result === 'saved' ? 1 : 0);
    }
});
