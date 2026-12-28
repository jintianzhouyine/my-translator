import test from 'node:test';
import assert from 'node:assert/strict';
import { liveDirection, languagePatch, formatElapsed, SessionClock } from '../src/js/live-workspace.js';
import { OpenAiRealtimeClient } from '../src/js/openai-realtime-client.js';

test('one-way engines ignore Soniox two-way fields without erasing them', () => {
    const saved = { translation_mode: 'soniox', language_a: 'ja', language_b: 'en',
        translation_type: 'two_way', source_language: 'auto', target_language: 'zh' };
    assert.equal(liveDirection(saved).duplex, true);
    for (const mode of ['openai', 'local']) {
        const patch = languagePatch(mode, false, 'auto', 'vi');
        assert.deepEqual(patch, { source_language: 'auto', target_language: 'vi' });
        const single = liveDirection({ ...saved, ...patch, translation_mode: mode });
        assert.deepEqual([single.duplex, single.source, single.target], [false, 'auto', 'vi']);
        assert.deepEqual(liveDirection({ ...saved, ...patch }), liveDirection(saved));
    }
    assert.deepEqual(languagePatch('soniox', true, 'ja', 'zh'),
        { translation_type: 'two_way', language_a: 'ja', language_b: 'zh' });
    assert.throws(() => languagePatch('soniox', true, 'zh', 'zh'), /不同/);
});

test('Qwen shows my language first and records incoming subtitles from peer to me', () => {
    const patch = languagePatch('qwen', true, 'zh', 'ja');
    assert.deepEqual(patch, { qwen_my_language: 'zh', qwen_peer_language: 'ja' });
    const saved = { translation_mode: 'qwen', ...patch };
    const direction = liveDirection(saved);
    assert.deepEqual([direction.source, direction.target, direction.duplex], ['ja', 'zh', true]);
    const subtitles = languagePatch('qwen', false, 'auto', 'en');
    assert.deepEqual(subtitles, { qwen_my_language: 'en' });
    const incoming = liveDirection({ ...saved, ...subtitles, qwen_duplex_enabled: false });
    assert.deepEqual([incoming.source, incoming.target, incoming.duplex], ['auto', 'en', false]);
    assert.throws(() => languagePatch('qwen', true, 'ja', 'ja'), /不同/);
});

test('elapsed time excludes pauses and resets for a new session', t => {
    let time = 0;
    t.mock.method(performance, 'now', () => time);
    const label = {};
    const clock = new SessionClock(label);
    t.after(() => clock.reset());
    clock.setRunning(true);
    time = 4500;
    clock.setRunning(true);
    clock.setRunning(false);
    assert.equal(label.textContent, '00:00:04');
    time = 80000;
    clock.setRunning(true);
    time += 56500;
    clock.setRunning(false);
    assert.equal(label.textContent, '00:01:01');
    clock.reset();
    assert.equal(label.textContent, '00:00:00');
    assert.equal(formatElapsed(3661999), '01:01:01');
});

test('OpenAI default timers work with a WebView that requires a window receiver', async t => {
    const calls = [];
    for (const name of ['setTimeout', 'clearTimeout']) {
        t.mock.method(globalThis, name, function () {
            assert.equal(this === globalThis, true, name + ' called with an illegal receiver');
            calls.push(name);
            return 1;
        });
    }
    const client = new OpenAiRealtimeClient({
        Channel: class {},
        invoke: async (command, args) => {
            if (command === 'openai_realtime_start') {
                args.onEvent.onmessage({ type: 'status', state: 'ready' });
                return 1;
            }
        },
    });
    await client.connect({ sourceLanguage: 'auto', targetLanguage: 'zh' });
    assert.equal(client.isConnected, true);
    await client.disconnect();
    assert.ok(calls.includes('setTimeout') && calls.includes('clearTimeout'));
});

test('session identity is created on first capture and survives a pause and failed final save', async () => {
    const writes = [];
    globalThis.window = { __TAURI__: { core: { invoke: async (_, args) => {
        writes.push(args);
        if (writes.length === 2) throw new Error('test write failure');
    } } } };
    const { SessionStore } = await import('../src/js/session-store.js');
    const store = new SessionStore();
    store.init();
    assert.equal(store.createdAt, null);
    store.beginChunk();
    const first = store.id;
    assert.match(first, /^[a-zA-Z0-9_-]{1,64}$/);
    assert.equal(store.createdAt, store.currentChunk.started_at);
    store.addSegment('a', '甲');
    store.endChunk();
    assert.equal(await store.persist(), 'saved');
    assert.equal(await store.endSession(), 'failed');
    store.beginChunk();
    assert.equal(store.endedAt, null);
    store.addSegment('b', '乙');
    assert.equal(await store.endSession(), 'saved');
    assert.ok(writes.every(save => save.id === first));
    assert.equal(writes.at(-1).jsonData.chunks.length, 2);
    store.init();
    store.beginChunk();
    assert.notEqual(store.id, first);
    assert.equal(store.totalSegmentCount(), 0);
});

test('workspace and mini window sizes stay independent on a scaled, smaller display', async () => {
    const storage = new Map([['win_size_expanded', JSON.stringify({ w: 1792, h: 1024 })]]);
    const sizes = [];
    globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
    globalThis.document = { body: { classList: { toggle() {} } }, getElementById: () => null };
    globalThis.window = {
        screen: { availWidth: 1024, availHeight: 650 },
        __TAURI__: { dpi: { LogicalSize: class { constructor(w, h) { this.w = w; this.h = h; } } } },
    };
    try {
        const shell = await import('../src/js/ui-shell.js');
        await shell.initWindowModes({
            scaleFactor: async () => 2, onResized() {},
            innerSize: async () => ({ width: 1920, height: 1200 }),
            setSize: async ({ w, h }) => sizes.push([w, h]),
        });
        await shell.toggleWindowMode();
        await shell.toggleWindowMode();
        assert.deepEqual(sizes, [[1024, 650], [850, 380], [960, 600]]);
    } finally {
        delete globalThis.localStorage;
        delete globalThis.document;
        delete globalThis.window;
    }
});
