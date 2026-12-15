const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Extrait le corps d'une fonction nommée (accolades équilibrées), comme V1.2.2.
function extractFunction(source, signature) {
    const start = source.indexOf(signature);
    assert.notEqual(start, -1, `signature introuvable : ${signature}`);
    let parenDepth = 0;
    let paramsClosed = -1;
    for (let i = source.indexOf('(', start); i < source.length; i++) {
        if (source[i] === '(') parenDepth++;
        else if (source[i] === ')') {
            parenDepth--;
            if (parenDepth === 0) { paramsClosed = i; break; }
        }
    }
    assert.notEqual(paramsClosed, -1, `liste de paramètres non fermée : ${signature}`);
    const braceStart = source.indexOf('{', paramsClosed);
    let depth = 0;
    for (let i = braceStart; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    assert.fail(`accolades non équilibrées pour : ${signature}`);
}

// --- Correctif 1 : la synchro auto n'ouvre plus un conflit à chaque autosave ----

function buildSyncHarness({ stored = {}, client = null, localSaveRef = { current: null } } = {}) {
    const store = new Map(Object.entries(stored));
    const notifications = [];

    const window = {
        t: value => value,
        DUNGEONS_SUPABASE_CONFIG: { url: 'https://test.supabase.co', anonKey: 'a'.repeat(30) },
        location: { search: '', origin: 'https://game.test', pathname: '/index.html' },
        history: { replaceState() {} },
        addEventListener() {},
        getDeviceId: () => 'test-device',
        getSupabaseClient: async () => client
    };

    const localStorageStub = new Proxy({}, {
        get(_target, prop) {
            if (prop === 'getItem') return key => (store.has(key) ? store.get(key) : null);
            if (prop === 'setItem') return (key, value) => store.set(key, String(value));
            if (prop === 'removeItem') return key => store.delete(key);
            if (prop === 'key') return index => [...store.keys()][index] ?? null;
            if (prop === 'length') return store.size;
            return store.has(prop) ? store.get(prop) : undefined;
        },
        has(_target, prop) { return store.has(prop); },
        ownKeys() { return [...store.keys()]; },
        getOwnPropertyDescriptor(_target, prop) {
            if (store.has(prop)) return { configurable: true, enumerable: true, value: store.get(prop) };
            return undefined;
        }
    });

    const sandbox = {
        __supabaseEsm: { createClient: () => client },
        window,
        navigator: { onLine: true },
        localStorage: localStorageStub,
        sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        crypto: { randomUUID: () => 'test-uuid' },
        performance,
        console: { error() {}, warn() {}, log() {} },
        setTimeout: () => 0,
        clearTimeout() {},
        setInterval: () => 0,
        clearInterval() {},
        URLSearchParams,
        confirm: () => true,
        showNotification: message => notifications.push(message),
        readSaveRecordWithFallback: async () => (localSaveRef.current ? JSON.stringify(localSaveRef.current) : null),
        persistSaveRecord: async () => true,
        loadGameSave: () => true,
        saveGameAndWait: async () => true,
        resetGameData() {},
        validateImportedSave: () => true,
        renderOwnedSkins() {},
        renderPhase3() {},
        document: {
            readyState: 'complete',
            addEventListener() {},
            getElementById: () => null
        }
    };
    for (const name of ['readSaveRecordWithFallback', 'persistSaveRecord', 'loadGameSave', 'saveGameAndWait',
        'resetGameData', 'validateImportedSave', 'renderOwnedSkins', 'renderPhase3', 'showNotification']) {
        sandbox.window[name] = sandbox[name];
    }
    vm.createContext(sandbox);
    vm.runInContext(read('js/cloud-sync.js'), sandbox);
    return { window, store, notifications, localSaveRef };
}

function makeMutableClient() {
    const state = { cloudRow: null };
    const calls = { upserts: [], historyInserts: [] };
    const client = {
        auth: {
            getUser: async () => ({ data: { user: { id: 'user-1', email: 'player@example.test' } } }),
            getSession: async () => ({ data: { session: null } }),
            onAuthStateChange() {},
            signOut: async () => ({ error: null })
        },
        from(table) {
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle: async () => ({ data: state.cloudRow, error: null }),
                upsert: async payload => {
                    calls.upserts.push({ table, payload });
                    state.cloudRow = {
                        save_data: payload.save_data,
                        checksum: payload.checksum,
                        updated_at: payload.updated_at
                    };
                    return { error: null };
                },
                insert: async payload => {
                    calls.historyInserts.push({ table, payload });
                    return { error: null };
                }
            };
        },
        rpc: async () => ({ error: null })
    };
    return { client, calls, state };
}

