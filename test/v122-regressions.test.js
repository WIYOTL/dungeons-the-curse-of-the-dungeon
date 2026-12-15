const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Extrait le corps d'une fonction nommée (accolades équilibrées) pour des
// assertions de non-régression au niveau source, sans charger le moteur.
function extractFunction(source, signature) {
    const start = source.indexOf(signature);
    assert.notEqual(start, -1, `signature introuvable : ${signature}`);
    // Trouve la parenthèse fermante de la liste de paramètres, puis l'accolade
    // du corps (les valeurs par défaut comme `options = {}` sont ignorées).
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

// --- Correctif 1 : reprise sans PV après une mort ------------------------------

test('V122-1: startSelectedLevel never starts a level with 0 HP', () => {
    const body = extractFunction(read('js/game-core.js'), 'function startSelectedLevel');
    assert.match(body, /player\.hp\s*<=\s*0/);
    assert.match(body, /player\.hp\s*=\s*player\.maxHp/);
});

// --- Correctif 2 : la lecture cloud inclut le checksum --------------------------

function buildHarness({ localSave = null, client = null, stored = {} } = {}) {
    const store = new Map(Object.entries(stored));
    const elements = new Map();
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

    // localStorage énumérable : Object.keys(localStorage) doit lister les clés
    // stockées (utilisé par la purge des copies de récupération).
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
        setTimeout: (callback) => 0,
        clearTimeout() {},
        setInterval: () => 0,
        clearInterval() {},
        URLSearchParams,
        confirm: () => true,
        showNotification: message => notifications.push(message),
        readSaveRecordWithFallback: async () => (localSave ? JSON.stringify(localSave) : null),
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
            getElementById: id => {
                const el = {
                    id, value: '', textContent: '',
                    classList: { add() {}, remove() {}, contains: () => false },
                    closest: () => null
                };
                elements.set(id, el);
                return el;
            }
        }
    };
    for (const name of ['readSaveRecordWithFallback', 'persistSaveRecord', 'loadGameSave', 'saveGameAndWait',
        'resetGameData', 'validateImportedSave', 'renderOwnedSkins', 'renderPhase3', 'showNotification']) {
        sandbox.window[name] = sandbox[name];
    }
    vm.createContext(sandbox);
    const cloudSaveSource = read('js/cloud-save.js')
        .replace("import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')", 'Promise.resolve(__supabaseEsm)');
    vm.runInContext(read('js/cloud-sync.js'), sandbox);
    vm.runInContext(cloudSaveSource, sandbox);
    return { window, store, notifications };
}

function makeClient({ cloudRow = null, onSelect = null } = {}) {
    const calls = { upserts: [], selects: [] };
    return {
        calls,
        client: {
            auth: {
                getUser: async () => ({ data: { user: { id: 'user-1', email: 'player@example.test' } } }),
                getSession: async () => ({ data: { session: null } }),
                onAuthStateChange() {},
                signOut: async () => ({ error: null })
            },
            from(table) {
                return {
                    select(columns) {
                        calls.selects.push({ table, columns });
                        if (onSelect) return onSelect(columns, this);
                        return this;
                    },
                    eq() { return this; },
                    maybeSingle: async () => ({ data: cloudRow, error: null }),
                    upsert: async payload => {
                        calls.upserts.push({ table, payload });
                        return { error: null };
                    },
                    insert: async () => ({ error: null })
                };
            },
            rpc: async () => ({ error: null })
        }
    };
}

test('V122-2: syncNow reads the checksum column so the identical-save skip works', async () => {
    const localSave = { saveVersion: 13, gold: 42, savedAt: '2026-12-09T10:00:00.000Z' };
    const { client, calls } = makeClient({ cloudRow: { save_data: localSave, checksum: null, updated_at: '2026-12-09T11:00:00.000Z' } });
    const { window } = buildHarness({ client, localSave });

    await window.CloudSync.syncNow({ direction: 'auto' });

    const saveSelect = calls.selects.find(call => call.table === 'player_saves');
    assert.ok(saveSelect, 'syncNow reads the cloud state before uploading');
    assert.match(saveSelect.columns, /checksum/, 'the checksum column must be selected (V1.2.1 fix was dead without it)');
});

