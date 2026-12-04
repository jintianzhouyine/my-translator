import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopSubtitles, desktopSubtitlePayload } from '../src/js/desktop-subtitles.js';
import { initDesktopSubtitleWindow, renderDesktopSubtitle } from '../src/js/desktop-subtitle-window.js';
import {
    readDesktopSubtitleAppearance, normalizeDesktopSubtitleAppearance,
} from '../src/js/desktop-subtitle-appearance.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { resolve, reject, promise };
};
const enabled = { desktop_subtitle_enabled: true };
const defaultSpeakerStyle = { fontFamily: 'system', fontSize: 32, color: '#fff4a8', align: 'center', bold: true, italic: false, shadow: true };
const defaultAppearance = { opacity: 1, self: defaultSpeakerStyle, peer: defaultSpeakerStyle,
    selfTranslation: defaultSpeakerStyle, peerTranslation: defaultSpeakerStyle };
const payloadDefaults = { locked: false, grouping: 'speaker', cursorReveal: false, cursorRadius: 80, appearance: defaultAppearance };
const self = { id: 'self', original: '我说的话', translation: 'What I said', direction: 'outbound', status: 'translated' };
const peer = { id: 'peer', original: 'Your words', translation: '对方的话', direction: 'inbound', status: 'translated' };

const both = { ...enabled, desktop_subtitle_speaker: 'both' };
const row = (speaker, original, translation) => ({ speaker, original, translation });

test('desktop subtitles default off and independently select original, translation or both', () => {
    const snapshot = { segments: [self] };
    assert.deepEqual(desktopSubtitlePayload({}, snapshot), { ...payloadDefaults, enabled: false, rows: [] });
    assert.deepEqual(desktopSubtitlePayload(enabled, snapshot), {
        ...payloadDefaults, enabled: true, rows: [row('我', self.original, self.translation)],
    });
    assert.deepEqual(desktopSubtitlePayload({ ...enabled, desktop_subtitle_content: 'original' }, snapshot).rows,
        [row('我', self.original, '')]);
    assert.deepEqual(desktopSubtitlePayload({ ...enabled, desktop_subtitle_content: 'translation' }, snapshot).rows,
        [row('我', '', self.translation)]);
    assert.deepEqual(desktopSubtitlePayload({ ...enabled, desktop_subtitle_content: 'invalid' }, snapshot).rows,
        [row('我', self.original, self.translation)]);
});

test('both overlapping speakers keep their latest turn while older corrections remain in recognition order', () => {
    const firstSelf = { ...self };
    const snapshot = { segments: [firstSelf, peer, { ...self, id: 'new-self', original: '新句子', translation: 'New sentence' }] };
    assert.deepEqual(desktopSubtitlePayload(both, snapshot).rows, [
        row('对方', peer.original, peer.translation), row('我', '新句子', 'New sentence'),
    ]);
    firstSelf.original = '较早的原文晚到';
    assert.equal(desktopSubtitlePayload(enabled, snapshot).rows[0].original, '新句子');
    assert.deepEqual(desktopSubtitlePayload({ ...both, desktop_subtitle_max_turns: 2 }, snapshot).rows, [
        row('我', '较早的原文晚到', self.translation), row('对方', peer.original, peer.translation),
        row('我', '新句子', 'New sentence'),
    ]);
});

test('turn bounds apply to visible turns per side and updates with missing text do not hide eligible history', () => {
    const snapshot = { segments: [peer, ...Array.from({ length: 7 }, (_, i) =>
        ({ ...self, original: String(i), translation: i < 3 ? 'T' + i : '' }))] };
    const originals = options => desktopSubtitlePayload({ ...both, ...options }, snapshot).rows.map(r => r.original);
    assert.deepEqual(originals({ desktop_subtitle_max_turns: 88 }), [peer.original, '2', '3', '4', '5', '6']);
    for (const invalid of [0, -4, 'bad', NaN]) {
        assert.deepEqual(originals({ desktop_subtitle_max_turns: invalid }), [peer.original, '6']);
    }
    assert.deepEqual(desktopSubtitlePayload({ ...enabled, desktop_subtitle_content: 'translation', desktop_subtitle_max_turns: 2 },
        snapshot).rows, [row('我', '', 'T1'), row('我', '', 'T2')]);
});

