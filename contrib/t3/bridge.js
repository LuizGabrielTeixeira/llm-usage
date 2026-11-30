/*
 * T3 Code usage bridge: exposes this extension's provider pipeline as a T3
 * Code HTTP quota source (docs/user/usage.md, "Connect an HTTP quota source").
 *
 *   gjs -m contrib/t3/bridge.js --json      # one shot, prints the payload
 *   gjs -m contrib/t3/bridge.js             # serves GET /quota on :3765
 *
 * Options: --port <n> (default 3765), --ttl <seconds> (default 90, staleness
 * before a background refresh), --verbose (log every request).
 *
 * Read-only by design: it makes the same requests the extension already makes,
 * with the credentials the agents already have on disk. Nothing is written to
 * T3, no token is served, and the listener binds 127.0.0.1 only.
 *
 * Selectors, money and request counts have no field in T3's contract, so they
 * travel inside the window label: "Premium Interactions · 8/200 requests".
 *
 * Antigravity follows the session T3 already keeps (contrib/t3/session.js). A
 * provider that cannot be measured is served from its last good reading, with
 * the age in the account heading, instead of vanishing from the panel.
 */
import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Soup from 'gi://Soup';
import System from 'system';

import {ProviderCoordinator} from '../../lib/coordinator.js';
import {STATUS} from '../../lib/contract.js';
import {settings, sourcesForRefresh} from '../../tools/standalone.js';
import {
    SESSION,
    antigravityCachePath,
    antigravityPolicy,
    agedAccountLabel,
    readAntigravitySession,
} from './session.js';

const DEFAULT_PORT = 3765;
const DEFAULT_TTL_SECONDS = 90;
/* T3 Code aborts a quota read after 10s; stay well inside that. */
const HOLD_BEFORE_DATA_SECONDS = 8;
/* Antigravity windows last five hours and a week: a five-minute floor removes
 * three spawns out of four without any visible difference in the panel. */
const ANTIGRAVITY_MIN_INTERVAL_MS = 300 * 1000;

/* ---------------------------------------------------------------- */
/* contract                                                         */
/* ---------------------------------------------------------------- */

const PROVIDERS = [
    {id: 'codex', label: 'Codex'},
    {id: 'antigravity', label: 'Antigravity'},
    {id: 'copilot', label: 'GitHub Copilot'},
    {id: 'mistral', label: 'Mistral'},
    {id: 'claude', label: 'Claude'},
];

function round1(value) {
    return Math.round(value * 10) / 10;
}

/** T3 accepts only `session`, `weekly`, `monthly` or `other`. */
function windowKind(win) {
    if (win.periodKind === 'monthly')
        return 'monthly';
    if (win.periodSeconds === 5 * 3600)
        return 'session';
    if (win.periodSeconds === 7 * 24 * 3600)
        return 'weekly';

    const name = `${win.name ?? ''}`.toLowerCase();
    if (/5[\s-]?hour|session|rolling/.test(name))
        return 'session';
    if (/week|7[\s-]?day/.test(name))
        return 'weekly';
    if (/month|budget/.test(name))
        return 'monthly';
    return 'other';
}

/** Selectors the contract cannot express are appended here. */
function windowLabel(win) {
    const parts = [win.name || 'Quota'];

    if (win.unlimited) {
        parts.push('unlimited');
    } else if (win.unit === 'currency' && Number.isFinite(win.totalAmount) && win.totalAmount > 0) {
        const used = Number.isFinite(win.usedAmount) ? win.usedAmount : 0;
        parts.push(`${win.currency ?? 'EUR'} ${used.toFixed(2)} / ${win.totalAmount.toFixed(2)}`);
    }

    if (win.requests && Number.isFinite(win.requests.entitlement) && win.requests.entitlement > 0) {
        const used = Number.isFinite(win.requests.used) ? win.requests.used : null;
        if (used !== null)
            parts.push(`${used}/${win.requests.entitlement} requests`);
    }

    return parts.join(' · ');
}

/**
 * A reset in the past means "not reported" (Antigravity answers 1970 for its
 * unused groups), and T3 would render that as a countdown to nowhere.
 */
