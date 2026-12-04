import { normalizeDesktopSubtitleCursorRadius } from './desktop-subtitle-appearance.js';

/** A click-through window receives no pointer events. Sample only while its mask is in use. */
export function bindSubtitleCursorReveal(doc, readCursor) {
    const root = doc.getElementById('desktop-subtitle');
    let requested = false;
    let active = false;
    let radius;
    let timer;
    let reading = false;
    let generation = 0;

    function paint(point) {
        const [x, y] = point || [];
        const near = Number.isFinite(x) && Number.isFinite(y)
            && x > -radius && x < root.clientWidth + radius
            && y > -radius && y < root.clientHeight + radius;
        if (near) {
            root.style.setProperty('--subtitle-cursor-x', `${x}px`);
            root.style.setProperty('--subtitle-cursor-y', `${y}px`);
        }
        root.classList.toggle('has-cursor-reveal', near);
    }

    async function sample() {
        const current = generation;
        reading = true;
        let delay = 32;
        try {
            const point = await readCursor();
            if (current === generation) paint(point);
        } catch {
            // Keep captions readable if the display is temporarily unavailable.
            if (current === generation) paint(null);
            delay = 500;
        } finally {
            reading = false;
            if (active) timer = setTimeout(sample, current === generation ? delay : 0);
        }
    }

    function sync() {
        const next = requested && !doc.hidden;
        if (active === next) return;
        active = next;
        generation++;
        clearTimeout(timer);
        if (!active) paint(null);
        else if (!reading) void sample();
    }

    doc.addEventListener?.('visibilitychange', sync);
    return payload => {
        requested = payload.enabled === true && payload.locked === true && payload.cursorReveal === true;
        const nextRadius = normalizeDesktopSubtitleCursorRadius(payload.cursorRadius);
        if (nextRadius !== radius) {
            radius = nextRadius;
            root.style.setProperty('--subtitle-cursor-radius', `${radius}px`);
        }
        sync();
    };
}
