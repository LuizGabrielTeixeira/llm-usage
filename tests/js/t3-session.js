/*
 * Antigravity session policy tests for the T3 bridge.
 *
 * Run with: gjs -m tests/js/t3-session.js
 * Fixtures mirror the cache T3 writes under $T3CODE_HOME/caches, reduced to the
 * fields the bridge is allowed to read (install state, auth status, version).
 */
import GLib from 'gi://GLib';
import System from 'system';

import {
    SESSION,
    FRESH_SECONDS,
    KEEP_SECONDS,
    antigravityCachePath,
    readAntigravitySession,
    antigravityPolicy,
    agedAccountLabel,
} from '../../contrib/t3/session.js';

let passed = 0;
let failed = 0;

function check(name, cond) {
    if (cond) {
        passed += 1;
    } else {
        failed += 1;
        printerr(`FAIL: ${name}\n`);
    }
}

function tempHome() {
    return GLib.dir_make_tmp('llm-usage-t3-XXXXXX');
}

function writeCache(home, payload) {
    const dir = GLib.build_filenamev([home, 'caches']);
    GLib.mkdir_with_parents(dir, 0o700);
    const path = GLib.build_filenamev([dir, 'antigravity.json']);
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    GLib.file_set_contents(path, text);
    return path;
}

const cacheHome = tempHome();

/* ---------------- cache location ---------------- */

check('cache path honours an explicit home',
    antigravityCachePath({t3Home: '/tmp/t3'}) === '/tmp/t3/caches/antigravity.json');

check('cache path honours T3CODE_HOME',
    antigravityCachePath({env: name => (name === 'T3CODE_HOME' ? '/tmp/env-t3' : null)}) ===
    '/tmp/env-t3/caches/antigravity.json');

/* ---------------- session states ---------------- */

{
    const path = writeCache(cacheHome, {
        installed: true,
        version: '1.5.17',
        auth: {status: 'authenticated', type: 'oauth-personal', label: 'Google account'},
    });
    const session = readAntigravitySession({path});
    check('authenticated cache is recognised', session.state === SESSION.AUTHENTICATED);
    check('session reading carries no credentials',
        Object.keys(session).sort().join(',') === 'detail,state');
}

{
    const path = writeCache(cacheHome, {installed: true, auth: {status: 'unauthenticated'}});
    check('signed-out cache is recognised',
        readAntigravitySession({path}).state === SESSION.SIGNED_OUT);
}

{
    const path = writeCache(cacheHome, {installed: false, auth: {status: 'unauthenticated'}});
    check('a provider T3 never installed stays unknown',
        readAntigravitySession({path}).state === SESSION.UNKNOWN);
}

{
    const path = writeCache(cacheHome, '{"installed": true, "auth":');
    check('malformed cache stays unknown',
        readAntigravitySession({path}).state === SESSION.UNKNOWN);
}

{
    const path = writeCache(cacheHome, '[]');
    check('non-object cache stays unknown',
        readAntigravitySession({path}).state === SESSION.UNKNOWN);
}

check('missing cache stays unknown',
    readAntigravitySession({path: GLib.build_filenamev([cacheHome, 'nope.json'])}).state ===
    SESSION.UNKNOWN);

/* ---------------- policy ---------------- */

const authenticated = {state: SESSION.AUTHENTICATED, detail: 't3 session'};
const signedOut = {state: SESSION.SIGNED_OUT, detail: 't3 reports unauthenticated'};
const unknown = {state: SESSION.UNKNOWN, detail: 'no cache'};

check('live session wins over the switch being off',
    antigravityPolicy({session: authenticated, autoRefresh: false}).include === true);

check('live session is reported as a session',
    antigravityPolicy({session: authenticated, autoRefresh: false}).reason === 'session');

check('signed-out session blocks the poll even with the switch on',
    antigravityPolicy({session: signedOut, autoRefresh: true}).include === false);

check('signed-out reason comes from T3',
    antigravityPolicy({session: signedOut, autoRefresh: true}).reason === signedOut.detail);

check('unknown session follows the switch when it is on',
    antigravityPolicy({session: unknown, autoRefresh: true}).include === true);

check('unknown session follows the switch when it is off',
    antigravityPolicy({session: unknown, autoRefresh: false}).include === false);

check('missing session object still answers',
    antigravityPolicy({}).include === false);

/* ---------------- age labels ---------------- */

check('fresh reading keeps its heading',
    agedAccountLabel('Antigravity', 0).label === 'Antigravity');

check('a reading below the freshness threshold keeps its heading',
    agedAccountLabel('Antigravity', FRESH_SECONDS - 1).label === 'Antigravity');

{
    const aged = agedAccountLabel('Antigravity', 600);
    check('a ten minute old reading is dated', aged.label === 'Antigravity · 10 min ago');
    check('a ten minute old reading is still served', aged.keep === true);
}

check('one minute is never reported as zero',
    agedAccountLabel('Antigravity', FRESH_SECONDS + 1).label === 'Antigravity · 5 min ago');

check('a reading older than an hour is dropped',
    agedAccountLabel('Antigravity', KEEP_SECONDS).keep === false);

check('an absurd age is still dropped',
    agedAccountLabel('Antigravity', KEEP_SECONDS * 24).keep === false);

check('missing age keeps the heading',
    agedAccountLabel('Antigravity', null).label === 'Antigravity');

GLib.spawn_command_line_sync(`rm -rf ${cacheHome}`);

console.log(`JS-T3-SESSION-TESTS: ${passed}/${passed + failed} passed`);
System.exit(failed > 0 ? 1 : 0);
