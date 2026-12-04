import test from 'node:test';
import assert from 'node:assert/strict';

const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { resolve, reject, promise };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('concurrent settings patches merge at execution time instead of losing the selected engine', async () => {
    const requests = [];
    globalThis.window = { __TAURI__: { core: { invoke: async (name, args) => {
        if (name === 'get_settings') return { translation_mode: 'soniox' };
        const request = { ...deferred(), settings: args.newSettings };
        requests.push(request);
        await request.promise;
    } } } };
    const { settingsManager } = await import('../src/js/settings.js?concurrent-test');
    await settingsManager.load();
    const first = settingsManager.save({ translation_mode: 'qwen', engine_selection_completed: true });
    const second = settingsManager.save({ qwen_original_volume: 0.35 });
    await tick();
    assert.equal(requests.length, 1);
    requests[0].resolve();
    await first;
    await tick();
    assert.equal(requests[1].settings.translation_mode, 'qwen');
    assert.equal(requests[1].settings.engine_selection_completed, true);
    requests[1].resolve();
    await second;
    assert.equal(settingsManager.get().qwen_original_volume, 0.35);
    assert.equal(settingsManager.get().translation_mode, 'qwen');
});

test('a failed settings write does not poison subsequent saves or change the cached profile', async () => {
    let attempts = 0;
    globalThis.window = { __TAURI__: { core: { invoke: async (name) => {
        if (name === 'get_settings') return { translation_mode: 'soniox' };
        if (++attempts === 1) throw new Error('disk full');
    } } } };
    const { settingsManager } = await import('../src/js/settings.js?failed-test');
    await settingsManager.load();
    const failed = settingsManager.save({ translation_mode: 'qwen' });
    const second = settingsManager.save({ qwen_original_enabled: true });
    await assert.rejects(failed, /disk full/);
    await second;
    assert.equal(settingsManager.get().translation_mode, 'soniox');
    assert.equal(settingsManager.get().qwen_original_enabled, true);
});

test('legacy subtitle styles separate before the first edit and persist on restart', async () => {
    let saved = {
        desktop_subtitle_content: 'both',
        desktop_subtitle_font_family: 'mono', desktop_subtitle_font_size: 48,
        desktop_subtitle_font_color: '#abc123', desktop_subtitle_font_bold: false, desktop_subtitle_font_italic: true,
        desktop_subtitle_peer_font_family: null, desktop_subtitle_peer_font_size: null,
        font_size: 20,
    };
    globalThis.window = { __TAURI__: { core: { invoke: async (name, args) => {
        if (name === 'get_settings') return structuredClone(saved);
        if (name === 'save_settings') saved = structuredClone(args.newSettings);
    } } } };
    const { settingsManager } = await import('../src/js/settings.js?subtitle-migration');
    await settingsManager.load();
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_size, 48);
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_color, '#abc123');
    await settingsManager.save({ desktop_subtitle_font_family: 'serif', desktop_subtitle_font_size: 28,
        desktop_subtitle_font_color: '#111111', desktop_subtitle_align: 'right', desktop_subtitle_max_turns: 5 });
    await settingsManager.load();
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_family, 'mono');
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_size, 48);
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_color, '#abc123');
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_bold, false);
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_italic, true);
    assert.equal(settingsManager.get().desktop_subtitle_peer_align, 'center');
    assert.equal(settingsManager.get().desktop_subtitle_font_size, 28);
    assert.equal(settingsManager.get().desktop_subtitle_max_turns, 5);
    assert.equal(settingsManager.get().font_size, 20);
    saved = { desktop_subtitle_content: 'original', desktop_subtitle_font_size: 42 };
    await settingsManager.load();
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_size, 42);
    assert.equal(settingsManager.get().desktop_subtitle_max_turns, 1);
    saved.desktop_subtitle_peer_font_size = 24;
    saved.desktop_subtitle_peer_font_color = '#345678';
    await settingsManager.load();
    assert.equal(settingsManager.get().desktop_subtitle_translation_font_size, 42);
    assert.equal(settingsManager.get().desktop_subtitle_peer_translation_font_size, 24);
    assert.equal(settingsManager.get().desktop_subtitle_peer_translation_font_color, '#345678');
    await settingsManager.save({ desktop_subtitle_peer_font_size: 52, desktop_subtitle_translation_font_size: 19,
        desktop_subtitle_peer_translation_font_shadow: false });
    await settingsManager.load();
    assert.equal(settingsManager.get().desktop_subtitle_font_size, 42);
    assert.equal(settingsManager.get().desktop_subtitle_translation_font_size, 19);
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_size, 52);
    assert.equal(settingsManager.get().desktop_subtitle_peer_translation_font_size, 24);
    assert.equal(settingsManager.get().desktop_subtitle_peer_font_shadow, true);
    assert.equal(settingsManager.get().desktop_subtitle_peer_translation_font_shadow, false);
});
