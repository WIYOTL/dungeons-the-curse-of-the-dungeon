const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Extrait le corps d'une fonction nommée (accolades équilibrées), comme V1.2.2/V1.2.3.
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

// --- Correctif 1 : les reliques de choix de progression portent leurs effets ----

function buildChoiceHarness({ abilities = [], relics = [], worldIndex = 0, levelIndex = 0 } = {}) {
    const player = { abilities: [...abilities], relics: [...relics] };
    const sandbox = {
        player,
        currentWorldIndex: worldIndex,
        currentLevelIndex: levelIndex,
        markPurchasedProduct: () => {},
        showNotification: () => {},
        playCue: () => {},
        saveGame: () => {},
        window: { t: value => value }
    };
    vm.createContext(sandbox);
    const fn = extractFunction(read('js/game-runtime.js'), 'function offerProgressionChoice');
    vm.runInContext(`${fn}\nofferProgressionChoice();`, sandbox);
    return { player, sandbox };
}

test('V124-1: leech/fortune/shell progression choices land in player.relics, not abilities', () => {
    // Config où l'index de choix tombe sur « fortune » : les 4 premières
    // options sont déjà possédées, available = [leech, fortune, shell],
    // index = (0 + 0 + 4) % 3 = 1.
    const fortune = buildChoiceHarness({ abilities: ['precision', 'ember', 'frost', 'ward'] });
    assert.ok(fortune.player.relics.includes('fortune'), 'fortune doit être une relique');
    assert.ok(!fortune.player.abilities.includes('fortune'), 'fortune ne doit pas être une ability');
    // Config où l'index tombe sur « shell » : relics = [frost, ward],
    // available = [leech, fortune, shell], index = (0 + 0 + 2) % 3 = 2.
    const shell = buildChoiceHarness({ abilities: ['precision', 'ember'], relics: ['frost', 'ward'] });
    assert.ok(shell.player.relics.includes('shell'), 'shell doit être une relique');
    assert.ok(!shell.player.abilities.includes('shell'), 'shell ne doit pas être une ability');
});

test('V124-1: load salvages relics misplaced in abilities by previous versions', () => {
    const source = read('js/save-progression.js');
    assert.match(source, /\['leech', 'fortune', 'shell'\]\.includes\(value\)/,
        'la migration doit récupérer leech/fortune/shell depuis abilities');
    assert.match(source, /salvagedRelics/);
});

// --- Correctif 2 : missions colorées revalidées au chargement -------------------

function buildMissionHarness({ killSkinsUsed = [], worldCompletionSkins = {}, progress = {} } = {}) {
    const definitions = {
        'all-colors': { id: 'all-colors', target: 3, unit: 'skins' },
        'rainbow-worlds': { id: 'rainbow-worlds', target: 3, unit: 'mondes' }
    };
    const sandbox = {
        killSkinsUsed: [...killSkinsUsed],
        worldCompletionSkins: { ...worldCompletionSkins },
        secondaryMissionProgress: JSON.parse(JSON.stringify(progress)),
        getMissionDefinition: id => definitions[id] || null,
        completeMission: () => false,
        grantMissionReward: () => false,
        showNotification: () => {},
        updateMenuStats: () => {},
        updateSecondaryMissionMilestones: () => {},
        saveMissionState: () => {},
        updateGameCompletionDisplay: () => {}
    };
    vm.createContext(sandbox);
    const core = read('js/game-core.js');
    vm.runInContext(extractFunction(core, 'function secondaryMissionConditionMet'), sandbox);
    vm.runInContext(extractFunction(core, 'function reconcileConditionalMissionCompletion'), sandbox);
    return sandbox;
}

