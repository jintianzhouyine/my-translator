import assert from 'node:assert/strict';
import test from 'node:test';
import { bindSubtitleCursorReveal } from '../src/js/desktop-subtitle-cursor.js';

const locked = { enabled: true, locked: true, cursorReveal: true, cursorRadius: 60 };

function setup(t, readCursor) {
    const timers = new Map();
    t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
        timers.set(callback, delay);
        return callback;
    });
    t.mock.method(globalThis, 'clearTimeout', callback => timers.delete(callback));
    const classes = new Set(), style = new Map();
    const root = {
        clientWidth: 400, clientHeight: 200,
        style: { setProperty: (name, value) => style.set(name, value) },
        classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) },
    };
    const doc = {
        hidden: false,
        getElementById: () => root,
        addEventListener(event, listener) { this[event] = listener; },
    };
    return {
        doc, timers, classes, style,
        update: bindSubtitleCursorReveal(doc, readCursor),
        tick() {
            const [callback] = timers.keys();
            assert.ok(timers.delete(callback));
            return callback();
        },
    };
}

test('cursor reveal follows the pointer, clips at the window edge and responds to radius and visibility', async t => {
    let point = [-12, 42], reads = 0;
    const f = setup(t, async () => { reads++; return point; });
    f.update({ ...locked, cursorReveal: false });
    f.update({ ...locked, locked: false });
    assert.equal(reads, 0);
    f.update(locked);
    await Promise.resolve();
    assert.ok(f.classes.has('has-cursor-reveal'));
    assert.equal(f.style.get('--subtitle-cursor-x'), '-12px');
    assert.equal(f.style.get('--subtitle-cursor-y'), '42px');
    f.update({ ...locked, cursorRadius: 120 });
    assert.equal(f.style.get('--subtitle-cursor-radius'), '120px');
    assert.equal(reads, 1);
    point = [530, 40];
    await f.tick();
    assert.equal(f.classes.size, 0);
    f.doc.hidden = true;
    f.doc.visibilitychange();
    assert.equal(f.timers.size, 0);
    point = [40, 80];
    f.doc.hidden = false;
    f.doc.visibilitychange();
    await Promise.resolve();
    assert.ok(f.classes.has('has-cursor-reveal'));
    f.update({ ...locked, enabled: false });
    assert.equal(f.classes.size, 0);
    assert.equal(f.timers.size, 0);
});

test('unlocking while a cursor read is pending discards its result across a relock', async t => {
    let reads = 0, complete;
    const f = setup(t, () => {
        if (++reads === 1) return new Promise(resolve => { complete = resolve; });
        return [100, 100];
    });
    f.update(locked);
    f.update({ ...locked, locked: false });
    f.update(locked);
    assert.equal(reads, 1);
    complete([20, 20]);
    await Promise.resolve();
    assert.equal(f.classes.size, 0);
    await f.tick();
    assert.equal(reads, 2);
    assert.equal(f.style.get('--subtitle-cursor-x'), '100px');
    f.update({ ...locked, cursorReveal: false });
    assert.equal(f.classes.size, 0);
    assert.equal(f.timers.size, 0);
});