test('single-input and retained speaker identities follow capture source, with mixed input never assigned to either side', () => {
    const snapshot = { segments: [{ original: 'earlier peer', audioSource: 'system' },
        { original: 'mixed audio', audioSource: 'both' }, { original: 'now speaking' }], audioSource: 'microphone' };
    assert.deepEqual(desktopSubtitlePayload(enabled, snapshot).rows, [row('我', 'now speaking', '')]);
    assert.deepEqual(desktopSubtitlePayload({ ...enabled, desktop_subtitle_speaker: 'peer' }, snapshot).rows,
        [row('对方', 'earlier peer', '')]);
    assert.deepEqual(desktopSubtitlePayload(both, snapshot).rows,
        [row('对方', 'earlier peer', ''), row('混合音频', 'mixed audio', ''), row('我', 'now speaking', '')]);
    assert.deepEqual(desktopSubtitlePayload(enabled, { segments: [{ ...self, audioSource: 'system' }] }).rows,
        [row('我', self.original, self.translation)], 'explicit duplex direction remains authoritative');
    assert.deepEqual(desktopSubtitlePayload(enabled, { segments: [{ original: 'undirected' }], audioSource: 'both' }).rows, []);
});

test('live partials count as a separate turn and never borrow a missing text from a final', () => {
    const snapshot = { audioSource: 'microphone', segments: [self, peer], provider: 'openai',
        provisionalText: 'new translation', sourceProvisionalText: 'new source' };
    assert.deepEqual(desktopSubtitlePayload({ ...both, desktop_subtitle_max_turns: 2 }, snapshot).rows, [
        row('我', self.original, self.translation), row('对方', peer.original, peer.translation),
        row('我', 'new source', 'new translation'),
    ]);
    assert.deepEqual(desktopSubtitlePayload(enabled, { ...snapshot, sourceProvisionalText: '' }).rows, [
        row('我', '', 'new translation'),
    ]);
    assert.deepEqual(desktopSubtitlePayload(enabled, { ...snapshot, provider: 'soniox' }).rows, [row('我', 'new translation', '')]);
    assert.deepEqual(desktopSubtitlePayload(enabled, { ...snapshot, provisionalText: '', sourceProvisionalText: '' }).rows,
        [row('我', self.original, self.translation)]);
});

test('controller coalesces pending snapshots and serializes IPC so the newest update wins', async () => {
    const first = deferred();
    const writes = [];
    const controller = new DesktopSubtitles({ invoke: async (command, { payload }) => {
        assert.equal(command, 'set_desktop_subtitle');
        writes.push(payload);
        if (writes.length === 1) await first.promise;
    } });
    const flushing = controller.configure(enabled);
    await tick();
    controller.update({ segments: [self] });
    controller.update({ segments: [self, { ...self, id: 'new', original: 'newest' }] });
    assert.equal(writes.length, 1);
    first.resolve();
    await flushing;
    assert.equal(writes.length, 2);
    assert.equal(writes.at(-1).rows[0].original, 'newest');
    await controller.configure({ ...enabled, desktop_subtitle_max_turns: 2 });
    assert.deepEqual(writes.at(-1).rows.map(turn => turn.original), [self.original, 'newest']);
    await controller.configure({ ...enabled, desktop_subtitle_content: 'translation' });
    assert.equal(writes.at(-1).rows[0].original, '');
    assert.equal(writes.at(-1).rows[0].translation, self.translation);
    await controller.configure({ ...enabled, desktop_subtitle_enabled: false });
    assert.equal(writes.at(-1).enabled, false);
});

