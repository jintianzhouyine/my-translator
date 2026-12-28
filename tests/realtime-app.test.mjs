import { ENGINES, liveDirection, OPENAI_TARGETS, LOCAL_SOURCES } from '../src/js/live-workspace.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as nextTurn } from 'node:timers/promises';
import vm from 'node:vm';
import { OpenAiRealtimeClient as RealOpenAiRealtimeClient } from '../src/js/openai-realtime-client.js';
import { QwenCallController, validateQwenCall } from '../src/js/qwen-call.js';
import { DiagnosticLogger } from '../src/js/diagnostics.js';
import { isTerminalRealtimeError } from '../src/js/realtime-recovery.js';

const source = readFileSync(new URL('../src/js/app.js', import.meta.url), 'utf8');
const appClass = `${source.slice(source.indexOf('class App {'), source.lastIndexOf('// Initialize on DOM ready'))}\nApp;`
    .replace("await import('./openai-realtime-client.js')", 'await Promise.resolve({ OpenAiRealtimeClient: InjectedOpenAiClient })')
    .replace("await import('./openai-audio-output-queue.js')", 'await Promise.resolve({ OpenAiAudioOutputQueue: InjectedOutputQueue })')
    .replace("import('./qwen-realtime-client.js')", 'Promise.resolve({ QwenRealtimeClient: InjectedQwenClient })')
    .replace("import('./qwen-call.js')", 'Promise.resolve({ QwenCallController: InjectedQwenController })');

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