test('V123-1: local progress since the last upload syncs without a conflict screen', async () => {
    const { client } = makeMutableClient();
    const localSaveRef = { current: { saveVersion: 13, gold: 10, savedAt: '2026-12-15T10:00:00.000Z' } };
    const { window } = buildSyncHarness({ client, localSaveRef });

    // Premier envoi : le nuage est vide, l'upload est référencé.
    await window.CloudSync.syncNow({ direction: 'auto' });

    // Le joueur rejoue et l'autosave déclenche une nouvelle synchro 4 s plus tard :
    // seul le local a changé, le nuage correspond à ce que cet appareil a écrit.
    localSaveRef.current = { saveVersion: 13, gold: 55, savedAt: '2026-12-15T10:05:00.000Z' };
    const result = await window.CloudSync.syncNow({ direction: 'auto' });
    assert.equal(result.action, 'upload', 'a local-only change must upload silently');
    assert.equal(window.CloudSync.status, 'idle', 'no conflict screen for a local-only change');
});

test('V123-1: a cloud save diverged by another device still triggers the conflict screen', async () => {
    const { client, state } = makeMutableClient();
    const localSaveRef = { current: { saveVersion: 13, gold: 10, savedAt: '2026-12-15T10:00:00.000Z' } };
    const { window } = buildSyncHarness({ client, localSaveRef });

    await window.CloudSync.syncNow({ direction: 'auto' });

    // Un autre appareil a écrasé le nuage entre-temps (checksum inconnu de cet appareil).
    state.cloudRow = {
        save_data: { saveVersion: 13, gold: 999, savedAt: '2026-12-15T12:00:00.000Z' },
        checksum: 'deadbeef',
        updated_at: '2026-12-15T12:00:00.000Z'
    };
    localSaveRef.current = { saveVersion: 13, gold: 55, savedAt: '2026-12-15T10:05:00.000Z' };
    await assert.rejects(
        () => window.CloudSync.syncNow({ direction: 'auto' }),
        /CONFLICT_DETECTED/,
        'a divergent cloud row must open the conflict screen'
    );
    assert.ok(window.CloudSync.pendingConflict, 'the conflict is offered to the player');
});

test('V123-1: a manual upload overwrites the cloud this device wrote without a conflict', async () => {
    const { client } = makeMutableClient();
    const localSaveRef = { current: { saveVersion: 13, gold: 10, savedAt: '2026-12-15T10:00:00.000Z' } };
    const { window } = buildSyncHarness({ client, localSaveRef });

    await window.CloudSync.syncNow({ direction: 'auto' });
    localSaveRef.current = { saveVersion: 13, gold: 55, savedAt: '2026-12-15T10:05:00.000Z' };
    const result = await window.CloudSync.syncNow({ direction: 'upload' });
    assert.equal(result.action, 'upload');
    assert.equal(window.CloudSync.status, 'idle');
});

// --- Correctif 2 : l'inscription utilise les champs de son propre écran ---------