test('an update in the native-write completion microtasks cannot be stranded', async () => {
    const writes = [];
    const controller = new DesktopSubtitles({ invoke: (_, { payload }) => {
        writes.push(payload);
        if (writes.length === 1) {
            queueMicrotask(() => queueMicrotask(() => controller.update({ segments: [self] })));
        }
    } });
    await controller.configure(enabled);
    await tick();
    assert.equal(writes.at(-1).rows[0].original, self.original);
    assert.equal(writes.length, 2);
});

test('controller copies transcript state and clear removes old subtitles before another session', async () => {
    const writes = [];
    const controller = new DesktopSubtitles({ invoke: async (_, { payload }) => { writes.push(payload); } });
    await controller.configure(enabled);
    const segment = { ...self };
    await controller.update({ segments: [segment] });
    segment.original = 'unexpected mutation';
    await controller.configure({ ...enabled, desktop_subtitle_content: 'original' });
    assert.equal(writes.at(-1).rows[0].original, self.original);
    await controller.clear();
    assert.deepEqual(writes.at(-1).rows, []);
});

test('appearance defaults are independent of the main window and validate each speaker style', () => {
    assert.deepEqual(readDesktopSubtitleAppearance({ overlay_opacity: 0.2, font_size: 140 }), defaultAppearance);
    assert.deepEqual(normalizeDesktopSubtitleAppearance(null), defaultAppearance);
    const appearance = normalizeDesktopSubtitleAppearance({
        opacity: -4,
        peer: { fontFamily: 'serif', fontSize: 99, color: '#Aa12Ff', align: 'right', bold: false, italic: true, shadow: false },
        peerTranslation: { fontSize: 12, shadow: true },
        self: { fontFamily: '__proto__', fontSize: Infinity, color: 'red; opacity:0', align: 'url(x)' },
    });
    assert.equal(appearance.opacity, 0.2);
    assert.deepEqual(appearance.peer, { fontFamily: 'serif', fontSize: 64, color: '#aa12ff', align: 'right', bold: false, italic: true, shadow: false });
    assert.deepEqual(appearance.peerTranslation, { ...appearance.peer, fontSize: 16, shadow: true });
    assert.deepEqual(appearance.self, defaultSpeakerStyle);
});

test('existing desktop settings supply initial styles for both speakers', () => {
    const oldSettings = { desktop_subtitle_opacity: 0.45, desktop_subtitle_font_size: 48,
        desktop_subtitle_font_color: '#AA11FF', desktop_subtitle_font_family: 'serif',
        desktop_subtitle_font_bold: false, desktop_subtitle_font_italic: true };
    const style = { color: '#aa11ff', fontSize: 48, fontFamily: 'serif', bold: false, italic: true, align: 'center', shadow: true };
    assert.deepEqual(readDesktopSubtitleAppearance(oldSettings), {
        opacity: 0.45, self: style, peer: style, selfTranslation: style, peerTranslation: style,
    });
});