function fixture({ diagnostics = false } = {}) {
    let now = 100_000, nextTimer = 0;
    const timers = new Map();
    function schedule(fn, delay) {
        const id = ++nextTimer;
        timers.set(id, { fn, at: now + delay });
        return id;
    }
    const starts = [], clients = [], captures = [], captureErrors = [], commands = [], toasts = [], statuses = [], segments = [], diagnosticEntries = [];
    const chunks = [];
    const qwenClients = [];
    let duplexCapture;
    const sessionStore = {
        beginChunk(settings) { chunks.push(structuredClone(settings)); },
        addSegment(source, target) { segments.push([source, target]); },
        endChunk() {}, async persist() { return 'skipped'; },
        isEmpty: () => segments.length === 0, init() { chunks.length = 0; },
    };
    let nativeStart = async () => {};
    let captureRunning = false;
    const elements = new Map();
    const makeElement = () => ({ textContent: '', disabled: false, style: {}, handlers: {},
        classList: { add() {}, remove() {}, toggle() {} }, addEventListener(event, listener) { this.handlers[event] = listener; },
        remove() {},
    });
    const element = id => {
        if (!elements.has(id)) elements.set(id, makeElement());
        return elements.get(id);
    };
    let activity = 'live';
    let settingsVisible = false;
    element('settings-view').classList.toggle = (name, active) => {
        if (name === 'active') settingsVisible = active;
    };
    const document = { ...makeElement(), getElementById: element, createElement: makeElement,
        querySelector: selector => selector === '#settings-view.active' && settingsVisible ? element('settings-view') : null,
        body: { appendChild() {} } };
    class Channel {}
    async function invoke(command, args) {
        commands.push(command);
        if (command === 'write_diagnostic_event') diagnosticEntries.push(structuredClone(args.entry));
        if (command === 'get_diagnostic_log_info') return { directory: '/test/app-data/logs', retentionDays: 7 };
        if (command === 'openai_realtime_start') {
            const start = { channel: args.onEvent, id: starts.length + 1 };
            starts.push(start);
            return start.id;
        }
        if (command === 'start_capture') {
            assert.ok(args.channel instanceof Channel, 'start_capture requires an audio channel');
            assert.ok(args.onError instanceof Channel, 'start_capture requires an error channel');
            captures.push(args.channel); captureErrors.push(args.onError);
            await nativeStart(); captureRunning = true;
        }
        if (command === 'stop_capture') captureRunning = false;
        if (command === 'start_duplex_capture') duplexCapture = args.onAudio;
        if (command === 'stop_duplex_capture') duplexCapture?.onmessage({ type: 'stopped' });
        if (command === 'start_translation_output') return 17;
        if (command === 'check_mlx_setup') return JSON.stringify({ ready: true });
    }
    class OpenAiRealtimeClient extends RealOpenAiRealtimeClient {
        constructor() {
            super({ invoke, Channel,
                setTimeout: schedule,
                clearTimeout(id) { timers.delete(id); },
            });
            clients.push(this);
        }
    }
    const settings = { translation_mode: 'openai', openai_api_key: 'test-key', source_language: 'en', target_language: 'zh' };
    const App = vm.runInNewContext(appClass, {
        ENGINES, liveDirection, OPENAI_TARGETS, LOCAL_SOURCES,
        InjectedOpenAiClient: OpenAiRealtimeClient, InjectedOutputQueue: class { flush() {} close() {} },
        InjectedQwenClient: class {
            constructor() { qwenClients.push(this); }
            async connect() {}
            async disconnect() {}
        },
        InjectedQwenController: QwenCallController, validateQwenCall,
        invoke, Channel, document, isTerminalRealtimeError,
        getCurrentWindow: () => ({}), getActivity: () => activity, window: { __TAURI__: { core: { Channel } } },
        Date: class extends Date { static now() { return now; } },
        console: { log() {}, error() {}, warn() {} },
        sessionStore,
        elevenLabsTTS: { disconnect() {} }, edgeTTSRust: { disconnect() {} }, audioPlayer: { stop() {} },
        settingsManager: { get: () => ({ ...settings }) },
        getAppVersion: async () => '0.0.0-test', PROJECT_URL: 'https://example.test/project',
        PROJECT_ISSUES_URL: 'https://example.test/issues', openProjectUrl: async () => {},
        setLiveBadge() {}, startAutoHideWatch() {}, stopAutoHideWatch() {}, requestAnimationFrame: fn => fn(),
        setTimeout: schedule, clearTimeout: id => timers.delete(id),
    });
    const app = new App();
    app.isRunning = true;
    app.translationMode = 'openai';
    app._startGeneration = 1;
    app._setEnginePillLocked = () => {};
    app._populateSettingsForm = () => {};
    app._showSettingsScreen = () => {};
    app._showToast = (message, kind, details) => {
        toasts.push({ message, kind });
        if (diagnostics) App.prototype._showToast.call(app, message, kind, details);
    };
    app._updateStatus = state => {
        statuses.push(state);
        App.prototype._updateStatus.call(app, state);
    };
    if (diagnostics) app.diagnostics = new DiagnosticLogger({ invoke, context: () => ({
        engine: app.translationMode, source: app.currentSource, generation: app._startGeneration,
    }) });
    app.transcriptUI = { setProvisional() {}, setSourceProvisional() {}, addOriginal() {}, addTranslation() {},
        clearSourceProvisional() {}, clearProvisional() {}, removeStatusMessage() {},
        hasContent: () => segments.length > 0, showListening() {} };
    async function tick(ms) {
        now += ms;
        for (const [id, timer] of [...timers]) {
            if (timer.at <= now && timers.has(id)) { timers.delete(id); timer.fn(); }
        }
        await nextTurn();
    }
    const event = (index, event) => starts[index].channel.onmessage(event);
    async function start() {
        const starting = app._startOpenAiMode(settings, app._startGeneration);
        await nextTurn();
        event(starts.length - 1, { type: 'status', state: 'ready' });
        await starting;
    }
    async function startSession() {
        app.isRunning = false;
        const starting = app.start();
        await nextTurn();
        event(starts.length - 1, { type: 'status', state: 'ready' });
        await starting;
    }
    return {
        app, starts, clients, qwenClients, captures, captureErrors, commands, statuses, toasts,
        segments, chunks, sessionStore, timers, settings, tick, event, start, startSession, diagnosticEntries, element, document,
        setActivity(nextActivity) {
            const previous = activity;
            activity = nextActivity;
            app._onActivityChanged({ activity, previous });
        },
        setNativeStart: fn => { nativeStart = fn; }, captureRunning: () => captureRunning,
    };
}

