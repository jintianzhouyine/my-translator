import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptUI } from '../src/js/ui.js';
import { DesktopSubtitles, desktopSubtitlePayload } from '../src/js/desktop-subtitles.js';

globalThis.window = { __TAURI__: { core: { invoke: async () => {} } } };
const { SessionStore } = await import('../src/js/session-store.js');

test('interleaved directions and late source corrections update their own rows and persisted segments', () => {
    const ui = new TranscriptUI({});
    ui._render = () => {};
    ui._removeListening = () => {};
    const store = new SessionStore();
    store.init({ engine: 'qwen', sourceLang: 'en', targetLang: 'zh' });
    store.beginChunk();
    ui.upsertQwenSegment({ id: 'in:1', direction: 'inbound', translation: '你好' });
    ui.upsertQwenSegment({ id: 'out:1', direction: 'outbound', translation: 'Hello' });
    assert.equal(ui.sessionLog.length, 0, 'provisionals are not saved as final');
    const update = (id, source, target, direction) => {
        ui.upsertQwenSegment({ id, direction, original: source, translation: target, isFinal: true });
        store.upsertSegment(id, source, target, { direction });
    };
    update('out:1', '你好', 'Hello', 'outbound');
    update('in:1', '', '你好', 'inbound');
    update('in:1', 'Hello there', '你好', 'inbound');
    update('in:1', 'Hello there', '你好', 'inbound');
    assert.equal(ui.segments.length, 2);
    assert.equal(ui.sessionLog.length, 2);
    assert.equal(store.currentChunk.segments.length, 2);
    assert.equal(ui.segments.find(s => s.id === 'in:1').original, 'Hello there');
    assert.equal(store.currentChunk.segments.find(s => s.id === 'out:1').src, '你好');
    assert.match(store._toMarkdown(), /我 → 对方/);
    assert.match(store._toMarkdown(), /对方 → 我/);
    // A correction to a row outside the display window updates history without resurrecting it.
    ui.segments = ui.segments.filter(s => s.id !== 'in:1');
    update('in:1', 'Hello!', '你好', 'inbound');
    assert.equal(ui.segments.length, 1);
    assert.equal(ui.sessionLog.find(s => s.id === 'in:1').original, 'Hello!');
    ui.upsertQwenSegment({ id: 'out:pending', direction: 'outbound', translation: 'unfinished' });
    ui.clearProvisional();
    assert.equal(ui.segments.length, 1);
    assert.equal(ui.sessionLog.length, 2);
    store.endChunk();
});

test('transcript change notifications retain both texts independently of main-window display settings', () => {
    globalThis.document = { getElementById: () => null };
    const ui = new TranscriptUI({ innerHTML: '', style: { setProperty() {} } });
    ui._ensureContent = () => {};
    ui._removeListening = () => {};
    ui._renderSingle = () => {};
    const snapshots = [];
    ui.onChange = snapshot => snapshots.push(snapshot);
    ui.provider = 'qwen';
    ui.configure({ showOriginal: false });
    ui.upsertQwenSegment({ id: 'out:1', direction: 'outbound', original: '你好', translation: 'Hello' });
    const provisional = snapshots.at(-1);
    assert.equal(provisional.provider, 'qwen');
    assert.equal(provisional.segments[0].original, '你好');
    assert.equal(provisional.segments[0].translation, 'Hello');
    assert.equal(provisional.segments[0].direction, 'outbound');
    assert.notEqual(provisional.segments[0], ui.segments[0], 'subscribers must not receive mutable transcript entries');
    ui.upsertQwenSegment({ id: 'out:1', direction: 'outbound', original: '你好啊', translation: 'Hello there', isFinal: true });
    assert.equal(snapshots.at(-1).segments[0].status, 'translated');
    assert.equal(provisional.segments[0].translation, 'Hello');
    ui.clear();
    assert.equal(snapshots.at(-1).segments.length, 0);
    assert.equal(snapshots.at(-1).provisionalText, '');
});

test('source and target provisional changes and clearing are forwarded to desktop consumers', () => {
    globalThis.document = { getElementById: () => null };
    const ui = new TranscriptUI({ innerHTML: '', style: { setProperty() {} } });
    ui._ensureContent = () => {};
    ui._removeListening = () => {};
    ui._renderSingle = () => {};
    const snapshots = [];
    ui.onChange = snapshot => snapshots.push(structuredClone(snapshot));
    ui.provider = 'openai';
    ui.setSourceProvisional('说话中');
    ui.setProvisional('Speaking');
    assert.equal(snapshots.at(-1).sourceProvisionalText, '说话中');
    assert.equal(snapshots.at(-1).provisionalText, 'Speaking');
    ui.clearProvisional();
    assert.equal(snapshots.at(-1).sourceProvisionalText, '');
    assert.equal(snapshots.at(-1).provisionalText, '');
});

test('switching capture source retains each sentence identity when desktop subtitles filter speakers', () => {
    globalThis.document = { getElementById: () => null };
    const ui = new TranscriptUI({ innerHTML: '', style: { setProperty() {} } });
    ui._ensureContent = () => {};
    ui._removeListening = () => {};
    ui._renderSingle = () => {};
    let snapshot;
    ui.onChange = value => { snapshot = value; };
    ui.audioSource = 'system';
    ui.addOriginal('Peer words');
    ui.addTranslation('对方的话');
    ui.audioSource = 'microphone';
    ui.addOriginal('我的话');
    ui.addTranslation('My words');
    assert.equal(snapshot.audioSource, 'microphone');
    assert.equal(snapshot.segments[0].audioSource, 'system');
    assert.equal(snapshot.segments[1].audioSource, 'microphone');
    const settings = { desktop_subtitle_enabled: true, desktop_subtitle_content: 'both' };
    const peer = desktopSubtitlePayload({ ...settings, desktop_subtitle_speaker: 'peer' }, snapshot).rows[0];
    const self = desktopSubtitlePayload({ ...settings, desktop_subtitle_speaker: 'self' }, snapshot).rows[0];
    assert.equal(peer.original, 'Peer words');
    assert.equal(peer.speaker, '对方');
    assert.equal(self.original, '我的话');
    assert.equal(self.speaker, '我');
});

