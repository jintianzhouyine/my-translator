export const DESKTOP_SUBTITLE_FONT_FAMILIES = Object.freeze({
    system: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
    sans: 'Arial, "Helvetica Neue", "Microsoft YaHei", sans-serif',
    serif: 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif',
    mono: '"SFMono-Regular", Consolas, "Liberation Mono", "Microsoft YaHei", monospace',
});

function bounded(value, fallback, min, max) {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.min(max, Math.max(min, value)) : fallback;
}

export const DESKTOP_SUBTITLE_MAX_TURNS = 5;

export function normalizeDesktopSubtitleMaxTurns(value) {
    return Math.round(bounded(value, 1, 1, DESKTOP_SUBTITLE_MAX_TURNS));
}

export function normalizeDesktopSubtitleGrouping(value) {
    return value === 'viewer' ? 'viewer' : 'speaker';
}

export function normalizeDesktopSubtitleCursorRadius(value) {
    return Math.round(bounded(value, 80, 24, 240));
}

export const DESKTOP_SUBTITLE_STYLE_PREFIXES = Object.freeze({
    self: 'desktop_subtitle',
    selfTranslation: 'desktop_subtitle_translation',
    peer: 'desktop_subtitle_peer',
    peerTranslation: 'desktop_subtitle_peer_translation',
});

const styleFields = Object.entries({
    fontFamily: 'font_family', fontSize: 'font_size', color: 'font_color',
    align: 'align', bold: 'font_bold', italic: 'font_italic', shadow: 'font_shadow',
});

const defaultStyle = {
    fontFamily: 'system', fontSize: 32, color: '#fff4a8', align: 'center',
    bold: true, italic: false, shadow: true,
};

function normalizeStyle(value, fallback) {
    return {
        fontFamily: Object.hasOwn(DESKTOP_SUBTITLE_FONT_FAMILIES, value.fontFamily) ? value.fontFamily : fallback.fontFamily,
        fontSize: Math.round(bounded(value.fontSize, fallback.fontSize, 16, 64)),
        color: typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color.toLowerCase() : fallback.color,
        align: ['left', 'center', 'right'].includes(value.align) ? value.align : fallback.align,
        bold: typeof value.bold === 'boolean' ? value.bold : fallback.bold,
        italic: typeof value.italic === 'boolean' ? value.italic : fallback.italic,
        shadow: typeof value.shadow === 'boolean' ? value.shadow : fallback.shadow,
    };
}

/** Accept older snapshots with one shared style as well as per-speaker styles. */
export function normalizeDesktopSubtitleAppearance(appearance) {
    const value = appearance ?? {};
    const self = normalizeStyle(value.self ?? value, defaultStyle);
    const peer = normalizeStyle(value.peer ?? {}, self);
    return {
        opacity: bounded(value.opacity, 1, 0.2, 1),
        self, peer,
        selfTranslation: normalizeStyle(value.selfTranslation ?? {}, self),
        peerTranslation: normalizeStyle(value.peerTranslation ?? {}, peer),
    };
}

export function readDesktopSubtitleAppearance(settings = {}) {
    const appearance = { opacity: settings.desktop_subtitle_opacity };
    for (const [target, prefix] of Object.entries(DESKTOP_SUBTITLE_STYLE_PREFIXES)) {
        const style = {};
        for (const [property, suffix] of styleFields) {
            style[property] = settings[`${prefix}_${suffix}`];
        }
        appearance[target] = style;
    }
    return normalizeDesktopSubtitleAppearance(appearance);
}

/** Seed each independent text style from its speaker's old settings before the first edit. */
export function migrateDesktopSubtitleSettings(settings) {
    const appearance = readDesktopSubtitleAppearance(settings);
    const migrated = { ...settings };
    for (const [target, prefix] of Object.entries(DESKTOP_SUBTITLE_STYLE_PREFIXES)) {
        for (const [property, suffix] of styleFields) {
            migrated[`${prefix}_${suffix}`] = appearance[target][property];
        }
    }
    return migrated;
}