function buildCloudSaveHarness({ client, screens = {} } = {}) {
    const store = new Map();
    const notifications = [];
    const signUpCalls = [];

    const screenState = new Map(Object.entries(screens));

    const makeScreen = id => ({
        id,
        classList: {
            contains: cls => cls === 'hidden' && screenState.get(id) !== 'visible',
            add() {}, remove() {}
        }
    });

    const inputScreen = {
        'cloud-email': 'cloud-signin-screen',
        'cloud-password': 'cloud-signin-screen',
        'cf-signup-email': 'cloud-signup-screen',
        'cf-signup-password': 'cloud-signup-screen',
        'cf-link-email': 'cloud-guest-screen',
        'cf-link-password': 'cloud-guest-screen'
    };
    const inputValues = new Map();
    const elements = new Map();
    const getElement = id => {
        if (!elements.has(id)) {
            const screenId = inputScreen[id];
            elements.set(id, {
                id,
                value: inputValues.get(id) || '',
                classList: {
                    contains: cls => cls === 'hidden' && screenId && screenState.get(screenId) !== 'visible',
                    add() {}, remove() {}
                },
                closest: selector => (selector === '[id$="-screen"]' && screenId ? makeScreen(screenId) : null)
            });
        }
        return elements.get(id);
    };

    const window = {
        t: value => value,
        DUNGEONS_SUPABASE_CONFIG: { url: 'https://test.supabase.co', anonKey: 'a'.repeat(30) },
        location: { search: '', origin: 'https://game.test', pathname: '/index.html' },
        history: { replaceState() {} },
        addEventListener() {},
        getDeviceId: () => 'test-device',
        getSupabaseClient: async () => client
    };
    const localStorageStub = {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
    };
    const sandbox = {
        __supabaseEsm: { createClient: () => client },
        window,
        navigator: { onLine: true },
        localStorage: localStorageStub,
        sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        crypto: { randomUUID: () => 'test-uuid' },
        performance,
        console: { error() {}, warn() {}, log() {} },
        setTimeout: () => 0,
        clearTimeout() {},
        setInterval: () => 0,
        clearInterval() {},
        URLSearchParams,
        confirm: () => true,
        showNotification: message => notifications.push(message),
        readSaveRecordWithFallback: async () => null,
        persistSaveRecord: async () => true,
        loadGameSave: () => true,
        saveGameAndWait: async () => true,
        resetGameData() {},
        validateImportedSave: () => true,
        renderOwnedSkins() {},
        renderPhase3() {},
        document: {
            readyState: 'complete',
            addEventListener() {},
            getElementById: getElement
        }
    };
    for (const name of ['readSaveRecordWithFallback', 'persistSaveRecord', 'loadGameSave', 'saveGameAndWait',
        'resetGameData', 'validateImportedSave', 'renderOwnedSkins', 'renderPhase3', 'showNotification']) {
        sandbox.window[name] = sandbox[name];
    }
    vm.createContext(sandbox);
    const cloudSaveSource = read('js/cloud-save.js')
        .replace("import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')", 'Promise.resolve(__supabaseEsm)');
    vm.runInContext(cloudSaveSource, sandbox);
    return { window, store, notifications, signUpCalls, inputValues };
}

function makeAuthClient() {
    const signUpCalls = [];
    return {
        signUpCalls,
        client: {
            auth: {
                getUser: async () => ({ data: { user: { id: 'user-1', email: 'player@example.test' } } }),
                getSession: async () => ({ data: { session: null } }),
                onAuthStateChange() {},
                signUp: async payload => {
                    signUpCalls.push(payload);
                    return { data: { session: null, user: null }, error: null };
                },
                signInWithPassword: async payload => {
                    signUpCalls.push(payload);
                    return { data: { session: null, user: null }, error: null };
                }
            },
            from() {
                return {
                    select() { return this; },
                    eq() { return this; },
                    maybeSingle: async () => ({ data: null, error: null }),
                    upsert: async () => ({ error: null }),
                    insert: async () => ({ error: null })
                };
            },
            rpc: async () => ({ error: null })
        }
    };
}

test('V123-2: cloudSignUp uses the signup form, not autofilled login fields', async () => {
    const { client, signUpCalls } = makeAuthClient();
    const { window, inputValues } = buildCloudSaveHarness({ client, screens: { 'cloud-signup-screen': 'visible' } });

    // Le joueur a tenté une connexion (champs remplis, écran masqué depuis), puis
    // ouvre l'écran d'inscription et y saisit ses identifiants.
    inputValues.set('cloud-email', 'old@example.test').set('cloud-password', 'stalepassword');
    inputValues.set('cf-signup-email', 'new@example.test').set('cf-signup-password', 'brandnewpassword');
    await window.cloudSignUp();

    assert.equal(signUpCalls.length, 1);
    assert.equal(signUpCalls[0].email, 'new@example.test', 'the visible signup form must win');
    assert.equal(signUpCalls[0].password, 'brandnewpassword');
});

test('V123-2: cloudLinkGuestAccount uses the guest link form fields', async () => {
    const { client, signUpCalls } = makeAuthClient();
    const { window, inputValues } = buildCloudSaveHarness({ client, screens: { 'cloud-guest-screen': 'visible' } });

    inputValues.set('cloud-email', 'old@example.test').set('cloud-password', 'stalepassword');
    inputValues.set('cf-link-email', 'guest@example.test').set('cf-link-password', 'guestpassword1');
    await window.cloudLinkGuestAccount();

    assert.equal(signUpCalls.length, 1);
    assert.equal(signUpCalls[0].email, 'guest@example.test');
    assert.equal(signUpCalls[0].password, 'guestpassword1');
});

test('V123-2: a token refresh never closes the pending conflict screen', () => {
    const source = read('js/cloud-save.js');
    const listenerStart = source.indexOf("client.auth.onAuthStateChange((event, session) => {");
    assert.notEqual(listenerStart, -1);
    const listenerBody = source.slice(listenerStart, listenerStart + 600);
    const refreshedIndex = listenerBody.indexOf("event === 'TOKEN_REFRESHED'");
    assert.notEqual(refreshedIndex, -1, 'TOKEN_REFRESHED must be ignored');
    const updateIndex = listenerBody.indexOf('updateAuthUI()');
    assert.ok(refreshedIndex < updateIndex, 'the refresh guard runs before updateAuthUI');
});