test('OpenAI fatal error immediately clears running state and releases capture once', async () => {
    const f = fixture(); await f.start();
    f.event(0, { type: 'error', code: 'invalid_api_key', message: 'Invalid API key' });
    assert.equal(f.app.isRunning, false);
    await f.app._pausePromise; await nextTurn();
    assert.equal(f.app.openAiClient, null);
    assert.equal(f.commands.filter(command => command === 'stop_capture').length, 1);
    assert.equal(f.statuses.at(-1), 'error');
    assert.equal(f.timers.size, 0);
});

test('pause during OpenAI startup cannot start capture after a late ready event', async () => {
    const f = fixture();
    const starting = f.app._startOpenAiMode(f.settings, 1);
    await nextTurn();
    const pausing = f.app.pause();
    f.event(0, { type: 'status', state: 'ready' });
    await pausing; await starting;
    assert.equal(f.app.isRunning, false);
    assert.equal(f.captures.length, 0);
    assert.equal(f.app.openAiClient, null);
    assert.equal(f.timers.size, 0);
});

test('pause during module loading does not create a connection', async () => {
    const f = fixture();
    const starting = f.app._startOpenAiMode(f.settings, 1);
    await f.app.pause(); await starting;
    assert.equal(f.starts.length, 0);
    assert.equal(f.captures.length, 0);
});

test('OpenAI transient recovery keeps one capture channel and does not pause the application', async () => {
    const f = fixture(); await f.start();
    f.event(0, { type: 'closed', reason: 'network lost' });
    assert.equal(f.app.isRunning, true);
    assert.equal(f.statuses.at(-1), 'connecting');
    await f.tick(1000);
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn();
    assert.equal(f.starts.length, 2);
    assert.equal(f.clients.length, 1);
    assert.equal(f.captures.length, 1);
    assert.equal(f.app.isRunning, true);
    assert.equal(f.statuses.at(-1), 'connected');
    assert.ok(!f.commands.includes('stop_capture'));
    await f.app.pause();
});

test('old OpenAI callbacks cannot stop or add text to a new mode', async () => {
    const f = fixture(); await f.start();
    const client = f.clients[0];
    const oldAudio = f.captures[0];
    await f.app.pause();
    f.app.translationMode = 'soniox';
    f.app.isRunning = true;
    const beforeStatuses = f.statuses.length, beforeCommands = f.commands.length;
    client.onError('late_error', 'old failure');
    client.onClosed('old close');
    client.onStatusChange('connecting');
    client.onSegment('old source', 'old translation');
    oldAudio.onmessage([1, 2]);
    await nextTurn();
    assert.equal(f.app.isRunning, true);
    assert.equal(f.statuses.length, beforeStatuses);
    assert.equal(f.commands.length, beforeCommands);
    assert.deepEqual(f.segments, []);
});

test('pause cancels retry before a newly selected mode can be affected', async () => {
    const f = fixture(); await f.start();
    f.event(0, { type: 'closed', reason: 'network lost' });
    await f.app.pause();
    f.app.translationMode = 'qwen'; f.app.isRunning = true;
    await f.tick(60000);
    assert.equal(f.starts.length, 1);
    assert.equal(f.captures.length, 1);
    assert.equal(f.app.isRunning, true);
});