function resetIso(value) {
    if (!value)
        return null;
    const parsed = Date.parse(`${value}`);
    if (Number.isNaN(parsed) || parsed <= Date.now())
        return null;
    return new Date(parsed).toISOString();
}

function toWindow(win, index, seenIds) {
    if (!win || typeof win !== 'object')
        return null;

    const unlimited = win.unlimited === true;
    const used = unlimited ? 0 : win.usedPercent;
    if (!unlimited && !Number.isFinite(used))
        return null; // unknown usage must not render as a clean 0%

    // Generate a public identifier without forwarding a provider's bucket ID.
    const base = (win.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '').slice(0, 80) || `w${index}`;
    let id = base;
    let suffix = 2;
    while (seenIds.has(id))
        id = `${base}-${suffix++}`;
    seenIds.add(id);

    const window = {
        id,
        kind: windowKind(win),
        label: windowLabel(win),
        usedPercent: round1(Math.min(100, Math.max(0, used))),
    };

    const resetsAt = resetIso(win.resetsAt);
    if (resetsAt)
        window.resetsAt = resetsAt;

    return window;
}

function toAccount(provider, snap) {
    if (!snap || snap.status !== 'ok')
        return null;

    const seenIds = new Set();
    const showAdditional = settings.get_boolean('show-additional-limits');
    const entries = (snap.windows ?? []).filter(win => showAdditional || !win.additional);
    if (showAdditional) {
        for (const group of snap.extras?.additional ?? []) {
            for (const win of [group.primary, group.secondary]) {
                if (win)
                    entries.push({...win, name: `${group.name} — ${win.name}`});
            }
        }
    }
    const windows = entries
        .map((win, index) => toWindow(win, index, seenIds))
        .filter(win => win !== null);

    if (windows.length === 0)
        return null;

    return {id: provider.id, label: provider.label, windows};
}

/* ---------------------------------------------------------------- */
/* sources                                                          */
/* ---------------------------------------------------------------- */

class Store {
    constructor({ttlSeconds, background}) {
        this._ttl = ttlSeconds;
        this._background = background;
        this._sources = [];
        this._snapshots = new Map();
        this._lastGood = new Map(); // id -> {snap, at}: last reading worth serving
        this._lastAttemptAt = new Map();
        this._states = new Map(); // id -> {state, reason}, for /health and one log line
        this._session = {state: SESSION.UNKNOWN, detail: 'not read'};
        this._pending = new Set();
        this._waiters = [];
        this._checkedAt = 0;
    }

    get isRefreshing() {
        return this._pending.size > 0;
    }

    get hasData() {
        return this._checkedAt > 0;
    }

    get isStale() {
        return Date.now() - this._checkedAt > this._ttl * 1000;
    }

    refresh() {
        if (this.isRefreshing)
            return;

        this._releaseSources();
        if (this._background)
            this._session = readAntigravitySession({path: antigravityCachePath()});
        this._sources = sourcesForRefresh({include: id => this._include(id)});
        this._pending = new Set(this._sources.map(({id}) => id));
        if (!this._pending.size) {
            this._settle();
            return;
        }
        this._coordinator = new ProviderCoordinator({
            sources: this._sources,
            onUpdate: (id, snap) => {
                this._snapshots.set(id, snap);
                this._pending.delete(id);
                if (snap?.status === STATUS.OK)
                    this._lastGood.set(id, {snap, at: Date.now()});
                this._noteState(id, snap);
                if (!this.isRefreshing)
                    this._settle();
            },
        });
        this._coordinator.refreshAll();
    }

    /**
     * Antigravity is the only provider whose background poll needs a decision:
     * it spawns a CLI that may open a browser when there is no session. T3's
     * cache answers that question better than a switch, so it wins when known.
     */
    _include(id) {
        if (!this._background || id !== 'antigravity')
            return true;

        const policy = antigravityPolicy({
            session: this._session,
            autoRefresh: settings.get_boolean('antigravity-auto-refresh'),
        });
        if (!policy.include) {
            this._setState('antigravity', 'skipped', policy.reason);
            return false;
        }

        const last = this._lastAttemptAt.get('antigravity') ?? 0;
        if (this._lastGood.has('antigravity') &&
            Date.now() - last < ANTIGRAVITY_MIN_INTERVAL_MS) {
            this._setState('antigravity', 'cached', 'min-interval');
            return false;
        }

        this._lastAttemptAt.set('antigravity', Date.now());
        return true;
    }

