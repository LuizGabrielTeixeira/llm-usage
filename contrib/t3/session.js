/*
 * Antigravity session policy and age labels for the T3 bridge.
 *
 * The agy CLI and T3 Code share one Google session: T3 keeps it alive and both
 * read the credentials the CLI already has on disk. So when T3 reports the
 * provider as authenticated there is nothing left to connect, and the bridge may
 * poll it without the extension's "Automatically refresh Antigravity" switch -
 * that switch exists because the Shell cannot tell whether a hidden `agy` run
 * would open a browser to sign in, and it cannot see T3's cache.
 *
 * When T3 knows the provider is signed out the bridge must not spawn `agy` at
 * all, for the same reason. When T3 has no cache at all (app not installed, or
 * Antigravity never used there) the user's switch decides, which keeps the old
 * behaviour for everybody else.
 */

import GLib from 'gi://GLib';

export const SESSION = {
    AUTHENTICATED: 'authenticated',
    SIGNED_OUT: 'signed-out',
    UNKNOWN: 'unknown',
};

/* Below this age a reading needs no explanation; it is simply current. */
export const FRESH_SECONDS = 300;

/* Above this age a stamp in the heading stops helping and starts misleading. */
export const KEEP_SECONDS = 3600;

/** T3 keeps one cache file per provider under <T3CODE_HOME>/caches. */
export function antigravityCachePath({t3Home = null, env = null} = {}) {
    const lookup = env ?? (name => GLib.getenv(name));
    const home = t3Home ?? lookup('T3CODE_HOME') ??
        GLib.build_filenamev([GLib.get_home_dir(), '.t3']);
    return GLib.build_filenamev([home, 'caches', 'antigravity.json']);
}

/**
 * Reads only the fields that carry no credentials: install state, auth status
 * and version. Any unreadable or unexpected cache stays UNKNOWN on purpose -
 * guessing "signed out" would hide a working provider from the panel.
 */
export function readAntigravitySession({path = antigravityCachePath()} = {}) {
    let contents = null;
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return {state: SESSION.UNKNOWN, detail: 'no cache'};
        contents = new TextDecoder().decode(bytes);
    } catch (e) {
        return {state: SESSION.UNKNOWN, detail: 'unreadable cache'};
    }

    let data = null;
    try {
        data = JSON.parse(contents);
    } catch (e) {
        data = null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return {state: SESSION.UNKNOWN, detail: 'malformed cache'};

    if (data.installed === false)
        return {state: SESSION.UNKNOWN, detail: 'not installed for t3'};

    const status = typeof data.auth?.status === 'string' ? data.auth.status : null;
    if (status === 'authenticated')
        return {state: SESSION.AUTHENTICATED, detail: 't3 session'};

    return {
        state: SESSION.SIGNED_OUT,
        detail: status ? `t3 reports ${status}` : 't3 reports no session',
    };
}

/** Whether a background poll may run, and the reason shown by /health. */
export function antigravityPolicy({session, autoRefresh = false} = {}) {
    const state = session?.state ?? SESSION.UNKNOWN;
    if (state === SESSION.AUTHENTICATED)
        return {include: true, reason: 'session'};
    if (state === SESSION.SIGNED_OUT)
        return {include: false, reason: session?.detail ?? 'signed-out'};
    return autoRefresh
        ? {include: true, reason: 'opt-in'}
        : {include: false, reason: 'opt-in-off'};
}

/**
 * Ages an account heading instead of hiding the block: a number the user saw
 * five minutes ago is still useful, and saying how old it is costs one suffix
 * in the place the eye already lands. Returns keep=false once the reading is
 * too old to represent the current window.
 */
export function agedAccountLabel(label, ageSeconds) {
    if (!Number.isFinite(ageSeconds) || ageSeconds < FRESH_SECONDS)
        return {label, keep: true};

    if (ageSeconds >= KEEP_SECONDS)
        return {label, keep: false, expired: true};

    const minutes = Math.max(1, Math.round(ageSeconds / 60));
    return {label: `${label} · ${minutes} min ago`, keep: true};
}