test('V124-2: an inflated all-colors counter is not completed at load without red+gold', () => {
    // Sauvegarde falsifiée : compteur 3/3 (rouge, défaut, cyan) avec complétion
    // déduite du compteur seul — la condition rouge+or n'est pas remplie.
    const sandbox = buildMissionHarness({
        killSkinsUsed: ['red', 'default', 'cyan'],
        progress: { 'all-colors': { current: 3, target: 3, completed: true } }
    });
    sandbox.reconcileConditionalMissionCompletion({ killSkinsUsed: sandbox.killSkinsUsed });
    assert.equal(sandbox.secondaryMissionProgress['all-colors'].completed, false);
    // La même sauvegarde avec rouge + or + un troisième distinct reste terminée.
    const legit = buildMissionHarness({
        killSkinsUsed: ['red', 'gold', 'cyan'],
        progress: { 'all-colors': { current: 3, target: 3, completed: true } }
    });
    legit.reconcileConditionalMissionCompletion({ killSkinsUsed: legit.killSkinsUsed });
    assert.equal(legit.secondaryMissionProgress['all-colors'].completed, true);
});

test('V124-2: rainbow-worlds is revalidated against worldCompletionSkins at load', () => {
    const sandbox = buildMissionHarness({
        worldCompletionSkins: { 'world-1': 'red', 'world-2': 'red', 'world-3': 'gold' },
        progress: { 'rainbow-worlds': { current: 3, target: 3, completed: true } }
    });
    sandbox.reconcileConditionalMissionCompletion({ worldCompletionSkins: sandbox.worldCompletionSkins });
    assert.equal(sandbox.secondaryMissionProgress['rainbow-worlds'].completed, false,
        'rouge + or sans un troisième distinct ne complète pas la mission');
    const legit = buildMissionHarness({
        worldCompletionSkins: { 'world-1': 'red', 'world-2': 'gold', 'world-3': 'cyan' },
        progress: { 'rainbow-worlds': { current: 3, target: 3, completed: false } }
    });
    legit.reconcileConditionalMissionCompletion({ worldCompletionSkins: legit.worldCompletionSkins });
    assert.equal(legit.secondaryMissionProgress['rainbow-worlds'].completed, true);
});

test('V124-2: saves without tracking data are left untouched', () => {
    const sandbox = buildMissionHarness({
        killSkinsUsed: [],
        worldCompletionSkins: {},
        progress: {
            'all-colors': { current: 3, target: 3, completed: true },
            'rainbow-worlds': { current: 3, target: 3, completed: true }
        }
    });
    sandbox.reconcileConditionalMissionCompletion({});
    assert.equal(sandbox.secondaryMissionProgress['all-colors'].completed, true,
        'un suivi vide ne doit pas invalider une complétion existante');
    assert.equal(sandbox.secondaryMissionProgress['rainbow-worlds'].completed, true);
});

test('V124-2: loadGameSave calls the revalidation after restoring mission tracking', () => {
    const source = read('js/save-progression.js');
    assert.match(source, /reconcileConditionalMissionCompletion\(missionTracking\)/);
});

// --- Correctif 3 : verrou inter-onglets réellement libéré ------------------------

test('V124-3: sync-lock-released clears lockHeldByOther immediately', () => {
    const source = read('js/cloud-sync.js');
    // Extraire l'affectation complète bc.onmessage = (event) => { ... };
    const start = source.indexOf('bc.onmessage');
    assert.notEqual(start, -1);
    let depth = 0;
    const braceStart = source.indexOf('{', start);
    let end = -1;
    for (let i = braceStart; i < source.length; i++) {
        if (source[i] === '{') depth++;
        else if (source[i] === '}') {
            depth--;
            if (depth === 0) { end = i + 1; break; }
        }
    }
    const handler = source.slice(start, end);
    const released = handler.slice(handler.indexOf("'sync-lock-released'"));
    assert.match(released, /lockHeldByOther = false;/,
        'la branche release doit lever le drapeau');
    assert.doesNotMatch(released, /setTimeout/,
        'la libération ne doit plus dépendre d\u2019une temporisation inatteignable');
    // La garde de process() teste toujours le drapeau.
    assert.match(source, /if \(lockHeldByOther\) return;\s*\n\s*acquireLock\(\);/);
});