function liveTranscript() {
    globalThis.document = { getElementById: () => null };
    const ui = new TranscriptUI({ innerHTML: '', style: { setProperty() {} } });
    ui._ensureContent = ui._removeListening = ui._renderSingle = () => {};
    return ui;
}

test('a compact main window cannot evict the overlapping speaker or shrink desktop turn history', () => {
    const ui = liveTranscript();
    let snapshot;
    ui.onChange = value => { snapshot = value; };
    ui.configure({ maxLines: 1 });
    const settings = { desktop_subtitle_enabled: true, desktop_subtitle_speaker: 'both', desktop_subtitle_max_turns: 5 };
    const rows = () => desktopSubtitlePayload(settings, snapshot).rows;
    const utterance = (id, direction, original, translation, isFinal) => {
        ui.upsertQwenSegment({ id, direction, original, translation, isFinal });
    };
    // The same service ID can be used on both connections. QwenCallController namespaces it by direction.
    utterance('in:1', 'inbound', '', '对方的实时译文', false);
    utterance('out:1', 'outbound', '我正在讲话', '', false);
    assert.deepEqual(rows().map(r => [r.speaker, r.original, r.translation]), [
        ['对方', '', '对方的实时译文'], ['我', '我正在讲话', ''],
    ]);
    for (let i = 1; i <= 15; i++) {
        utterance('out:' + i, 'outbound', 'out ' + i, 'a'.repeat(180), true);
    }
    assert.equal(ui.segments.length, 2, 'main window keeps its existing character budget');
    assert.equal(snapshot.segments.length, 6, 'one long conversation cannot grow the desktop snapshot');
    utterance('in:1', 'inbound', 'late source', '最终译文', true);
    assert.deepEqual(rows().map(r => r.original), ['late source', 'out 11', 'out 12', 'out 13', 'out 14', 'out 15']);
    assert.equal(rows()[0].translation, '最终译文');
    assert.equal(ui.segments.length, 2, 'a late correction outside the main window stays in place');
    assert.equal(ui.sessionLog.length, 16);
    utterance('out:16', 'outbound', 'unfinished', '', false);
    assert.equal(rows().at(-1).original, 'unfinished');
    ui.clearProvisional();
    assert.deepEqual(rows().map(r => r.original), ['late source', 'out 11', 'out 12', 'out 13', 'out 14', 'out 15'],
        'stopping drops unfinished speech and restores the full finalized context');
    ui.clear();
    assert.deepEqual(rows(), []);
    assert.equal(ui.sessionLog.length, 16, 'clearing display does not remove conversation history');
});

test('a translation still completes its own desktop turn after the main view drops a long pending source', () => {
    const ui = liveTranscript();
    let snapshot;
    ui.onChange = value => { snapshot = value; };
    ui.configure({ maxLines: 1 });
    ui.audioSource = 'microphone';
    const originals = ['a', 'b', 'c', 'd', 'e'].map(letter => letter.repeat(180));
    originals.forEach(original => ui.addOriginal(original));
    assert.equal(ui.segments.length, 2);
    ui.addTranslation('translation for a');
    const settings = { desktop_subtitle_enabled: true, desktop_subtitle_max_turns: 5 };
    const rows = () => desktopSubtitlePayload(settings, snapshot).rows;
    assert.deepEqual(rows().map(r => [r.original, r.translation]), [
        [originals[0], 'translation for a'], ...originals.slice(1).map(source => [source, '']),
    ]);
    assert.equal(ui.sessionLog[0].translation, 'translation for a');
    ui.clearProvisional({ resetPending: true });
    ui.audioSource = 'system';
    ui.addTranslation('from the next capture');
    assert.equal(rows().at(-1).translation, '');
    assert.equal(ui.sessionLog.at(-1).original, '');
});

test('the desktop receives one live turn through provisional revisions and final confirmation', async () => {
    const ui = liveTranscript();
    ui.audioSource = 'microphone';
    ui.provider = 'openai';
    const writes = [];
    const desktop = new DesktopSubtitles({ invoke: async (_, { payload }) => { writes.push(payload.rows); } });
    ui.onChange = snapshot => desktop.update(snapshot);
    await desktop.configure({ desktop_subtitle_enabled: true, desktop_subtitle_max_turns: 2 });
    ui.addOriginal('previous');
    ui.addTranslation('上一句');
    ui.setSourceProvisional('new');
    ui.setProvisional('新');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes.at(-1).map(r => [r.original, r.translation]), [['previous', '上一句'], ['new', '新']]);
    const beforeFinal = writes.length;
    ui.addOriginal('new sentence');
    ui.addTranslation('新句子');
    ui.clearSourceProvisional();
    ui.clearProvisional();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes.slice(beforeFinal).map(rows => rows.map(r => [r.original, r.translation])),
        [[['previous', '上一句'], ['new sentence', '新句子']]]);
});

test('a fresh source after a long gap is translated independently of an unanswered earlier turn', () => {
    const ui = new TranscriptUI({});
    ui._render = ui._removeListening = () => {};
    ui.addOriginal('missing translation');
    ui.segments[0].createdAt -= 30000;
    ui.addOriginal('fresh');
    ui.addTranslation('new translation');
    assert.equal(ui.sessionLog[0].translation, null);
    assert.equal(ui.sessionLog[1].translation, 'new translation');
});
