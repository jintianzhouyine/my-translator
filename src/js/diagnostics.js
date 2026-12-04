// These stable categories remain searchable alongside native-redacted popup details.
export function classifyDiagnosticReason(message) {
    const text = String(message?.message || message || '');
    if (/\b(?:401|403)\b|InvalidApiKey|invalid[_ -]?api[_ -]?key|unauthori[sz]ed|forbidden|鉴权|密钥.*(?:无效|错误)/i.test(text)) return 'auth';
    if (/\b402\b|insufficient[_ -]?(?:quota|balance)|quota.?exhaust|余额|欠费/i.test(text)) return 'quota';
    if (/\b429\b|throttl|rate.?limit|限流|过于频繁/i.test(text)) return 'rate_limit';
    if (/\b(?:400|422)\b|InvalidParam|invalid[_ -]?(?:parameter|argument|workspace|payload)|配置错误|参数.*无效/i.test(text)) return 'configuration';
    if (/backpressure|积压/i.test(text)) return 'backpressure';
    if (/音频采集|capture|microphone|麦克风/i.test(text)) return 'capture';
    if (/译音输出|输出设备|恢复系统.*设备|playback/i.test(text)) return 'output';
    if (/timeout|timed.?out|超时/i.test(text)) return 'timeout';
    if (/\b5\d\d\b|ServiceUnavailable|ModelServiceFailed/i.test(text)) return 'provider';
    if (/连接|断开|network|socket|ECONN|connection|\b1006\b/i.test(text)) return 'network';
    return 'unknown';
}

const EVENTS = new Set(['app_started', 'live_started', 'live_paused', 'live_failed', 'state_changed', 'retry_scheduled', 'warning', 'error']);
const FIELDS = {
    engine: ['app', 'soniox', 'openai', 'qwen', 'local'],
    source: ['system', 'microphone', 'both'],
    direction: ['inbound', 'outbound', 'none'],
    state: ['recovering', 'connecting', 'connected', 'disconnected', 'error', 'stopping'],
    reason: ['auth', 'quota', 'rate_limit', 'configuration', 'backpressure', 'capture', 'output', 'timeout', 'network', 'provider', 'unknown', 'requested', 'auto_failure', 'app_exit'],
    mode: ['caption', 'duplex'],
};

// Provider response bodies may echo the request. Only a recognized public error
// code is useful enough to copy out of that body before dropping it.
function providerErrorCode(body) {
    try {
        const response = JSON.parse(body);
        const code = response?.error?.code ?? response?.code;
        if (typeof code !== 'string' && typeof code !== 'number') return '';
        const known = /^(?:[1-5]\d{2}|InvalidApiKey|InvalidParameter|InvalidArgument|BadRequest|Unauthorized|Forbidden|ModelServiceFailed|ServiceUnavailable|InternalServerError|InternalError|Throttling(?:\.RateQuota)?|RateLimitExceeded|invalid_request_error|invalid_api_key|insufficient_quota|rate_limit_exceeded|server_error)$/i;
        return known.test(String(code)) ? ' (code ' + code + ')' : '';
    } catch {
        return '';
    }
}

// Keep obvious private suffixes (bodies, credentials, filenames and subsequent
// lines) out of the asynchronous IPC queue. The native writer also checks the
// system's actual settings, unknown credential formats, and untrusted IPC calls.
function popupDetail(text, settings) {
    if (text.length > 16384) return '错误详情过长，已省略';
    const privateValues = Object.entries(settings || {}).filter(([key, value]) =>
        /(?:_api_key|^tiktok_session_id|^qwen_workspace_id|^qwen_.+_device|^local_tts_models_dir)$/.test(key)
        && typeof value === 'string' && value.trim()
    ).map(([, value]) => value.trim()).sort((a, b) => b.length - a.length);
    for (const value of privateValues) text = text.replaceAll(value, '[redacted]');
    const privateStart = /[\r\n\u0085\u2028\u2029{]|(?:https?|wss?|file):\/\/|[a-z]:[\/\\]|\\\\|(?:^|[\s=:：（(])(?:~?\/|\.\.?\/)|\b(?:sk[-_]|AIza|AKIA|Bearer\s+|Basic\s+)|\b(?:authorization|cookie|api[ _-]?key|session[_-]?id|token|password|secret|body|payload|text|transcript|prompt|content|input|audio|pcm)\s*[=:：]|(?:^|[\s：:,，;；])(?:密码|密钥|请求体|字幕|原文|译文)\s*[=:：]/i;
    const marker = text.match(privateStart);
    if (!marker) return text;
    const label = /[=:：]$/.test(marker[0]) ? marker[0] : marker[0].match(/^[ \t=:：（(]/)?.[0] || '';
    const prefix = text.slice(0, marker.index) + label + '[redacted]';
    if (marker[0] === '{') return prefix + providerErrorCode(text.slice(marker.index));
    const tail = text.slice(marker.index).split(/[\r\n\u0085\u2028\u2029]/, 1)[0];
    const code = tail.match(/[（(](?:os error|error code|code|errno|HRESULT|HTTP|WebSocket)\s*[:=]?\s*(?:0x[0-9a-f]{1,8}|[0-9]{1,5})[)）]$/i);
    return prefix + (code ? ' ' + code[0] : '');
}

export class DiagnosticLogger {
    constructor({ invoke, context = () => ({}), getSettings = () => ({}), maxPending = 64, timeoutMs = 2000 }) {
        Object.assign(this, { invoke, context, getSettings, maxPending, timeoutMs });
        this._tail = Promise.resolve();
        this._pending = 0;
    }

    record(event, details = {}, popupText = '') {
        if (!EVENTS.has(event) || this._pending >= this.maxPending) return Promise.resolve();
        const entry = { event };
        try {
            const input = { ...this.context(), ...details };
            for (const [field, allowed] of Object.entries(FIELDS)) {
                if (allowed.includes(input[field])) entry[field] = input[field];
            }
            for (const [field, maximum] of [['attempt', 3], ['generation', Number.MAX_SAFE_INTEGER]]) {
                if (Number.isSafeInteger(input[field]) && input[field] >= 0 && input[field] <= maximum) entry[field] = input[field];
            }
            if (popupText && (event === 'warning' || event === 'retry_scheduled')) {
                entry.detail = popupDetail(popupText, this.getSettings());
            }
        } catch { return Promise.resolve(); }
        this._pending++;
        this._tail = this._tail.then(async () => {
            let timer;
            try {
                await Promise.race([
                    Promise.resolve().then(() => this.invoke('write_diagnostic_event', { entry })),
                    new Promise(resolve => { timer = setTimeout(resolve, this.timeoutMs); }),
                ]);
            } catch { /* A full disk or unavailable log directory must not stop translation. */ }
            finally { clearTimeout(timer); this._pending--; }
        });
        return this._tail;
    }

    notice(message, details = {}) {
        try {
            const text = String(message?.message || message || '');
            const retry = /正在.*重连|reconnecting/i.test(text);
            const attempt = retry ? Number(text.match(/[（(]([1-3])\s*\/\s*3[）)]/)?.[1]) : undefined;
            return this.record(retry ? 'retry_scheduled' : 'warning', {
                ...details, reason: classifyDiagnosticReason(text), attempt,
            }, details.includeDetail === true ? text : undefined);
        } catch { return Promise.resolve(); }
    }

    flush() { return this._tail; }
}