// --- Correctif 4 : chrono Speed-run en arrière-plan ------------------------------

test('V124-4: hiding the tab pauses the speed-run wall clock, returning resumes it', () => {
    const source = read('js/game-runtime.js');
    const handler = source.slice(source.indexOf("document.addEventListener('visibilitychange'"));
    const body = handler.slice(0, handler.indexOf('});', handler.indexOf('runTimerPausedDuration')) + 3);
    assert.match(body, /if \(document\.hidden\)/);
    assert.match(body, /runTimerPausedDuration \+= performance\.now\(\) - runTimerStartTime;/,
        'le temps écoulé doit être accumulé à la mise en arrière-plan');
    assert.match(body, /runTimerStartTime = null;/);
    assert.match(body, /runTimerStartTime = performance\.now\(\);/,
        'le retour au premier plan doit reprendre le chrono');
    // La reprise ne doit se faire qu'en jeu (pas pendant une pause menu).
    assert.match(body, /gameState === 'PLAYING'/);
});

test('V124-4: the speed-run time-out records the daily challenge result', () => {
    const source = read('js/game-runtime.js');
    const timeout = source.slice(source.indexOf('TEMPS ÉCOULÉ') - 600, source.indexOf('TEMPS ÉCOULÉ') + 600);
    assert.match(timeout, /finishDailyChallenge\('defeat'\)/,
        'le time-out doit appeler finishDailyChallenge comme une mort par PV');
});

test('V124-4: restorePreviousLevel restores the run timer and the seeded generator', () => {
    const source = read('js/game-runtime.js');
    const previous = source.slice(source.indexOf('const previousState = {'),
        source.indexOf('currentWorldIndex = worldIdx;'));
    assert.match(previous, /runTimerRemaining,/);
    assert.match(previous, /runTimerStartTime,/);
    assert.match(previous, /runTimerPausedDuration,/);
    assert.match(previous, /levelGenerationRandom/);
    const restore = source.slice(source.indexOf('const restorePreviousLevel = ()'),
        source.indexOf('currentWorldIndex = worldIdx;'));
    assert.match(restore, /runTimerRemaining = previousState\.runTimerRemaining;/);
    assert.match(restore, /runTimerStartTime = previousState\.runTimerStartTime;/);
    assert.match(restore, /runTimerPausedDuration = previousState\.runTimerPausedDuration;/);
    assert.match(restore, /levelGenerationRandom = previousState\.levelGenerationRandom;/);
    assert.doesNotMatch(restore, /levelGenerationRandom = null;/,
        'la restauration ne doit plus découcher le générateur seedé');
});

// --- Correctif 5 : envoi automatique silencieux + purge + écouteur d'auth --------

test('V124-5: queued automatic syncs no longer toast', () => {
    const source = read('js/cloud-sync.js');
    assert.match(source, /syncNow\(\{ direction: op\.direction \|\| 'auto', silent: true \}\)/,
        'la file doit demander un envoi silencieux');
    assert.match(source, /if \(!silent\) window\.showNotification\(window\.t\('Synchronisation terminée'\)\);/,
        'les envois manuels gardent le toast');
});

test('V124-5: account deletion purges dungeonsLastCloudSync', () => {
    const source = read('js/cloud-save.js');
    const deletion = source.slice(source.indexOf('window.cloudDeleteAccount'));
    const body = deletion.slice(0, deletion.indexOf('window.cloudOpenAccount'));
    assert.match(body, /localStorage\.removeItem\('dungeonsLastCloudSync'\);/);
});

test('V124-5: a failed Supabase client re-arms the auth state listener', () => {
    const source = read('js/cloud-save.js');
    const fn = extractFunction(source, 'function attachAuthStateListener');
    assert.match(fn, /\.catch\(\(\) => \{[\s\S]*authStateListenerAttached = false;[\s\S]*\}\);/,
        'l\u2019échec doit réarmer le drapeau pour un rattachement ultérieur');
    assert.match(fn, /authStateListenerAttached = true;/);
});