test('independent speaker styles and locking update retained rows immediately and survive clear', async () => {
    const writes = [];
    const controller = new DesktopSubtitles({ invoke: async (_, { payload }) => { writes.push(payload); } });
    await controller.configure(enabled);
    await controller.update({ segments: [self, peer] });
    const settings = { ...enabled, desktop_subtitle_speaker: 'both', desktop_subtitle_locked: true, desktop_subtitle_opacity: 0.35,
        desktop_subtitle_font_family: 'serif', desktop_subtitle_font_size: 48, desktop_subtitle_align: 'right',
        desktop_subtitle_font_color: '#00aaff', desktop_subtitle_font_bold: false, desktop_subtitle_font_italic: true,
        desktop_subtitle_peer_font_size: 16, desktop_subtitle_peer_font_family: 'mono',
        desktop_subtitle_peer_font_color: '#ffffff', desktop_subtitle_peer_align: 'left',
        desktop_subtitle_peer_font_bold: true, desktop_subtitle_peer_font_italic: false,
        desktop_subtitle_translation_font_color: '#000000', desktop_subtitle_peer_translation_font_shadow: false };
    const appearance = { opacity: 0.35,
        peer: { fontFamily: 'mono', fontSize: 16, color: '#ffffff', bold: true, italic: false, align: 'left', shadow: true },
        self: { fontFamily: 'serif', fontSize: 48, color: '#00aaff', bold: false, italic: true, align: 'right', shadow: true } };
    appearance.selfTranslation = { ...appearance.self, color: '#000000' };
    appearance.peerTranslation = { ...appearance.peer, shadow: false };
    await controller.configure(settings);
    assert.deepEqual(writes.at(-1).rows.map(row => row.original), [self.original, peer.original]);
    assert.equal(writes.at(-1).locked, true);
    assert.deepEqual(writes.at(-1).appearance, appearance);
    await controller.clear();
    assert.deepEqual(writes.at(-1).rows, []);
    assert.equal(writes.at(-1).locked, true);
    assert.deepEqual(writes.at(-1).appearance, appearance);
});

test('failed native writes report once, retry identical snapshots and recover for later changes', async () => {
    const errors = [], writes = [];
    let failing = true;
    const controller = new DesktopSubtitles({ invoke: async (_, { payload }) => {
        writes.push(payload);
        if (failing) throw new Error('native unavailable');
    }, onError: error => errors.push(error) });
    await controller.configure(enabled);
    await controller.configure(enabled);
    assert.equal(writes.length, 2);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /native unavailable/);
    failing = false;
    await controller.configure(enabled);
    await controller.update({ segments: [self] });
    assert.equal(writes.at(-1).rows[0].original, self.original);
    failing = true;
    await controller.clear();
    assert.equal(errors.length, 2);
});

function documentFixture() {
    const elements = new Map();
    const doc = {
        createElement() {
            const classes = new Set();
            return {
                textContent: '', hidden: false, classes, events: {}, children: [],
                scrollHeight: 0, scrollTop: 0, clientHeight: 0,
                style: { setProperty(name, value) { this[name] = value; } },
                classList: { toggle(key, value) { if (value) classes.add(key); else classes.delete(key); } },
                addEventListener(event, callback) { this.events[event] = callback; },
                append(child) { child.parent = this; this.children.push(child); },
                remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
                get firstElementChild() { return this.children[0]; },
                get lastElementChild() { return this.children.at(-1); },
                set innerHTML(_) { throw new Error('Recognition text must not become HTML'); },
            };
        },
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, doc.createElement());
            return elements.get(id);
        },
    };
    for (const id of ['subtitle-self', 'subtitle-peer', 'subtitle-mixed']) {
        const lane = doc.getElementById(id);
        lane.hidden = true;
        lane.append(doc.createElement());
        const scroller = doc.createElement();
        scroller.append(doc.createElement());
        lane.append(scroller);
    }
    const scroller = side => doc.getElementById(`subtitle-${side}`).lastElementChild;
    return { doc, element: id => doc.getElementById(id), scroller, history: side => scroller(side).firstElementChild };
}