test('pause waits for an in-flight capture startup before its final stop', async () => {
    const f = fixture();
    const captureStarted = deferred();
    let nativeCaptureRunning = false;
    f.setNativeStart(async () => { await captureStarted.promise; nativeCaptureRunning = true; });
    const starting = f.app._startOpenAiMode(f.settings, 1);
    await nextTurn();
    f.event(0, { type: 'status', state: 'ready' });
    await nextTurn();
    assert.equal(f.captures.length, 1);
    let pauseFinished = false;
    const pausing = f.app.pause().then(() => { pauseFinished = true; });
    await nextTurn();
    assert.equal(pauseFinished, false, 'pause must not finish before pending native capture startup');
    captureStarted.resolve();
    await starting; await pausing;
    assert.equal(nativeCaptureRunning, true);
    assert.equal(f.captureRunning(), false, 'the late capture must receive a final stop');
});


test('native capture failure clears the running state and stale errors cannot stop a later run', async () => {
    const f = fixture(); await f.start();
    f.captureErrors[0].onmessage('device disconnected');
    assert.equal(f.app.isRunning, false);
    await f.app._pausePromise;
    assert.equal(f.captureRunning(), false);
    assert.match(f.toasts[0].message, /device disconnected/);
    f.app.isRunning = true;
    await f.start();
    f.captureErrors[0].onmessage('late device error');
    assert.equal(f.app.isRunning, true);
    assert.equal(f.captureRunning(), true);
    await f.app.pause();
});

test('one automatic restart waits for cleanup and continues the same session after a capture failure', async () => {
    const f = fixture({ diagnostics: true });
    await f.startSession();
    const sessionStart = f.app.sessionStartTime;
    f.clients[0].onSegment('first', '第一句');
    const saving = deferred();
    f.sessionStore.persist = () => saving.promise;
    f.captureErrors[0].onmessage('device disconnected');
    f.captureErrors[0].onmessage('device disconnected again');
    await f.tick(6000);
    assert.equal(f.app.isRunning, false);
    assert.equal(f.starts.length, 1, 'a new native session must wait for the previous save');
    assert.equal(f.commands.filter(command => command === 'stop_capture').length, 1);

    saving.resolve('skipped');
    await nextTurn();
    await f.tick(2999);
    assert.equal(f.starts.length, 1);
    await f.tick(1);
    assert.equal(f.starts.length, 2);
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn();
    f.clients[1].onSegment('second', '第二句');
    assert.equal(f.app.isRunning, true);
    assert.equal(f.captureRunning(), true);
    assert.equal(f.captures.length, 2);
    assert.equal(f.app.sessionStartTime, sessionStart);
    assert.deepEqual(f.segments, [['first', '第一句'], ['second', '第二句']]);
    assert.deepEqual(f.chunks, Array(2).fill({ engine: 'openai', sourceLang: 'en', targetLang: 'zh' }));
    await f.app.diagnostics.flush();
    const scheduled = f.diagnosticEntries.filter(entry => entry.event === 'retry_scheduled' && entry.reason === 'auto_failure');
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].attempt, 1);
    assert.equal(f.diagnosticEntries.filter(entry => entry.event === 'live_started' && entry.reason === 'auto_failure').length, 1);
    await f.app.pause();
});

test('manual pause during failure cleanup cancels recovery before its timer can be armed', async () => {
    const f = fixture(); await f.startSession();
    const saving = deferred();
    f.sessionStore.persist = () => saving.promise;
    f.captureErrors[0].onmessage('device disconnected');
    const pausing = f.app.pause();
    saving.resolve('skipped');
    await pausing;
    await f.tick(60000);
    assert.equal(f.starts.length, 1);
    assert.equal(f.app.isRunning, false);
    assert.equal(f.captureRunning(), false);
});

test('ending the session while waiting for recovery keeps the microphone stopped', async () => {
    const f = fixture(); await f.startSession();
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    await f.tick(1000);
    await f.app.stopSession();
    await f.tick(60000);
    assert.equal(f.app.sessionStartTime, null);
    assert.equal(f.starts.length, 1);
    assert.equal(f.captureRunning(), false);
});

