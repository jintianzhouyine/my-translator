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

const defaultStyle = { fontFamily: 'system', fontSize: 32, color: '#fff4a8', align: 'center', bold: true, italic: false };

function normalizeStyle(value, fallback) {
    return {
        fontFamily: Object.hasOwn(DESKTOP_SUBTITLE_FONT_FAMILIES, value.fontFamily) ? value.fontFamily : fallback.fontFamily,
        fontSize: Math.round(bounded(value.fontSize, fallback.fontSize, 16, 64)),
        color: typeof value.color === 'string' && /^#[\da-f]{6}$/i.test(value.color) ? value.color.toLowerCase() : fallback.color,
        align: ['left', 'center', 'right'].includes(value.align) ? value.align : fallback.align,
        bold: typeof value.bold === 'boolean' ? value.bold : fallback.bold,
        italic: typeof value.italic === 'boolean' ? value.italic : fallback.italic,
    };
}

/** Accept older snapshots with one shared style as well as per-speaker styles. */
export function normalizeDesktopSubtitleAppearance(appearance) {
    const value = appearance ?? {};
    const self = normalizeStyle(value.self ?? value, defaultStyle);
    const peer = normalizeStyle(value.peer ?? {}, self);
    return { opacity: bounded(value.opacity, 1, 0.2, 1), self, peer };
}

function readStyle(settings, prefix) {
    return {
        fontFamily: settings[prefix + '_font_family'],
        fontSize: settings[prefix + '_font_size'],
        color: settings[prefix + '_font_color'],
        align: settings[prefix + '_align'],
        bold: settings[prefix + '_font_bold'],
        italic: settings[prefix + '_font_italic'],
    };
}

export function readDesktopSubtitleAppearance(settings = {}) {
    return normalizeDesktopSubtitleAppearance({
        opacity: settings.desktop_subtitle_opacity,
        self: readStyle(settings, 'desktop_subtitle'),
        peer: readStyle(settings, 'desktop_subtitle_peer'),
    });
}

/** Materialize the previous shared style before either speaker's controls can edit it. */
export function migrateDesktopSubtitleSettings(settings) {
    const { peer } = readDesktopSubtitleAppearance(settings);
    return {
        ...settings,
        desktop_subtitle_peer_font_family: peer.fontFamily,
        desktop_subtitle_peer_font_size: peer.fontSize,
        desktop_subtitle_peer_font_color: peer.color,
        desktop_subtitle_peer_align: peer.align,
        desktop_subtitle_peer_font_bold: peer.bold,
        desktop_subtitle_peer_font_italic: peer.italic,
    };
}