test('native overlay renders each side and its context as text, leaving a reader at their scroll position', () => {
    const f = documentFixture();
    const rows = [
        { speaker: '我', original: '<img src=x onerror=alert(1)>', translation: '译文' },
        { speaker: '对方', original: 'Hello' },
        { speaker: '我', translation: 'only translation' },
    ];
    renderDesktopSubtitle(f.doc, { rows });
    const mine = f.history('self'), theirs = f.history('peer');
    assert.equal(f.element('subtitle-self').hidden, false);
    assert.equal(f.element('subtitle-peer').hidden, false);
    assert.equal(f.element('subtitle-mixed').hidden, true);
    assert.equal(mine.children.length, 2);
    assert.equal(mine.children[0].firstElementChild.textContent, rows[0].original);
    assert.equal(mine.children[1].firstElementChild.hidden, true);
    assert.equal(mine.children[1].lastElementChild.textContent, 'only translation');
    assert.equal(theirs.children[0].firstElementChild.textContent, 'Hello');
    assert.equal(f.element('subtitle-empty').hidden, true);
    f.scroller('self').scrollTop = -100;
    f.scroller('peer').scrollTop = 0;
    rows[1].translation = '你好';
    renderDesktopSubtitle(f.doc, { rows });
    assert.equal(f.scroller('self').scrollTop, -100, 'the other side updating preserves manual scrollback');
    assert.equal(f.scroller('peer').scrollTop, 0, 'a live column follows new text to the bottom');
    renderDesktopSubtitle(f.doc, { rows, locked: true });
    assert.equal(f.scroller('self').scrollTop, 0, 'locking returns to the live edge');
    assert.equal(theirs.children[0].lastElementChild.textContent, '你好');
    renderDesktopSubtitle(f.doc, {});
    assert.equal(f.element('subtitle-empty').hidden, false);
    assert.equal(mine.children.length, 0);
    assert.equal(theirs.children.length, 0);
});

test('native overlay applies the speaker style to each column and preserves controls at full opacity', () => {
    const f = documentFixture();
    renderDesktopSubtitle(f.doc, { rows: [
        { speaker: '我', original: '原文', translation: 'Translation' },
        { speaker: '对方', original: 'Hi', translation: '你好' },
        { speaker: '混合音频', original: 'Mixed source' },
    ], locked: true, appearance: { opacity: 0.25,
        self: { fontFamily: 'mono', fontSize: 64, color: '#12ab34', align: 'right', bold: false, italic: true },
        peer: { fontFamily: 'serif', fontSize: 48, color: '#ffeedd', align: 'left', bold: true, italic: false } } });
    const mine = f.element('subtitle-self').style;
    const theirs = f.element('subtitle-peer').style;
    assert.equal(f.element('subtitle-lines').style.opacity, '0.25');
    assert.equal(mine['--subtitle-weight'], '400');
    assert.equal(mine['--subtitle-style'], 'italic');
    assert.equal(mine['--subtitle-color'], '#12ab34');
    assert.equal(mine['--subtitle-align'], 'right');
    assert.match(mine['--subtitle-font-family'], /Consolas/);
    assert.equal(mine['--subtitle-font-size'], '64px');
    assert.equal(theirs['--subtitle-font-size'], '48px');
    assert.equal(theirs['--subtitle-color'], '#ffeedd');
    assert.equal(theirs['--subtitle-align'], 'left');
    assert.equal(f.element('subtitle-mixed').style['--subtitle-font-size'], '64px');
    assert.equal(f.element('subtitle-controls').style.opacity, undefined);
    assert.equal(f.element('subtitle-controls').hidden, true);
    assert.equal(f.element('desktop-subtitle').classes.has('is-locked'), true);
    renderDesktopSubtitle(f.doc, { appearance: { peer: { fontFamily: 'url(unsafe)', color: 'red;' } } });
    assert.equal(f.element('subtitle-controls').hidden, false);
    assert.equal(f.element('desktop-subtitle').classes.has('is-locked'), false);
    assert.equal(theirs['--subtitle-color'], '#fff4a8');
    assert.doesNotMatch(theirs['--subtitle-font-family'], /url/);
});