// --- Correctif 6 : i18n ----------------------------------------------------------

function buildI18nHarness() {
    const sandbox = {
        window: {
            documentElement: { lang: '' },
            addEventListener() {},
            requestAnimationFrame: () => 0,
            t: null
        },
        navigator: { language: 'fr' },
        localStorage: { getItem: () => null, setItem() {} },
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

test('V124-6: FR -> EN -> FR round trip keeps the original labels', () => {
    const window = buildI18nHarness();
    assert.equal(window.t('OUVRIR', 'en'), 'OPEN');
    assert.equal(window.t('OPEN', 'fr'), 'OUVRIR', 'OUVRIR doit redevenir OUVRIR (pas OUVERT)');
    assert.equal(window.t('RETOURNER', 'en'), 'BACK');
    assert.equal(window.t('BACK', 'fr'), 'RETOURNER', 'RETOURNER doit redevenir RETOURNER (pas RETOUR)');
    assert.equal(window.t('Capital Or :', 'en'), 'Gold:');
    assert.equal(window.t('Gold:', 'fr'), 'Capital Or :');
});

test('V124-6: total play time fully translates to english (and back)', () => {
    const window = buildI18nHarness();
    assert.equal(window.t('1 h 05 min 30 s', 'en'), '1 hr 05 min 30 sec');
    assert.equal(window.t('1 hr 05 min 30 sec', 'fr'), '1 h 05 min 30 s');
});

// --- Correctif 7 : notification 100 % unique, slot, deviceId, aria-live ----------

test('V124-7: completion100Notified is persisted and restored', () => {
    const build = read('js/save-progression.js');
    assert.match(build, /completion100Notified,/, 'buildSaveData doit sérialiser le drapeau');
    assert.match(build, /completion100Notified = save\.completion100Notified === true/,
        'loadGameSave doit restaurer le drapeau');
    assert.match(build, /getGameCompletionPercent\(\) >= 100/,
        'une complétion déjà atteinte ne doit pas rejouer la notification');
});

test('V124-7: saveToSlot refuses to write while save writes are blocked', () => {
    const source = read('js/save-progression.js');
    const fn = extractFunction(source, 'async function saveToSlot');
    const persistIndex = fn.indexOf('persistSaveRecord');
    const guardIndex = fn.indexOf('saveWritesAuthorized');
    assert.notEqual(guardIndex, -1, 'saveToSlot doit tester saveWritesAuthorized');
    assert.ok(guardIndex < persistIndex, 'la garde doit précéder l\u2019écriture du slot');
});

test('V124-7: getDeviceId survives blocked storage', () => {
    const sandbox = {
        localStorage: {
            getItem: () => { throw new Error('SecurityError'); },
            setItem: () => { throw new Error('SecurityError'); }
        },
        generateDeviceId: () => 'volatile-id'
    };
    vm.createContext(sandbox);
    vm.runInContext(extractFunction(read('js/game-core.js'), 'function getDeviceId'), sandbox);
    assert.equal(sandbox.getDeviceId(), 'volatile-id');
});

test('V124-7: the game notification banner is announced to screen readers', () => {
    const index = read('index.html');
    assert.match(index, /<div id="notification-banner" role="status" aria-live="polite">/);
});

// --- Maintenance : version et cache service worker -------------------------------

test('V124: version 1.2.4 is consistent and the service worker cache is renewed', () => {
    const version = require(path.join(root, 'package.json')).version;
    assert.equal(version, '1.2.4');
    const sw = read('service-worker.js');
    assert.match(sw, /dungeons-shell-v22/);
    const changelog = read('CHANGELOG.md');
    assert.match(changelog, /## V1\.2\.4/);
    const index = read('index.html');
    assert.match(index, /V1\.2\.4/);
    assert.doesNotMatch(index, /V1\.2\.3/);
});