test('browsing the library before or after a failure preserves background recovery and the subtitle session', async () => {
    for (const openBeforeFailure of [true, false]) {
        const f = fixture();
        f.app._showSessions = () => {};
        await f.startSession();
        const sessionStart = f.app.sessionStartTime;
        f.clients[0].onSegment('first', '第一句');
        if (openBeforeFailure) f.setActivity('library');
        f.captureErrors[0].onmessage('device disconnected');
        await nextTurn();
        if (!openBeforeFailure) f.setActivity('library');
        await f.tick(3000);
        assert.equal(f.starts.length, 2);
        f.event(1, { type: 'status', state: 'ready' });
        await nextTurn();
        f.clients[1].onSegment('second', '第二句');
        assert.equal(f.captureRunning(), true);
        assert.equal(f.app.sessionStartTime, sessionStart);
        assert.deepEqual(f.segments, [['first', '第一句'], ['second', '第二句']]);
        await f.app.pause();
    }
});

test('a live failure while settings are already open never schedules a restart', async () => {
    const f = fixture({ diagnostics: true }); await f.startSession();
    f.app._showView('settings');
    assert.equal(f.app.isRunning, true);
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    f.app._showView('overlay');
    await f.tick(60000);
    await f.app.diagnostics.flush();
    assert.equal(f.starts.length, 1);
    assert.equal(f.captureRunning(), false);
    assert.ok(!f.diagnosticEntries.some(entry => entry.event === 'retry_scheduled'));
});

test('opening settings during an automatic handshake prevents late readiness from reopening capture', async () => {
    const f = fixture(); await f.startSession();
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    await f.tick(3000);
    assert.equal(f.starts.length, 2);
    assert.equal(f.captures.length, 1);
    f.app._showView('settings');
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn();
    await f.tick(60000);
    assert.equal(f.starts.length, 2);
    assert.equal(f.captures.length, 1);
    assert.equal(f.captureRunning(), false);
    assert.equal(f.app.isRunning, false);
});

test('the start/stop keyboard shortcut cancels a pending restart without starting or ending the subtitle session', async () => {
    const f = fixture(); await f.startSession();
    f.app._bindKeyboardShortcuts();
    const sessionStart = f.app.sessionStartTime;
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    assert.equal(f.element('btn-start-label').textContent, '取消恢复');
    assert.equal(f.element('btn-start').disabled, false);
    f.document.handlers.keydown({ key: 'Enter', ctrlKey: true, target: { tagName: 'BODY' }, preventDefault() {} });
    await f.tick(60000);
    assert.equal(f.starts.length, 1);
    assert.equal(f.app.sessionStartTime, sessionStart);
    assert.equal(f.element('btn-start-label').textContent, '继续翻译');
    assert.equal(f.element('btn-end').hidden, false);
    assert.equal(f.captureRunning(), false);
});

test('a failed automatic startup exhausts the retry budget and a later manual start gets a fresh attempt', async () => {
    const f = fixture(); await f.startSession();
    f.setNativeStart(async () => { throw new Error('capture device unavailable'); });
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    await f.tick(3000);
    assert.equal(f.starts.length, 2);
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn();
    await f.tick(60000);
    assert.equal(f.starts.length, 2, 'an unsuccessful recovery must not loop');
    assert.equal(f.app.isRunning, false);
    assert.equal(f.captureRunning(), false);

    f.setNativeStart(async () => {});
    await f.startSession();
    f.captureErrors.at(-1).onmessage('device disconnected');
    await nextTurn();
    await f.tick(3000);
    assert.equal(f.starts.length, 4);
    f.event(3, { type: 'status', state: 'ready' });
    await nextTurn();
    assert.equal(f.captureRunning(), true);
    await f.app.pause();
});