    _setState(id, state, reason = null) {
        const previous = this._states.get(id);
        this._states.set(id, {state, reason});
        if (previous && previous.state === state && previous.reason === reason)
            return;
        printerr(`t3-usage-bridge: ${id} ${state}${reason ? ` (${reason})` : ''}`);
    }

    _noteState(id, snap) {
        if (!snap || snap.status === STATUS.OK) {
            this._states.set(id, {state: 'ok', reason: null});
            return;
        }
        this._setState(id, snap.status, snap.error?.message ?? null);
    }

    _settle() {
        this._checkedAt = Date.now();

        const waiters = this._waiters;
        this._waiters = [];
        for (const waiter of waiters)
            waiter();
    }

    /** Calls back once a refresh completes, immediately if one is running out. */
    whenReady(callback) {
        if (!this.isRefreshing && this.hasData)
            callback();
        else
            this._waiters.push(callback);
    }

    payload() {
        const accounts = [];
        for (const provider of PROVIDERS) {
            if (!this._providerEnabled(provider.id))
                continue;
            const account = this._accountFor(provider);
            if (account)
                accounts.push(account);
        }
        return {version: 1, accounts};
    }

    _providerEnabled(id) {
        try {
            return settings.get_boolean(`provider-${id}-enabled`);
        } catch (e) {
            return true;
        }
    }

    /**
     * A provider T3 cannot show would otherwise disappear without a trace when
     * its session, network or CLI fails. Its last good reading is better than
     * nothing as long as the heading says how old it is; past an hour the
     * numbers stop describing the current window and the account goes away.
     */
    _accountFor(provider) {
        const snap = this._snapshots.get(provider.id);
        const good = this._lastGood.get(provider.id) ?? null;
        const fresh = snap?.status === STATUS.OK ? {snap, at: Date.now()} : null;
        const chosen = fresh ?? good;
        if (!chosen)
            return null;

        const ageSeconds = Math.max(0, (Date.now() - chosen.at) / 1000);
        const aged = agedAccountLabel(provider.label, fresh ? 0 : ageSeconds);
        if (!aged.keep) {
            this._setState(provider.id, 'dropped', 'older than an hour');
            return null;
        }

        const account = toAccount(provider, chosen.snap);
        if (!account)
            return null;
        return {...account, label: aged.label};
    }

    health() {
        return {
            hasData: this.hasData,
            refreshing: this.isRefreshing,
            pending: [...this._pending],
            accounts: this.payload().accounts.length,
            providers: this._providerHealth(),
        };
    }

    /** Why a provider is missing or old, without exposing any payload. */
    _providerHealth() {
        const now = Date.now();
        const providers = {};
        for (const {id} of PROVIDERS) {
            const state = this._states.get(id) ?? {state: 'unknown', reason: null};
            const good = this._lastGood.get(id);
            providers[id] = {
                state: state.state,
                reason: state.reason,
                ageSeconds: good ? Math.round((now - good.at) / 1000) : null,
            };
        }
        return providers;
    }

    invalidate() {
        this.destroy();
        this._pending.clear();
        this._snapshots.clear();
        this._checkedAt = 0;
        this.refresh();
    }

    destroy() {
        this._releaseSources();
    }

    _releaseSources() {
        this._coordinator?.destroy();
        this._coordinator = null;
        for (const {source} of this._sources)
            source?.destroy?.();
        this._sources = [];
    }
}

/* ---------------------------------------------------------------- */
/* modes                                                            */
/* ---------------------------------------------------------------- */