test('V122-2: an already-identical cloud save is not rewritten nor logged again', async () => {
    const localSave = { saveVersion: 13, gold: 42, savedAt: '2026-12-09T10:00:00.000Z' };
    const { client: probeClient } = makeClient({ cloudRow: null });
    const { window: probeWindow } = buildHarness({ client: probeClient, localSave });
    // Le checksum réel est calculé par CloudSync une fois chargé.
    const realChecksum = probeWindow.CloudSync.computeHash(probeWindow.CloudSync.filterVolatile(
        { ...localSave, device_id: 'test-device' }
    ));
    const { client, calls } = makeClient({ cloudRow: { save_data: localSave, checksum: realChecksum, updated_at: '2026-12-09T11:00:00.000Z' } });
    const { window } = buildHarness({ client, localSave });
    const result = await window.CloudSync.syncNow({ direction: 'auto' });

    assert.equal(result.action, 'none', 'an identical cloud save must be skipped');
    assert.equal(calls.upserts.length, 0, 'no rewrite of player_saves');
});

// --- Correctif 3 : le chrono Speed-run survit à une pause -----------------------

test('V122-3: resuming from pause does not reset the speed-run timer', () => {
    const source = read('js/game-runtime.js');
    const pauseBody = extractFunction(source, 'function toggleGamePause');
    assert.doesNotMatch(
        pauseBody,
        /runTimerPausedDuration\s*=\s*0/,
        'the accumulated pause duration must be preserved when resuming'
    );
    // Le reset reste légitime au démarrage d'un niveau : il doit toujours exister ailleurs.
    assert.match(source, /runTimerPausedDuration\s*=\s*0/, 'level start still resets the timer');
});

// --- Correctif 4 : le bloc Paladin ne casse pas la série ------------------------

test('V122-4: a fully blocked hit keeps the kill streak and shows no 0 damage', () => {
    const source = read('js/game-runtime.js');
    // Branche de contact ennemi (receiveDamage + consecutiveMonsterKills).
    const contactStart = source.indexOf('const finalDamage = receiveDamage(e.damage);');
    assert.notEqual(contactStart, -1);
    const contactBlock = source.slice(contactStart, contactStart + 400);
    assert.match(contactBlock, /if\s*\(finalDamage\s*>\s*0\)\s*\{[^}]*consecutiveMonsterKills\s*=\s*0/, 'streak reset guarded by finalDamage > 0');
    assert.match(contactBlock, /if\s*\(finalDamage\s*>\s*0\)\s*\{[^}]*spawnDamageText/, 'damage text guarded by finalDamage > 0');
    // Télégraphe de boss alignée sur le même comportement.
    const bossStart = source.indexOf('const finalDamage = receiveDamage(t.damage);');
    assert.notEqual(bossStart, -1);
    const bossBlock = source.slice(bossStart, bossStart + 300);
    assert.match(bossBlock, /t\.resetCombo\s*&&\s*finalDamage\s*>\s*0/);
    assert.match(bossBlock, /if\s*\(finalDamage\s*>\s*0\)\s*spawnDamageText/);
});

// --- Correctif 5 : le service worker ne sert que le jeu comme shell hors ligne --

test('V122-5: the navigation branch caches only the game shell and checks response.ok', () => {
    const source = read('service-worker.js');
    const navigateStart = source.indexOf("request.mode === 'navigate'");
    assert.notEqual(navigateStart, -1);
    const navigateBlock = source.slice(navigateStart, source.indexOf('return;', navigateStart));
    assert.match(navigateBlock, /response\.ok/, 'an error response must not be cached');
    assert.match(navigateBlock, /privacy\.html/, 'privacy.html must not overwrite the offline shell');
    assert.match(navigateBlock, /event\.waitUntil/, 'cache writes are awaited by the SW lifetime');
    // La branche scripts attache aussi son écriture au cycle de vie du SW.
    assert.match(source, /event\.waitUntil\(caches\.open\(CACHE_NAME\)\.then\(cache => cache\.put\(request, copy\)\)\)/);
});

// --- Correctif 6 : l'écran de chargement ne reste jamais figé -------------------

test('V122-6: loading screen forces engine milestones if initialization fails', () => {
    const source = read('js/loading-screen.js');
    assert.match(source, /setTimeout\(\(\) => markReady\('engine-ready'\),\s*\d+\)/);
    assert.match(source, /setTimeout\(\(\) => markReady\('first-frame'\),\s*\d+\)/);
    const runtime = read('js/game-runtime.js');
    const initBody = extractFunction(runtime, 'async function initializeGameRuntime');
    assert.match(initBody, /finally/, 'engine-ready is dispatched in a finally block');
    assert.match(initBody, /dispatchEvent\(new Event\('dungeons:engine-ready'\)\)/);
});