test('a second outage can recover after the restarted session has been healthy for a minute', async () => {
    const f = fixture(); await f.startSession();
    f.captureErrors[0].onmessage('device disconnected');
    await nextTurn();
    await f.tick(3000);
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn();
    await f.tick(60000);
    f.captureErrors[1].onmessage('device disconnected');
    await nextTurn();
    await f.tick(3000);
    assert.equal(f.starts.length, 3);
    f.event(2, { type: 'status', state: 'ready' });
    await nextTurn();
    assert.equal(f.captureRunning(), true);
    await f.app.pause();
});

test('capture permission denial leaves recovery to the user', async () => {
    const f = fixture(); await f.startSession();
    f.captureErrors[0].onmessage('microphone permission denied');
    await nextTurn();
    await f.tick(60000);
    assert.equal(f.starts.length, 1);
    assert.equal(f.captureRunning(), false);
    assert.equal(f.statuses.at(-1), 'error');
});

test('an unclassified Qwen duplex failure restarts both directions once, even if ready connections immediately fail again', async () => {
    const f = fixture({ diagnostics: true });
    Object.assign(f.settings, {
        translation_mode: 'qwen', qwen_api_key: 'test-key', qwen_workspace_id: 'workspace-test',
        qwen_region: 'cn-beijing', qwen_duplex_enabled: true, qwen_manage_system_devices: false,
        qwen_my_language: 'zh', qwen_peer_language: 'en', qwen_output_device: 'Virtual Cable',
    });
    f.app.isRunning = false;
    await f.app.start();
    assert.equal(f.qwenClients.length, 2);
    const firstCall = f.app.qwenCall;
    f.qwenClients[0].onError('session_failed', 'unexpected response');
    await nextTurn();
    await f.tick(3000);
    assert.equal(f.qwenClients.length, 4);
    assert.notEqual(f.app.qwenCall, firstCall);
    assert.equal(f.app.qwenCall.state, 'running');
    f.qwenClients[0].onClosed('late error');
    assert.equal(f.app.isRunning, true);
    f.qwenClients[2].onError('session_failed', 'unexpected response');
    await nextTurn();
    await f.tick(60000);
    assert.equal(f.qwenClients.length, 4);
    assert.equal(f.commands.filter(command => command === 'start_duplex_capture').length, 2);
    assert.equal(f.app.isRunning, false);
    await f.app.diagnostics.flush();
    const failure = f.diagnosticEntries.find(entry => entry.engine === 'qwen' && entry.direction === 'inbound'
        && entry.event === 'warning');
    assert.ok(failure, 'the popup should identify which translation direction failed');
    assert.match(failure.detail, /unexpected response/);
});

test('local mode supplies both IPC channels for its permission probe and live capture', async () => {
    const f = fixture();
    f.app.translationMode = 'local';
    await f.app._startLocalMode(f.settings);
    assert.deepEqual(f.commands, [
        'start_capture', 'stop_capture', 'check_mlx_setup', 'start_local_pipeline', 'start_capture',
    ]);
    assert.equal(f.captures.length, 2);
    assert.equal(f.captureErrors.length, 2);
    assert.notEqual(f.captureErrors[0], f.captureErrors[1]);
    assert.equal(f.app.isRunning, true);
    assert.equal(f.captureRunning(), true);
    assert.ok(f.toasts.every(toast => toast.kind !== 'error'));
    await f.app.pause();
});


test('automatic failure logs its category and automatic pause without raw provider data', async () => {
    const f = fixture({ diagnostics: true }); await f.start();
    f.event(0, { type: 'error', code: 'invalid_api_key', message: 'Invalid API key sk-private /private/audio.wav 私人字幕' });
    await f.app._pausePromise; await nextTurn(); await f.app.diagnostics.flush();
    assert.ok(f.diagnosticEntries.some(entry => entry.event === 'warning' && entry.reason === 'auth'));
    assert.ok(f.diagnosticEntries.some(entry => entry.event === 'live_failed' && entry.reason === 'auto_failure'));
    assert.ok(f.diagnosticEntries.some(entry => entry.event === 'live_paused' && entry.reason === 'auto_failure'));
    for (const entry of f.diagnosticEntries) {
        assert.equal(entry.engine, 'openai');
        assert.equal(entry.source, 'system');
        assert.equal('message' in entry, false);
    }
    assert.ok(!JSON.stringify(f.diagnosticEntries).includes('sk-private'));
    assert.ok(!JSON.stringify(f.diagnosticEntries).includes('/private/audio.wav'));
    assert.ok(!JSON.stringify(f.diagnosticEntries).includes('私人字幕'));
});