test('viewer columns combine originals with the other speaker’s translations in chronological order', () => {
    const f = documentFixture();
    const settings = {
        ...both, desktop_subtitle_grouping: 'viewer', desktop_subtitle_max_turns: 2,
        desktop_subtitle_font_color: '#11aa11', desktop_subtitle_translation_font_color: '#aa2222',
        desktop_subtitle_peer_font_color: '#3333aa', desktop_subtitle_peer_translation_font_color: '#aa44aa',
        desktop_subtitle_translation_font_shadow: false,
        desktop_subtitle_cursor_reveal: true, desktop_subtitle_cursor_radius: 91,
    };
    const snapshot = { segments: [peer, self, { ...peer, original: 'Still speaking', translation: '' },
        { original: 'Mixed', translation: '混合', audioSource: 'both' }] };
    const show = options => renderDesktopSubtitle(f.doc, desktopSubtitlePayload({ ...settings, ...options }, snapshot));
    const visible = side => f.history(side).children.flatMap(turn =>
        turn.children.filter(line => !line.hidden).map(line => line.textContent));
    const mine = f.element('subtitle-self'), theirs = f.element('subtitle-peer');
    const payload = desktopSubtitlePayload(settings, snapshot);
    assert.equal(payload.cursorReveal, true);
    assert.equal(payload.cursorRadius, 91);
    show({});
    assert.equal(mine.firstElementChild.textContent, '我看');
    assert.equal(theirs.firstElementChild.textContent, '对方看');
    assert.deepEqual(visible('self'), [peer.translation, self.original]);
    assert.deepEqual(visible('peer'), [peer.original, self.translation, 'Still speaking']);
    assert.deepEqual(visible('mixed'), ['Mixed', '混合']);
    assert.equal(mine.style['--subtitle-color'], '#11aa11');
    assert.equal(mine.style['--translation-color'], '#aa44aa');
    assert.equal(theirs.style['--subtitle-color'], '#3333aa');
    assert.equal(theirs.style['--translation-color'], '#aa2222');
    assert.equal(theirs.style['--translation-shadow'], 'none');
    assert.equal(mine.style['--translation-shadow'], 'var(--subtitle-text-shadow)');
    show({ desktop_subtitle_content: 'translation', desktop_subtitle_speaker: 'self' });
    assert.deepEqual(visible('self'), []);
    assert.equal(mine.hidden, false, 'the empty left lane reserves space so the right lane stays right');
    assert.equal(mine.classes.has('empty-viewer-column'), true);
    assert.deepEqual(visible('peer'), [self.translation]);
    show({ desktop_subtitle_grouping: 'speaker' });
    assert.equal(mine.classes.has('empty-viewer-column'), false);
    assert.equal(mine.firstElementChild.textContent, '我');
    assert.deepEqual(visible('self'), [self.original, self.translation]);
    assert.deepEqual(visible('peer'), [peer.original, peer.translation, 'Still speaking']);
    assert.equal(mine.style['--translation-color'], '#aa2222');
    assert.equal(theirs.style['--translation-color'], '#aa44aa');
});

test('a viewer gets the delayed translation of the visible turn and mixed input can fill the window', () => {
    const f = documentFixture();
    const settings = { ...both, desktop_subtitle_grouping: 'viewer' };
    const latest = { ...peer, original: 'Next', translation: '' };
    const snapshot = { segments: [peer, latest] };
    const render = () => renderDesktopSubtitle(f.doc, desktopSubtitlePayload(settings, snapshot));
    render();
    assert.equal(f.history('self').children.length, 0, 'do not borrow a translation from the preceding turn');
    assert.equal(f.element('subtitle-self').classes.has('empty-viewer-column'), true);
    latest.translation = '下一句';
    render();
    assert.equal(f.element('subtitle-self').classes.has('empty-viewer-column'), false);
    assert.equal(f.history('self').children.length, 1);
    assert.equal(f.history('self').firstElementChild.lastElementChild.textContent, latest.translation);
    snapshot.segments = [{ original: 'Mixed', audioSource: 'both' }];
    render();
    assert.equal(f.element('subtitle-self').hidden, true);
    assert.equal(f.element('subtitle-peer').hidden, true);
    assert.equal(f.element('subtitle-mixed').hidden, false);
});