// --- Correctif 7 : un slot valide sans progression démarrée se charge ----------

test('V122-7: loadFromSlot accepts a valid slot whose save has no started progress', () => {
    const source = read('js/save-progression.js');
    // loadGameSave conserve sa sémantique d'origine : la valeur de retour est
    // l'état hasSavedProgress, utilisée par loadGameSaveWithFallback pour sauter
    // les sauvegardes sans progression réelle (écritures de flush à la fermeture).
    const body = extractFunction(source, 'function loadGameSave(dataOverride');
    assert.match(body, /return\s+hasSavedProgress\s*;/);
    // Le chargement de slot ne traite plus « pas de progression » comme un échec.
    const slotBody = extractFunction(source, 'async function loadFromSlot');
    assert.match(slotBody, /if\s*\(!loaded\s*&&\s*hasSavedProgress\)/);
});

// --- Correctif 8 : dictionnaire i18n sans conflit et complet --------------------

function extractEnglishPairs() {
    const lines = read('js/i18n.js').split('\n');
    const end = lines.findIndex(line => line.includes('].map('));
    assert.notEqual(end, -1);
    return eval('[' + lines.slice(3, end).join('\n') + ']');
}

test('V122-8: the english dictionary has no conflicting duplicate keys', () => {
    const pairs = extractEnglishPairs();
    const seen = new Map();
    for (const [key, value] of pairs) {
        if (seen.has(key)) {
            assert.equal(seen.get(key), value, `conflicting translations for ${JSON.stringify(key)}`);
        }
        seen.set(key, value);
    }
    // Les traductions volontaires des difficultés ne sont plus neutralisées.
    assert.equal(seen.get('Adventure'), 'Normal');
    assert.equal(seen.get('Difficult'), 'Hard');
    assert.equal(seen.get('ACHETÉ'), 'OWNED');
});

test('V122-8: every previously untranslated player-facing string has an english translation', () => {
    const pairs = extractEnglishPairs();
    const dictionary = new Map(pairs);
    const expected = {
        '⚠ Erreur': '⚠ Error',
        'Détails techniques': 'Technical details',
        "COPIER L'ERREUR": 'COPY ERROR',
        'BLOQUÉ': 'BLOCKED',
        'Impossible de charger ce slot : ': 'Could not load this slot: ',
        'Sauvegarde migrée vers V1.2.0 (synchronisation cloud activée).': 'Save migrated to V1.2.0 (cloud sync enabled).'
    };
    for (const [key, value] of Object.entries(expected)) {
        assert.equal(dictionary.get(key), value, `missing english translation for ${JSON.stringify(key)}`);
    }
});

// --- Correctif 9 : la suppression de compte purge les copies de récupération ----

test('V122-9: account deletion also purges recovery copies from localStorage', async () => {
    const { client } = makeClient({ cloudRow: null });
    const stored = {
        dungeonsSave: '{"saveVersion":13}',
        dungeonsSaveRecovery: '{"saveVersion":12}',
        'dungeonsSaveRecovery-1': '{"saveVersion":11}',
        'dungeonsSaveFutureRecovery-1734000000000': '{"saveVersion":14}',
        'dungeonsSaveSlot0FutureRecovery-1734000000001': '{"saveVersion":14}',
        dungeonsSettings: '{}',
        unrelated: 'keep me'
    };
    const harness = buildHarness({ client, stored });
    await harness.window.cloudDeleteAccount();

    assert.equal(harness.store.has('dungeonsSave'), false);
    for (const key of ['dungeonsSaveRecovery', 'dungeonsSaveRecovery-1',
        'dungeonsSaveFutureRecovery-1734000000000', 'dungeonsSaveSlot0FutureRecovery-1734000000001',
        'dungeonsSaveSlot0', 'dungeonsSaveSlot1', 'dungeonsSaveSlot2']) {
        assert.equal(harness.store.has(key), false, `${key} must be purged`);
    }
    assert.equal(harness.store.get('unrelated'), 'keep me');
});

// --- Maintenance : cohérence de version et cache service worker ----------------

test('V122: the release is consistent and the service worker cache is renewed', () => {
    // La cohérence exacte de la version courante est couverte par
    // test/pwa-regressions.test.js et test/v123-regressions.test.js.
    const sw = read('service-worker.js');
    assert.match(sw, /dungeons-shell-v\d+/);
    const changelog = read('CHANGELOG.md');
    assert.match(changelog, /## V1\.2\.2/);
});