test('manual pause logs requested rather than a provider failure', async () => {
    const f = fixture({ diagnostics: true }); await f.start();
    await f.app.pause(); await f.app.diagnostics.flush();
    assert.ok(f.diagnosticEntries.some(entry => entry.event === 'live_paused' && entry.reason === 'requested'));
    assert.ok(!f.diagnosticEntries.some(entry => entry.event === 'live_failed'));
});

test('retry and restoration produce diagnostic state changes while repeated status callbacks are deduplicated', async () => {
    const f = fixture({ diagnostics: true }); await f.start();
    f.clients[0].onStatusChange('ready');
    f.clients[0].onStatusChange('ready');
    f.event(0, { type: 'closed', reason: 'network lost' });
    await f.tick(1000);
    f.event(1, { type: 'status', state: 'ready' });
    await nextTurn(); await f.app.diagnostics.flush();
    assert.deepEqual(f.diagnosticEntries.filter(entry => entry.event === 'state_changed').map(entry => entry.state),
        ['connecting', 'connected', 'connecting', 'connected']);
    const retry = f.diagnosticEntries.find(entry => entry.event === 'retry_scheduled');
    assert.equal(retry.attempt, 1);
    assert.equal(retry.reason, 'network');
    assert.ok(!f.diagnosticEntries.some(entry => entry.event === 'live_paused'));
    await f.app.pause(); await f.app.diagnostics.flush();
});

test('About opens the diagnostic directory after flushing logs without pausing live translation', async () => {
    const f = fixture({ diagnostics: true }); await f.start();
    f.app._initAboutTab();
    await nextTurn();
    assert.equal(f.element('diagnostic-log-path').textContent, '/test/app-data/logs');
    const commandStart = f.commands.length;
    void f.app.diagnostics.record('warning', { reason: 'network' });
    await f.element('btn-open-logs').handlers.click();
    const commands = f.commands.slice(commandStart);
    assert.ok(commands.indexOf('write_diagnostic_event') < commands.indexOf('open_diagnostic_log_dir'));
    assert.equal(commands.filter(command => command === 'open_diagnostic_log_dir').length, 1);
    assert.ok(!commands.includes('stop_capture'));
    assert.ok(!commands.includes('openai_realtime_stop'));
    assert.equal(f.app.isRunning, true);
    assert.equal(f.element('btn-open-logs').disabled, false);
    await f.app.pause(); await f.app.diagnostics.flush();
});

test('ending a paused session retains its retry action until the final save succeeds', async () => {
    const f = fixture();
    await f.startSession();
    f.event(0, { type: 'transcript', text: '测试', is_final: true });
    await f.app.pause();
    assert.equal(f.element('btn-end').hidden, false);
    let saves = 0;
    f.sessionStore.endSession = async () => ++saves === 1 ? 'failed' : 'saved';
    await f.app._toggleLive(true);
    assert.equal(f.element('btn-start-label').textContent, '继续翻译');
    assert.equal(f.element('btn-end').hidden, false);
    assert.ok(f.app.sessionStartTime);
    await f.app._toggleLive(true);
    assert.equal(f.element('btn-end').hidden, true);
    assert.equal(f.element('btn-start-label').textContent, '开始翻译');
    assert.equal(f.app.sessionStartTime, null);
    assert.equal(saves, 2);
    assert.equal(f.starts.length, 1);
});