test('native overlay subscribes before initial read and never replaces a newer push with stale cached text', async () => {
    const f = documentFixture(), initial = deferred(), calls = [];
    let onUpdate;
    const tauri = { core: { invoke: async command => {
        calls.push(command);
        if (command === 'get_desktop_subtitle') return initial.promise;
    } }, window: { getCurrentWindow: () => ({
        listen: async (_, callback) => { onUpdate = callback; },
        startDragging: async () => { calls.push('drag'); },
    }) } };
    const ready = initDesktopSubtitleWindow({ doc: f.doc, tauri });
    await tick();
    onUpdate({ payload: { rows: [{ speaker: '我', original: 'newest' }] } });
    initial.resolve({ rows: [{ speaker: '我', original: 'old cache' }] });
    await ready;
    assert.equal(f.history('self').children[0].firstElementChild.textContent, 'newest');
    f.element('subtitle-close').events.click();
    await tick();
    assert.equal(calls.at(-1), 'close_desktop_subtitle');
    f.element('desktop-subtitle').events.pointerdown({ button: 0, target: { closest: () => null } });
    await tick();
    assert.equal(calls.at(-1), 'drag');
    f.element('desktop-subtitle').events.pointerdown({ button: 0, target: { closest: () => ({}) } });
    await tick();
    f.element('desktop-subtitle').events.pointerdown({ button: 0, target: {
        closest: () => null, classList: { contains: name => name === 'subtitle-history' },
    } });
    await tick();
    assert.equal(calls.filter(call => call === 'drag').length, 1);
});

test('a saved lock blocks dragging and controls; unlocked hover lock invokes native click-through', async () => {
    const f = documentFixture(), calls = [];
    let onUpdate;
    const tauri = { core: { invoke: async command => {
        calls.push(command);
        if (command === 'get_desktop_subtitle') return { rows: [{ speaker: '我', original: 'Saved locked subtitle' }], locked: true };
        if (command === 'lock_desktop_subtitle') onUpdate({ payload: { rows: [{ speaker: '我', original: 'Locked again' }], locked: true } });
    } }, window: { getCurrentWindow: () => ({
        listen: async (_, callback) => { onUpdate = callback; },
        startDragging: async () => { calls.push('drag'); },
    }) } };
    await initDesktopSubtitleWindow({ doc: f.doc, tauri });
    assert.equal(f.element('subtitle-controls').hidden, true);
    f.element('desktop-subtitle').events.pointerdown({ button: 0, target: { closest: () => null } });
    f.element('subtitle-close').events.click();
    await f.element('subtitle-lock').events.click();
    assert.deepEqual(calls, ['get_desktop_subtitle']);
    onUpdate({ payload: { rows: [{ speaker: '我', original: 'Unlocked' }], locked: false } });
    assert.equal(f.element('subtitle-controls').hidden, false);
    await f.element('subtitle-lock').events.click();
    assert.equal(calls.at(-1), 'lock_desktop_subtitle');
    assert.equal(f.element('subtitle-lock').disabled, true);
    assert.equal(f.element('subtitle-controls').hidden, true);
    f.element('desktop-subtitle').events.pointerdown({ button: 0, target: { closest: () => null } });
    assert.equal(calls.includes('drag'), false);
});

test('a failed native lock keeps controls available for retry and reports the error', async () => {
    const f = documentFixture();
    const tauri = { core: { invoke: async command => {
        if (command === 'get_desktop_subtitle') return {};
        if (command === 'lock_desktop_subtitle') throw new Error('unsupported');
    } }, window: { getCurrentWindow: () => ({ listen: async () => {}, startDragging: async () => {} }) } };
    await initDesktopSubtitleWindow({ doc: f.doc, tauri });
    await f.element('subtitle-lock').events.click();
    assert.equal(f.element('subtitle-lock').disabled, false);
    assert.equal(f.element('subtitle-controls').hidden, false);
    assert.match(f.element('subtitle-hint').textContent, /unsupported/);
});