// --- Correctif 3 : REPRENDRE restaure le chrono Speed-run -----------------------

test('V123-3: resumeGame restarts the speed-run timer frozen by the pause', () => {
    const body = extractFunction(read('js/save-progression.js'), 'function resumeGame');
    assert.match(body, /challengeState\['speed-run'\]/);
    assert.match(body, /runTimerStartTime\s*===?\s*null/);
    assert.match(body, /runTimerStartTime\s*=\s*performance\.now\(\)/);
});

// --- Correctif 4 : « Sélection niveau » purge l'état de défi --------------------

test('V123-4: startSelectedLevel clears a pending daily/boss-rush challenge state', () => {
    const body = extractFunction(read('js/game-core.js'), 'function startSelectedLevel');
    assert.match(body, /clearChallengeRuntimeState\(/);
    // Les lancements de défi ne passent pas par startSelectedLevel : ils doivent
    // garder leur propre appel de purge avant l'activation du défi.
    for (const signature of ['function startDailyChallenge', 'function startBossRush']) {
        const challengeBody = extractFunction(read('js/save-progression.js'), signature);
        assert.match(challengeBody, /clearChallengeRuntimeState\(/, `${signature} must purge first`);
    }
});

// --- Correctif 5 : la suppression de compte purge les copies IndexedDB ----------

test('V123-5: account deletion purges FutureRecovery copies from IndexedDB too', () => {
    const progression = read('js/save-progression.js');
    assert.match(progression, /function deleteFallbackSaveRecordsWhere\(/);
    assert.match(progression, /window\.deleteFallbackSaveRecordsWhere\s*=\s*deleteFallbackSaveRecordsWhere/);
    const deletionStart = read('js/cloud-save.js').indexOf('window.cloudDeleteAccount');
    assert.notEqual(deletionStart, -1);
    const deletionBlock = read('js/cloud-save.js').slice(deletionStart, deletionStart + 3000);
    assert.match(deletionBlock, /deleteFallbackSaveRecordsWhere\(/,
        'IndexedDB FutureRecovery copies must be purged with the account');
    assert.match(deletionBlock, /FutureRecovery-/);
});

// --- Correctif 6 : divers ------------------------------------------------------

test('V123-6: bossTelegraphs are cleared between levels', () => {
    const body = extractFunction(read('js/game-runtime.js'), 'function loadLevel');
    assert.match(body, /bossTelegraphs\s*=\s*\[\]/);
});

test('V123-6: enemy phase advances in update(), not in draw()', () => {
    const source = read('js/game-runtime.js');
    const drawBody = extractFunction(source, 'function draw');
    assert.doesNotMatch(drawBody, /e\.phase\s*\+=/, 'draw() must not mutate combat state');
    assert.match(source, /e\.phase\s*\+=\s*0\.05\s*\*\s*frameScale/, 'update() advances phase with frameScale');
});

test('V123-6: the sync queue lock is tested without the released owner id', () => {
    const source = read('js/cloud-sync.js');
    assert.doesNotMatch(source, /lockHeldByOther\s*&&\s*lockOwnerId/,
        'lockOwnerId is null after a release and silently disabled the guard');
    assert.match(source, /if \(lockHeldByOther\) return;/);
});

test('V123-6: offline navigation to a precached page serves that page', () => {
    const source = read('service-worker.js');
    const navigateStart = source.indexOf("request.mode === 'navigate'");
    assert.notEqual(navigateStart, -1);
    const navigateBlock = source.slice(navigateStart, source.indexOf('return;', navigateStart));
    assert.match(navigateBlock, /await caches\.match\(request\)\s*\|\|\s*await caches\.match\(shellUrl\)/,
        'privacy.html is precached and must be served offline before the shell');
});

test('V123-6: the account screen scrolls on short viewports (iPad/iPhone)', () => {
    const source = read('index.html');
    const cardStart = source.indexOf('#account-screen .account-card');
    assert.notEqual(cardStart, -1);
    const cardBlock = source.slice(cardStart, cardStart + 500);
    assert.match(cardBlock, /overflow-y:\s*auto/, 'the account card must scroll internally');
    assert.match(cardBlock, /max-height:\s*calc\(100dvh - 130px\)/, 'dvh keeps iOS dynamic toolbars into account');
});

test('V123-6: the tutorial veil can never stay over the menus when hidden', () => {
    const source = read('index.html');
    // .tutorial-dialog { display: grid } écrase la règle UA [hidden] : sans cette
    // règle auteur, le voile plein écran (z-index 5000) restait superposé au menu
    // titre et interceptait tous les taps (bouton COMPTE JOUEUR inerte).
    assert.match(source, /\.tutorial-dialog\[hidden\]\s*\{\s*display:\s*none\s*!important/);
    // Un tap sur le fond ferme le tutoriel : l'écran ne reste jamais bloqué.
    const onboarding = read('js/onboarding.js');
    assert.match(onboarding, /dialog\.addEventListener\('click',\s*event\s*=>\s*\{\s*if \(event\.target !== dialog\) return;/);
    // Le tap du voile est transmis au bouton visé dessous : le premier tap sur
    // COMPTE JOUEUR ferme le tutoriel ET ouvre l'écran compte (sinon le bouton
    // paraissait inerte tant que le voile n'était pas déjà levé).
    assert.match(onboarding, /elementFromPoint\(forwardedX,\s*forwardedY\)/);
    assert.match(onboarding, /actionable\.click\(\)/);
});

// --- Correctif 7 : perf mobile -------------------------------------------------

test('V123-7: picking up gold no longer forces an immediate save', () => {
    const source = read('js/game-runtime.js');
    const goldStart = source.indexOf("if (item.type === 'gold') {");
    assert.notEqual(goldStart, -1);
    const goldBlock = source.slice(goldStart, goldStart + 600);
    assert.match(goldBlock, /saveGame\(\);\s*\}/, 'gold pickups use the debounced save');
    assert.doesNotMatch(goldBlock, /saveGame\(true\);/, 'a forced save per coin saturated mobile storage');
});

test('V123-7: mission screen is re-rendered only when displayed', () => {
    const body = extractFunction(read('js/game-core.js'), 'function saveMissionState');
    assert.match(body, /missions-screen/);
    assert.match(body, /classList\.contains\('hidden'\)/);
});

// --- i18n : traductions ajoutées ------------------------------------------------

function buildI18nHarness() {
    const store = new Map();
    const listeners = {};
    const sandbox = {
        window: {
            addEventListener() {},
            dispatchEvent() {}
        },
        navigator: { language: 'fr' },
        localStorage: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key)
        },
        document: {
            documentElement: { lang: '' },
            querySelectorAll: () => [],
            createTreeWalker: () => ({ nextNode: () => null }),
            addEventListener() {},
            body: null
        },
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
        NodeFilter: { SHOW_ALL: -1 },
        Element: class {},
        MutationObserver: class { observe() {} disconnect() {} },
        CustomEvent: class { constructor() {} },
        CanvasRenderingContext2D: undefined,
        console: { warn() {}, error() {} }
    };
    sandbox.window.document = sandbox.document;
    vm.createContext(sandbox);
    vm.runInContext(read('js/i18n.js'), sandbox);
    return sandbox.window;
}

test('V123-i18n: shop artifact, completion badge and mastery rewards translate to english', () => {
    const window = buildI18nHarness();
    assert.equal(window.t('Vampirisme', 'en'), 'Vampirism');
    assert.equal(window.t('Complétion à 100% atteinte', 'en'), '100% completion reached');
    assert.equal(window.t('1500 Or + skin exclusif', 'en'), '1500 Gold + exclusive skin');
    assert.equal(window.t('10 / 50 vagues nettoyées · 1500 Or + skin exclusif', 'en'),
        '10 / 50 waves cleared · 1500 Gold + exclusive skin');
    assert.equal(window.t('Adventure · ×1', 'en'), 'Normal · ×1');
    assert.equal(window.t('Difficult · ×1.25', 'en'), 'Hard · ×1.25');
    // Rétrotraductions.
    assert.equal(window.t('1500 Gold + exclusive skin', 'fr'), '1500 Or + skin exclusif');
    assert.equal(window.t('Normal · ×1', 'fr'), 'Adventure · ×1');
});

// --- Maintenance : version et cache service worker ------------------------------

test('V123: version 1.2.3 is consistent and the service worker cache is renewed', () => {
    const version = require(path.join(root, 'package.json')).version;
    assert.equal(version, '1.2.3');
    const sw = read('service-worker.js');
    assert.match(sw, /dungeons-shell-v21/);
    const changelog = read('CHANGELOG.md');
    assert.match(changelog, /## V1\.2\.3/);
    const index = read('index.html');
    assert.match(index, /V1\.2\.3/);
    assert.doesNotMatch(index, /V1\.2\.2/);
});