function parseArgs(argv) {
    const options = {json: false, verbose: false, port: DEFAULT_PORT, ttl: DEFAULT_TTL_SECONDS};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--json')
            options.json = true;
        else if (arg === '--verbose')
            options.verbose = true;
        else if (arg === '--port')
            options.port = Number(argv[++i]);
        else if (arg === '--ttl')
            options.ttl = Number(argv[++i]);
        else
            throw new Error('Unknown option. Use --port, --ttl, --json or --verbose.');
    }
    if (!Number.isInteger(options.port) || options.port <= 0 || options.port > 65535)
        throw new Error(`invalid --port ${options.port}`);
    if (!Number.isInteger(options.ttl) || options.ttl <= 0)
        throw new Error(`invalid --ttl ${options.ttl}`);
    return options;
}

function respond(message, status, body) {
    message.set_status(status, null);
    message.set_response('application/json', Soup.MemoryUse.COPY,
                         new TextEncoder().encode(body));
}

function runJson(store) {
    const loop = new GLib.MainLoop(null, false);
    store.refresh();
    store.whenReady(() => {
        const payload = store.payload();
        print(JSON.stringify(payload, null, 2));
        loop.quit();
    });
    if (store.isRefreshing)
        loop.run();
    store.destroy();
    System.exit(0);
}

function runServer(store, {port, verbose}) {
    const loop = new GLib.MainLoop(null, false);
    const server = new Soup.Server();

    const handleQuota = message => {
        if (verbose)
            printerr('t3-usage-bridge: GET /quota');
        if (store.hasData) {
            respond(message, 200, JSON.stringify(store.payload()));
            return;
        }

        /* Before the first refresh there is nothing to publish. Holding the
         * answer is better than an empty source, but T3 gives up after 10s, so
         * the wait is capped: whatever answered by then is what gets sent.
         * Soup needs the message paused, otherwise returning without a status
         * answers 500. */
        message.pause();
        let timerId = null;
        let answered = false;
        const finish = () => {
            if (answered)
                return;
            answered = true;
            if (timerId !== null) {
                GLib.source_remove(timerId);
                timerId = null;
            }
            try {
                respond(message, 200, JSON.stringify(store.payload()));
            } finally {
                message.unpause();
            }
        };
        timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, HOLD_BEFORE_DATA_SECONDS, () => {
            timerId = null;
            finish();
            return GLib.SOURCE_REMOVE;
        });
        store.whenReady(finish);
    };

    server.add_handler(null, (_server, message, path) => {
        if (!['/quota', '/health'].includes(path))
            return respond(message, 404, '{}');
        if (message.get_method() !== 'GET')
            return respond(message, 405, '{}');
        const headers = message.get_request_headers();
        if (headers.get_one('Host') !== `127.0.0.1:${port}` || headers.get_one('Origin'))
            return respond(message, 403, '{}');
        message.get_response_headers().append('Cache-Control', 'no-store');
        if (path === '/health')
            return respond(message, 200, JSON.stringify(store.health()));
        handleQuota(message);
    });

    if (!server.listen_local(port, Soup.ServerListenOptions.IPV4_ONLY)) {
        printerr(`t3-usage-bridge: could not listen on 127.0.0.1:${port}`);
        System.exit(1);
    }
    printerr(`t3-usage-bridge: listening on http://127.0.0.1:${port}/quota`);

    const changed = settings.connect('changed', (_settings, key) => {
        if (key.startsWith('provider-') || key.endsWith('-firefox-enabled') ||
            ['proxy-url', 'antigravity-auto-refresh', 'show-additional-limits'].includes(key))
            store.invalidate();
    });

    /* First refresh starts now so the first poll already has numbers. */
    store.refresh();
    store.whenReady(() => printerr('t3-usage-bridge: first refresh done'));

    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
        if (store.isStale && !store.isRefreshing)
            store.refresh();
        return GLib.SOURCE_CONTINUE;
    });

    for (const signal of [2, 15]) {
        GLibUnix.signal_add(GLib.PRIORITY_DEFAULT, signal, () => {
            printerr('t3-usage-bridge: stopping');
            server.disconnect();
            loop.quit();
            return GLib.SOURCE_REMOVE;
        });
    }

    loop.run();
    settings.disconnect(changed);
    store.destroy();
    System.exit(0);
}

function main() {
    const options = parseArgs(System.programArgs);
    const store = new Store({ttlSeconds: options.ttl, background: !options.json});

    if (options.json)
        runJson(store);
    else
        runServer(store, options);
}

main();
