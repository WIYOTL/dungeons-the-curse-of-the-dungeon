window.__DUNGEONS_SAVE_BUILD = 'V1.2.4';
let saveWritesAuthorized = false;
const FALLBACK_SAVE_DB = 'dungeons-save-fallback';
const FALLBACK_SAVE_STORE = 'records';
let fallbackSaveDatabase = null;
let fallbackSaveQueue = Promise.resolve();
let latestSaveCompletion = Promise.resolve(false);
let saveFailureNotified = false;
let fallbackSaveFailureNotified = false;
let lastSaveSequence = -Infinity;

function getNextSaveSequence() {
    const now = typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin)
        ? performance.timeOrigin + performance.now()
        : Date.now();
    lastSaveSequence = Math.max(now, lastSaveSequence + 0.001);
    return lastSaveSequence;
}

function openFallbackSaveDatabase() {
    if (!window.indexedDB) return Promise.reject(new Error('IndexedDB indisponible.'));
    if (!fallbackSaveDatabase) {
        const openingDatabase = new Promise((resolve, reject) => {
            const request = window.indexedDB.open(FALLBACK_SAVE_DB, 1);
            let openFailed = false;
            request.onupgradeneeded = () => {
                const database = request.result;
                if (!database.objectStoreNames.contains(FALLBACK_SAVE_STORE)) {
                    database.createObjectStore(FALLBACK_SAVE_STORE, { keyPath: 'key' });
                }
            };
            request.onsuccess = () => {
                const database = request.result;
                if (openFailed) {
                    database.close();
                    return;
                }
                database.onversionchange = () => {
                    database.close();
                    if (fallbackSaveDatabase === openingDatabase) fallbackSaveDatabase = null;
                };
                database.onclose = () => {
                    if (fallbackSaveDatabase === openingDatabase) fallbackSaveDatabase = null;
                };
                resolve(database);
            };
            request.onerror = () => {
                openFailed = true;
                reject(request.error || new Error('Impossible d’ouvrir IndexedDB.'));
            };
            request.onblocked = () => {
                openFailed = true;
                reject(new Error('L’ouverture de la base IndexedDB est bloquée.'));
            };
        });
        fallbackSaveDatabase = openingDatabase;
        openingDatabase.catch(() => {
            if (fallbackSaveDatabase === openingDatabase) fallbackSaveDatabase = null;
        });
    }
    return fallbackSaveDatabase;
}

function getSaveSchemaVersion(data) {
    if (typeof data !== 'string') return 0;
    try {
        const save = JSON.parse(data);
        return Number.isInteger(save.saveVersion) ? save.saveVersion : 1;
    } catch (error) {
        return 0;
    }
}

function isFutureSaveData(data) {
    return getSaveSchemaVersion(data) > SAVE_VERSION;
}

function getSaveOrder(data) {
    if (typeof data !== 'string') return { timestamp: -1, sequence: -1 };
    try {
        const save = JSON.parse(data);
        const timestamp = Date.parse(save.savedAt);
        return {
            timestamp: Number.isFinite(timestamp) ? timestamp : -1,
            sequence: Number.isFinite(save.saveSequence) ? save.saveSequence : -1
        };
    } catch (error) {
        return { timestamp: -1, sequence: -1 };
    }
}

function compareSaveFreshness(leftData, rightData) {
    const left = getSaveOrder(leftData);
    const right = getSaveOrder(rightData);
    if (left.timestamp !== right.timestamp) return left.timestamp - right.timestamp;
    return left.sequence - right.sequence;
}

function shouldKeepExistingSave(existingData, incomingData) {
    if (typeof existingData !== 'string' || existingData === incomingData) return false;
    const existingTimestamp = getSaveTimestamp(existingData);
    const incomingTimestamp = getSaveTimestamp(incomingData);
    if (isFutureSaveData(existingData) && !isFutureSaveData(incomingData)) {
        return existingTimestamp >= incomingTimestamp;
    }
    return compareSaveFreshness(existingData, incomingData) >= 0;
}

function preserveFutureSaveData(key, data) {
    const recoveryKey = `${key}FutureRecovery-${getSaveTimestamp(data)}`;
    try {
        localStorage.setItem(recoveryKey, data);
        return true;
    } catch (error) {
        console.warn('Impossible de conserver une copie locale du schéma futur :', error);
        return false;
    }
}

function writeFallbackSaveRecord(key, data, { force = false, localData = null } = {}) {
    return openFallbackSaveDatabase().then(database => new Promise((resolve, reject) => {
        const transaction = database.transaction(FALLBACK_SAVE_STORE, 'readwrite');
        const store = transaction.objectStore(FALLBACK_SAVE_STORE);
        const request = store.get(key);
        let result = { saved: false, data: null, localSaved: false };
        request.onsuccess = () => {
            const existingData = typeof request.result?.data === 'string' ? request.result.data : null;
            if (localData === null) {
                try {
                    localData = localStorage.getItem(key);
                } catch (error) {
                    console.warn('Impossible de lire la sauvegarde locale pendant sa synchronisation :', error);
                }
            }
            const currentData = [existingData, localData]
                .filter(value => typeof value === 'string')
                .sort((left, right) => {
                    const freshnessDifference = compareSaveFreshness(right, left);
                    if (freshnessDifference !== 0) return freshnessDifference;
                    if (isFutureSaveData(left) !== isFutureSaveData(right)) {
                        return isFutureSaveData(right) ? 1 : -1;
                    }
                    return 0;
                })[0] || null;

            if (!force && currentData && shouldKeepExistingSave(currentData, data)) {
                result = { saved: false, data: currentData, localSaved: false };
                if (currentData !== existingData) store.put({ key, data: currentData });
                if (currentData !== localData) {
                    try {
                        localStorage.setItem(key, currentData);
                        result.localSaved = true;
                    } catch (error) {
                        console.warn('Impossible de synchroniser la sauvegarde locale :', error);
                    }
                }
                return;
            }

            const futureData = [existingData, localData].find(value =>
                typeof value === 'string' && isFutureSaveData(value) && !isFutureSaveData(data)
            );
            if (futureData) {
                const recoveryKey = `${key}FutureRecovery-${getSaveTimestamp(futureData)}`;
                store.put({ key: recoveryKey, data: futureData });
                try {
                    localStorage.setItem(recoveryKey, futureData);
                } catch (error) {
                    console.warn('La copie IndexedDB du schéma futur est conservée, mais pas sa copie locale :', error);
                }
            }
            try {
                localStorage.setItem(key, data);
                result.localSaved = true;
            } catch (error) {
                console.warn('Impossible d’écrire la sauvegarde locale ; IndexedDB reste utilisée :', error);
            }
            store.put({ key, data });
            result = { ...result, saved: true, data };
        };
        request.onerror = () => {
            transaction.abort();
            reject(request.error || new Error('Lecture IndexedDB impossible avant écriture.'));
        };
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(transaction.error || new Error('Écriture IndexedDB impossible.'));
        transaction.onabort = () => reject(transaction.error || new Error('Écriture IndexedDB annulée.'));
    }));
}

function enqueueFallbackSaveWrite(key, data, options = {}) {
    const localData = options.localData !== undefined ? options.localData : readSaveData(key);
    const operation = fallbackSaveQueue.then(() => writeFallbackSaveRecord(key, data, { ...options, localData }));
    fallbackSaveQueue = operation.then(() => undefined, () => undefined);
    return operation;
}

async function persistSaveRecord(key, data, options = {}) {
    const localData = readSaveData(key);
    let localSaved = false;
    const localCanBeReplaced = options.force || !localData || !shouldKeepExistingSave(localData, data);
    const futureCopyAvailable = !localData || !isFutureSaveData(localData) || isFutureSaveData(data)
        || preserveFutureSaveData(key, localData);
    if (localCanBeReplaced && futureCopyAvailable) {
        try {
            localStorage.setItem(key, data);
            localSaved = true;
        } catch (error) {
            console.warn('Impossible d’écrire immédiatement la sauvegarde locale :', error);
        }
    }

    try {
        const result = await enqueueFallbackSaveWrite(key, data, { ...options, localData });
        if (result.saved) fallbackSaveFailureNotified = false;
        return result.saved;
    } catch (error) {
        console.warn('Écriture IndexedDB indisponible ; tentative de sauvegarde locale :', error);
        if (localSaved && !fallbackSaveFailureNotified) {
            console.error('La sauvegarde locale est à jour, mais sa copie de secours IndexedDB a échoué.', error);
            showNotification(window.t('Sauvegarde principale effectuée, mais la copie de secours n’a pas pu être actualisée. Vérifiez le stockage du navigateur.'), 6000);
            fallbackSaveFailureNotified = true;
        }
    }

    return localSaved;
}

async function readSaveRecordWithFallback(key) {
    const localData = readSaveData(key);
    let fallbackData = null;
    try {
        fallbackData = await readFallbackSaveRecord(key);
    } catch (error) {
        console.warn(`Impossible de lire le slot ${key} depuis IndexedDB :`, error);
    }
    return [localData, fallbackData]
        .filter(value => typeof value === 'string')
        .sort((left, right) => {
            const freshnessDifference = compareSaveFreshness(right, left);
            if (freshnessDifference !== 0) return freshnessDifference;
            if (isFutureSaveData(left) !== isFutureSaveData(right)) {
                return isFutureSaveData(right) ? 1 : -1;
            }
            return 0;
        })[0] || null;
}

function readFallbackSaveRecord(key = 'dungeonsSave') {
    return openFallbackSaveDatabase().then(database => new Promise((resolve, reject) => {
        const transaction = database.transaction(FALLBACK_SAVE_STORE, 'readonly');
        const request = transaction.objectStore(FALLBACK_SAVE_STORE).get(key);
        request.onsuccess = () => resolve(typeof request.result?.data === 'string' ? request.result.data : null);
        request.onerror = () => reject(request.error || new Error('Lecture IndexedDB impossible.'));
    }));
}

function deleteFallbackSaveRecord(key = 'dungeonsSave') {
    const operation = fallbackSaveQueue.then(() => openFallbackSaveDatabase()).then(database => new Promise((resolve, reject) => {
        const transaction = database.transaction(FALLBACK_SAVE_STORE, 'readwrite');
        transaction.objectStore(FALLBACK_SAVE_STORE).delete(key);
        transaction.oncomplete = () => resolve(true);
        transaction.onerror = () => reject(transaction.error || new Error('Suppression IndexedDB impossible.'));
        transaction.onabort = () => reject(transaction.error || new Error('Suppression IndexedDB annulée.'));
    }));
    fallbackSaveQueue = operation.then(() => undefined, () => undefined);
    return operation;
}

// Supprime tous les enregistrements dont la clé satisfait le prédicat (copies de
// récupération, etc.) : les clés sont générées avec un horodatage, elles ne
// peuvent pas être énumérées par un delete à clé fixe.
function deleteFallbackSaveRecordsWhere(predicate = () => false) {
    const operation = fallbackSaveQueue.then(() => openFallbackSaveDatabase()).then(database => new Promise((resolve, reject) => {
        const transaction = database.transaction(FALLBACK_SAVE_STORE, 'readwrite');
        const store = transaction.objectStore(FALLBACK_SAVE_STORE);
        let deletedCount = 0;
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const recordKey = typeof cursor.key === 'string' ? cursor.key : String(cursor.key ?? '');
            if (predicate(recordKey)) {
                deletedCount++;
                store.delete(recordKey);
            }
            cursor.continue();
        };
        transaction.oncomplete = () => resolve(deletedCount);
        transaction.onerror = () => reject(transaction.error || new Error('Suppression IndexedDB impossible.'));
        transaction.onabort = () => reject(transaction.error || new Error('Suppression IndexedDB annulée.'));
    }));
    fallbackSaveQueue = operation.then(() => undefined, () => undefined);
    return operation;
}

function saveStorageFailureMessage() {
    showNotification(window.t('Impossible de sauvegarder : le stockage du navigateur est indisponible ou saturé. Vérifiez le mode privé et l’espace disponible.'));
}

async function loadGameSaveWithFallback() {
    const localData = readSaveData();
    let fallbackData = null;
    try {
        fallbackData = await readFallbackSaveRecord();
    } catch (error) {
        console.warn('Impossible de lire la sauvegarde de secours IndexedDB :', error);
    }

    const candidates = [
        { data: localData },
        { data: fallbackData }
    ].filter((candidate, index, list) =>
        candidate.data !== null && list.findIndex(item => item.data === candidate.data) === index
    ).sort((left, right) => compareSaveFreshness(right.data, left.data));
    if (!candidates.length) return loadGameSave(null);
    const futureSave = candidates.find(candidate => {
        try {
            const save = JSON.parse(candidate.data);
            return Number.isInteger(save.saveVersion) && save.saveVersion > SAVE_VERSION;
        } catch (error) {
            return false;
        }
    });
    const supportedCandidates = candidates.filter(candidate => {
        try {
            const save = JSON.parse(candidate.data);
            return validateImportedSave(save);
        } catch (error) {
            return false;
        }
    });
    const newestSupportedSave = supportedCandidates[0];
    if (futureSave && (!newestSupportedSave
        || compareSaveFreshness(futureSave.data, newestSupportedSave.data) >= 0)) {
        loadGameSave(futureSave.data);
        return false;
    }

    for (const candidate of supportedCandidates) {
        if (loadGameSave(candidate.data, { skipFallbackSaveSync: Boolean(futureSave) })) {
            await fallbackSaveQueue;
            return true;
        }
    }
    return false;
}

function getSaveTimestamp(data) {
    if (typeof data !== 'string') return -1;
    try {
        const timestamp = Date.parse(JSON.parse(data).savedAt);
        return Number.isFinite(timestamp) ? timestamp : -1;
    } catch (error) {
        return -1;
    }
}

function getPersistedLeversCount() {
    try {
        const raw = localStorage.getItem('dungeonsSave');
        if (!raw) return 0;
        const save = JSON.parse(raw);
        if (!save || typeof save !== 'object') return 0;
        const keys = Array.isArray(save.activatedLeverKeys) ? save.activatedLeverKeys.length : 0;
        const count = Number.isInteger(save.leversActivated) && save.leversActivated >= 0 ? save.leversActivated : 0;
        return Math.max(keys, count);
    } catch (error) {
        return 0;
    }
}
function readSaveData(key = "dungeonsSave") {
    try {
        return localStorage.getItem(key);
    } catch (error) {
        console.warn("Sauvegarde indisponible dans cet environnement :", error);
        return null;
    }
}

function writeSaveData(saveData, key = "dungeonsSave") {
    try {
        localStorage.setItem(key, JSON.stringify(saveData));
        return true;
    } catch (error) {
        console.warn("Impossible d'enregistrer la sauvegarde :", error);
        return false;
    }
}

function preserveSaveRecoveryCopy(data, reason) {
    const baseKey = 'dungeonsSaveRecovery';
    try {
        let key = baseKey;
        let suffix = 1;
        while (localStorage.getItem(key) !== null) {
            if (localStorage.getItem(key) === data) {
                console.error(`Sauvegarde conservée sous forme de copie de récupération (${key}) : ${reason}`);
                return key;
            }
            key = `${baseKey}-${suffix++}`;
        }
        localStorage.setItem(key, data);
        if (localStorage.getItem(key) !== data) {
            throw new Error('La copie de récupération n’a pas pu être vérifiée.');
        }
        console.error(`Copie de récupération créée (${key}) : ${reason}`);
        return key;
    } catch (error) {
        console.error('Impossible de créer une copie locale de récupération :', error);
        return null;
    }
}

function normalizePhase3Data(save) {
        const validDifficulty = Object.keys(DIFFICULTY_MODES);
        difficultyMode = validDifficulty.includes(save && save.difficultyMode) ? save.difficultyMode : 'adventure';
        selectedBuild = BUILD_DEFINITIONS[save && save.selectedBuild] ? save.selectedBuild : 'vanguard';
    const rawChallengeState = save && save.challengeState && typeof save.challengeState === 'object' ? save.challengeState : {};
    challengeState = OPTIONAL_CHALLENGE_IDS.reduce((result, id) => {
        const value = rawChallengeState[id];
        result[id] = typeof value === 'boolean' ? value : false;
            return result;
    }, {});
    const rawStats = save && save.phase3Stats && typeof save.phase3Stats === 'object' ? save.phase3Stats : {};
    phase3Stats = Object.keys(phase3Stats).reduce((result, key) => {
        result[key] = Number.isFinite(rawStats[key]) ? Math.max(0, rawStats[key]) : result[key];
        return result;
    }, { ...phase3Stats });
        const rawBestiary = save && save.bestiary && typeof save.bestiary === 'object' && !Array.isArray(save.bestiary)
            ? save.bestiary : {};
        bestiary = Object.keys(BESTIARY_DEFINITIONS).reduce((result, type) => {
            const count = rawBestiary[type];
            result[type] = Number.isSafeInteger(count) && count >= 0 ? count : 0;
            return result;
        }, {});
    }

    function getDifficultyMultiplier() {
        return (DIFFICULTY_MODES[difficultyMode] || DIFFICULTY_MODES.adventure).multiplier;
    }

    function createSeededRandom(seed) {
        let state = seed >>> 0;
        return () => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return state / 0x100000000;
        };
    }

    function getLevelRandom() {
        return levelGenerationRandom ? levelGenerationRandom() : Math.random();
    }

    function applyBuildStats() {
        const build = BUILD_DEFINITIONS[selectedBuild] || BUILD_DEFINITIONS.vanguard;
        const previousMaxHp = player.maxHp;
        const healthRatio = previousMaxHp > 0 ? Math.max(0, Math.min(1, player.hp / previousMaxHp)) : 1;
        const shopHealthBonus = player._shopHealthBonus || 0;
        let baseMaxHp = (player.maxHp - shopHealthBonus) / (player._buildHpMultiplier || 1);
        if (player.maxHp <= BASE_PLAYER_HP && baseMaxHp > BASE_PLAYER_HP) baseMaxHp = BASE_PLAYER_HP;
        player.maxHp = Math.min(MAX_PLAYER_HP,
            Math.max(BASE_PLAYER_HP, Math.round(baseMaxHp * build.hp + shopHealthBonus)));
        player.hp = Math.min(player.maxHp, Math.round(player.maxHp * healthRatio));
        const baseDefense = player.defense - (player._buildDefenseBonus || 0) - (player._shopDefenseBonus || 0);
        player.defense = Math.max(0.1, Math.min(MAX_PLAYER_DEFENSE, baseDefense + build.defense + (player._shopDefenseBonus || 0)));
        const baseAttackDamage = (player.attackDamage - (player._shopDamageBonus || 0)) / (player._buildDamageMultiplier || 1);
        player.attackDamage = Math.max(1, Math.min(MAX_PLAYER_ATTACK_DAMAGE,
            baseAttackDamage * build.damage + (player._shopDamageBonus || 0)));
        const baseSpeed = (player.speed - (player._shopSpeedBonus || 0)) / (player._buildSpeedMultiplier || 1);
        player.speed = Math.min(MAX_PLAYER_SPEED, Math.max(0.1, baseSpeed * build.speed + (player._shopSpeedBonus || 0)));
        player.attackRange = 60 * (selectedBuild === 'ranger' ? 1.25 : 1);
        player._buildHpMultiplier = build.hp;
        player._buildDefenseBonus = build.defense;
        player._buildDamageMultiplier = build.damage;
        player._buildSpeedMultiplier = build.speed;
        player._buildDashSpeedMultiplier = build.dashSpeed;
    }

    function setDifficulty(value) {
        if (!DIFFICULTY_MODES[value]) return;
        difficultyMode = value;
        const description = document.getElementById('difficulty-description');
        if (description) description.textContent = `${DIFFICULTY_MODES[value].description} Multiplicateur ×${DIFFICULTY_MODES[value].multiplier}.`;
        saveGame(true);
    }

    function setBuild(value) {
        if (!BUILD_DEFINITIONS[value]) return;
        selectedBuild = value;
        applyBuildStats();
        recordCurrentBuildMaxedStats();
        updateMenuStats();
        renderPhase3();
        saveGame(true);
    }

    function getIncomingDamage(baseDamage) {
        const relicMultiplier = player.relics.includes('shell') ? 0.9 : 1;
        const afterDefense = baseDamage * (1 - Math.min(MAX_PLAYER_DEFENSE, player.defense)) * relicMultiplier;
        const glassCannonMultiplier = challengeState['glass-cannon'] ? 1.35 : 1;
        return Math.max(1, Math.floor(afterDefense * glassCannonMultiplier));
    }

    function receiveDamage(baseDamage) {
        const damage = getIncomingDamage(baseDamage);
        if (selectedBuild === 'paladin' && getLevelRandom() < 0.25) {
            spawnDamageText(player.x, player.y - player.radius - 10, window.t('BLOQUÉ'), '#66fcf1');
            playCue('parry');
            return 0;
        }
        player.hp -= damage;
        phase3Stats.damageTaken += damage;
        return damage;
    }

    function getLocalDateString() {
        const d = new Date();
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    function dailySeed(date = getLocalDateString()) {
        let hash = 2166136261;
        for (let i = 0; i < date.length; i++) hash = Math.imul(hash ^ date.charCodeAt(i), 16777619);
        return Math.abs(hash >>> 0);
    }

    function formatChallengeCode(date, seed) {
        return `DNG1-${date.replace(/-/g, '')}-${(seed >>> 0).toString(16).padStart(8, '0')}`;
    }

    function parseChallengeCode(value) {
        const input = String(value || '').trim();
        let code = input;
        try {
            if (/^https?:\/\//i.test(input)) {
                code = new URL(input).searchParams.get('challenge') || '';
            }
        } catch (error) {
            return null;
        }
        const match = /^DNG1-(\d{4})(\d{2})(\d{2})-([0-9a-f]{8})$/i.exec(code);
        if (!match) return null;
        const date = `${match[1]}-${match[2]}-${match[3]}`;
        const parsedDate = new Date(`${date}T00:00:00.000Z`);
        if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) return null;
        return { date, seed: Number.parseInt(match[4], 16) >>> 0 };
    }

    function challengeShareUrl(code) {
        if (window.location.protocol === 'file:') return code;
        const url = new URL(window.location.href);
        url.searchParams.set('challenge', code);
        return url.toString();
    }

    async function copyShareText(text, successMessage) {
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
            } else {
                const field = document.createElement('textarea');
                field.value = text;
                field.setAttribute('readonly', '');
                field.style.position = 'fixed';
                field.style.opacity = '0';
                document.body.appendChild(field);
                let copied = false;
                try {
                    field.select();
                    copied = document.execCommand('copy');
                } finally {
                    field.remove();
                }
                if (!copied) throw new Error('Le navigateur a refusé la copie dans le presse-papiers.');
            }
            showNotification(successMessage, 4500);
            return true;
        } catch (error) {
            console.error('Impossible de copier le partage du défi :', error);
            const manualCopy = window.prompt('La copie automatique a échoué. Copiez le texte ci-dessous :', text);
            showNotification(manualCopy === null
                ? window.t('Partage annulé. Le résultat reste disponible à l’écran.')
                : window.t('Texte de partage prêt à être copié.'), 5000);
            return false;
        }
    }

    async function copyDailyChallengeCode() {
        const date = dailyChallenge ? dailyChallenge.date : getLocalDateString();
        const seed = dailyChallenge ? dailyChallenge.seed : dailySeed(date);
        const code = formatChallengeCode(date, seed);
        const input = document.getElementById('challenge-code-input');
        if (input) input.value = code;
        const url = challengeShareUrl(code);
        if (navigator.share) {
            try {
                await navigator.share({
                    title: 'Défi quotidien Dungeons',
                    text: `Jouez le même défi seedé : ${code}`,
                    url
                });
                return true;
            } catch (error) {
                if (error && error.name === 'AbortError') return false;
                console.error('Le partage natif du défi a échoué :', error);
            }
        }
        return copyShareText(url, window.t('Lien du défi copié. Partagez-le pour jouer la même seed.'));
    }

    function formatChallengeDuration(seconds) {
        const total = Math.max(0, Math.floor(seconds));
        return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`;
    }

    function getDailyChallengeResultText() {
        if (!dailyChallenge || !dailyChallenge.result) return '';
        const result = dailyChallenge.result;
        const code = formatChallengeCode(dailyChallenge.date, dailyChallenge.seed);
        const resultLabel = result.outcome === 'victory' ? 'Victoire' : 'Défaite';
        return [
            `Dungeons: The Curse of the Dungeon — défi ${dailyChallenge.date}`,
            `${resultLabel} · Score ${result.score} · Durée ${formatChallengeDuration(result.durationSeconds)}`,
            `Build ${result.build} · Difficulté ${result.difficulty}`,
            `Modificateurs : ${getDailyChallengeModifierLabels().join(' · ')}`,
            `Seed ${dailyChallenge.seed}`,
            `Rejouer : ${challengeShareUrl(code)}`
        ].join('\n');
    }

    async function shareDailyChallengeResult() {
        const text = getDailyChallengeResultText();
        if (!text) {
            showNotification(window.t('Aucun résultat de défi quotidien à partager.'));
            return false;
        }
        if (navigator.share) {
            try {
                await navigator.share({ title: 'Résultat du défi quotidien', text });
                return true;
            } catch (error) {
                if (error && error.name === 'AbortError') return false;
                console.error('Le partage natif a échoué :', error);
            }
        }
        return copyShareText(text, window.t('Résultat copié. Vous pouvez maintenant le partager.'));
    }

    function finishDailyChallenge(outcome) {
        if (activeChallenge !== 'daily' || !dailyChallenge) return;
        const start = Date.parse(dailyChallenge.startedAt);
        dailyChallenge.result = {
            outcome,
            score: Math.max(0, Math.floor(score)),
            durationSeconds: Number.isFinite(start) ? Math.max(0, Math.floor((Date.now() - start) / 1000)) : 0,
            build: selectedBuild,
            difficulty: difficultyMode
        };
        saveGame(true);
    }

    function startDailyChallenge(seedOverride = null, dateOverride = null) {
        clearChallengeRuntimeState({ keepChallengeConfig: true });
        newGamePlusRunActive = false;
        const date = dateOverride || getLocalDateString();
        const seed = seedOverride === null ? dailySeed(date) : seedOverride;
        const code = typeof date === 'string' ? formatChallengeCode(date, seed) : '';
        if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || !parseChallengeCode(code)) {
            showNotification(window.t('Code de défi invalide. Vérifiez la date et la seed.'));
            return false;
        }
        dailyChallenge = {
            date,
            seed,
            code,
            startedAt: new Date().toISOString(),
            modifiers: getDailyChallengeModifierIds(seed),
            started: true
        };
        levelGenerationRandom = null;
        bossRushState = null;
        activeChallenge = 'daily';
        const previousHp = player.hp;
        const previousScore = score;
        score = 0;
        player.hp = player.maxHp;
        if (!loadLevel(0, 0)) {
            activeChallenge = null;
            dailyChallenge = null;
            player.hp = previousHp;
            score = previousScore;
            renderPhase3();
            showNotification(window.t('Impossible de démarrer le défi quotidien.'));
            return false;
        }
        phase3Stats.runs++;
        enterPlayingState();
        saveGame(true);
        showNotification(window.t('☀ Défi quotidien ') + dailyChallenge.date + window.t(' — seed ') + dailyChallenge.seed, 5000);
        renderPhase3();
        return true;
    }

    function startChallengeFromCode() {
        const input = document.getElementById('challenge-code-input');
        const parsed = parseChallengeCode(input && input.value);
        if (!parsed) {
            showNotification(window.t('Code ou lien invalide. Format attendu : DNG1-AAAAMMJJ-XXXXXXXX.'));
            return false;
        }
        return startDailyChallenge(parsed.seed, parsed.date);
    }

    function startDailyChallengeFromUrl() {
        const url = new URL(window.location.href);
        const code = url.searchParams.get('challenge');
        if (!code) return false;
        const input = document.getElementById('challenge-code-input');
        if (input) input.value = code;
        const parsed = parseChallengeCode(code);
        if (!parsed) {
            showNotification(window.t('Le lien contient un code de défi invalide.'));
            return false;
        }
        if (!startDailyChallenge(parsed.seed, parsed.date)) return false;
        url.searchParams.delete('challenge');
        window.history.replaceState(null, '', url.toString());
        return true;
    }

    function renderEndlessMode() {
        const startButton = document.getElementById('endless-start-btn');
        const records = document.getElementById('endless-records');
        const goals = document.getElementById('endless-mastery-goals');
        if (startButton) startButton.hidden = !newGamePlusUnlocked;
        if (records) {
            const bestWave = Math.max(endlessModeState.bestWave, endlessModeState.currentWave);
            records.textContent = `Meilleure vague atteinte : ${bestWave} · Meilleure série nettoyée : ${endlessModeState.bestClearedWave} · Meilleur score : ${endlessModeState.bestScore}`;
        }
        if (goals) {
            goals.innerHTML = ENDLESS_MASTERY_GOALS.map(goal => {
                const completed = endlessModeState.claimedMilestones.includes(goal.wave);
                const progress = Math.min(endlessModeState.bestClearedWave, goal.wave);
                const reward = goal.skin ? window.t(`${goal.gold} Or + skin exclusif`) : `${goal.gold} ${window.t('Or')}`;
                return `<div class="endless-mastery-goal${completed ? ' completed' : ''}"><strong>${completed ? '✓ ' : ''}${goal.label}</strong><span>${completed ? window.t('Récompense obtenue') : `${progress} / ${goal.wave} ${window.t('vagues nettoyées')} · ${reward}`}</span></div>`;
            }).join('');
        }
    }

    function startEndlessMode() {
        if (!newGamePlusUnlocked) {
            showNotification(window.t('Le mode sans fin se débloque après avoir terminé la campagne.'));
            return false;
        }
        clearChallengeRuntimeState({ keepChallengeConfig: false });
        newGamePlusRunActive = false;
        endlessModeState.active = true;
        endlessModeState.currentWave = 1;
        endlessModeState.bestWave = Math.max(endlessModeState.bestWave, 1);
        endlessModeState.lastRunWave = 0;
        endlessRunEnded = false;
        activeChallenge = 'endless';
        const previousHp = player.hp;
        const previousScore = score;
        score = 0;
        player.hp = player.maxHp;
        if (!loadLevel(0, 0)) {
            endlessModeState.active = false;
            endlessModeState.currentWave = 0;
            endlessRunEnded = false;
            activeChallenge = null;
            player.hp = previousHp;
            score = previousScore;
            renderPhase3();
            showNotification(window.t('Impossible de démarrer le mode sans fin.'));
            return false;
        }
        phase3Stats.runs++;
        enterPlayingState();
        saveGame(true);
        renderPhase3();
        showNotification(window.t('Mode sans fin lancé : chaque vague sera plus difficile.'));
        return true;
    }

    function advanceEndlessWave() {
        if (activeChallenge !== 'endless' || !endlessModeState.active) {
            reportRuntimeError(new Error('État du mode sans fin invalide au changement de vague'), 'Mode sans fin');
            return false;
        }

        const clearedWave = endlessModeState.currentWave;
        endlessModeState.bestClearedWave = Math.max(endlessModeState.bestClearedWave, clearedWave);
        endlessModeState.lastRunWave = clearedWave;
        endlessModeState.bestScore = Math.max(endlessModeState.bestScore, Math.floor(score));
        if (clearedWave >= 10) {
            updateMissionProgress('endless-ten-waves', 1, 'set');
            updateSecondaryMissionMilestones();
        }
        ENDLESS_MASTERY_GOALS.forEach(goal => {
            if (clearedWave < goal.wave || endlessModeState.claimedMilestones.includes(goal.wave)) return;
            endlessModeState.claimedMilestones.push(goal.wave);
            player.gold += goal.gold;
            if (goal.skin && !player.ownedSkins.includes(goal.skin)) {
                player.ownedSkins.push(goal.skin);
            }
            const masteryParts = [window.t('🏆 Maîtrise du sans-fin : '), window.t(goal.label), window.t(' · +') + goal.gold + window.t(' Or')];
            if (goal.skin) {
                masteryParts.push(window.t(' · Skin Conquérant éternel débloqué'));
            }
            showNotification(masteryParts.join(''), 5000);
        });
        if (ENDLESS_MASTERY_GOALS.some(goal => goal.wave === clearedWave && goal.skin)) {
            updateCollectionMissions();
        }
        updateGameCompletionDisplay();

        const levelOrder = worldsData.flatMap((world, worldIndex) =>
            world.levels.map((level, levelIndex) => ({ worldIndex, levelIndex }))
        );
        const currentIndex = levelOrder.findIndex(level =>
            level.worldIndex === currentWorldIndex && level.levelIndex === currentLevelIndex
        );
        if (currentIndex < 0 || !levelOrder.length) {
            reportRuntimeError(new Error('Niveau courant absent de la rotation sans fin'), 'Mode sans fin');
            return false;
        }
        const nextLevel = levelOrder[(currentIndex + 1) % levelOrder.length];
        endlessModeState.currentWave = clearedWave + 1;
        endlessModeState.bestWave = Math.max(endlessModeState.bestWave, endlessModeState.currentWave);
        if (!loadLevel(nextLevel.worldIndex, nextLevel.levelIndex)) {
            endlessModeState.active = false;
            endlessModeState.currentWave = 0;
            activeChallenge = null;
            endlessRunEnded = false;
            saveGame(true);
            leavePlayingState();
            gameState = 'TITLE';
            showOverlay('title-screen');
            showNotification(window.t('Le mode sans fin a été arrêté car la vague suivante n’a pas pu être chargée.'));
            return false;
        }
        saveGame(true);
        renderEndlessMode();
        showNotification(window.t('Vague ') + clearedWave + window.t(' terminée · Vague ') + endlessModeState.currentWave + window.t(' : ') + endlessModeDifficultyLabel(), 4000);
        return true;
    }

    function endlessModeDifficultyLabel() {
        const wave = Math.max(1, endlessModeState.currentWave);
        const hpMultiplier = 1 + Math.min(7, (wave - 1) * 0.06);
        const damageMultiplier = 1 + Math.min(3, (wave - 1) * 0.025);
        const extraEnemies = Math.min(8, Math.floor((wave - 1) / 5));
        return window.t('ennemis ×') + hpMultiplier.toFixed(1) + window.t(' PV / ×') + damageMultiplier.toFixed(1) + window.t(' dégâts, +') + extraEnemies + window.t(' ennemis max');
    }

    function startBossRush() {
        clearChallengeRuntimeState({ keepChallengeConfig: true });
        newGamePlusRunActive = false;
        const bossOrder = worldsData.map((world, worldIndex) => ({
            worldIndex,
            levelIndex: world.levels.findIndex(level => level.isBoss)
        }));
        if (bossOrder.some(boss => boss.levelIndex < 0)) {
            showNotification(window.t('Impossible de démarrer le Boss-Rush : un boss est introuvable.'));
            return false;
        }
        dailyChallenge = null;
        bossRushState = { active: true, bossesDefeated: [], bossOrder, bonusGold: 3000 };
        activeChallenge = 'boss-rush';
        const previousHp = player.hp;
        const previousScore = score;
        score = 0;
        player.hp = player.maxHp;
        const firstBoss = bossOrder[0];
        if (!loadLevel(firstBoss.worldIndex, firstBoss.levelIndex)) {
            activeChallenge = null;
            bossRushState = null;
            player.hp = previousHp;
            score = previousScore;
            renderPhase3();
            showNotification(window.t('Impossible de démarrer le Boss-Rush.'));
            return false;
        }
        phase3Stats.runs++;
        enterPlayingState();
        saveGame(true);
        showNotification(window.t('👑 Boss-Rush lancé : vainquez les trois boss à la suite !'), 5000);
        renderPhase3();
        return true;
    }

    function toggleOptionalChallenge(id, enabled) {
        if (!['no-potion', 'speed-run', 'glass-cannon'].includes(id)) return;
        challengeState[id] = Boolean(enabled);
        if (!enabled && gameState === 'PLAYING' && currentLevelChallengeSnapshot.includes(id)) {
            currentLevelChallengeSnapshot = currentLevelChallengeSnapshot.filter(challengeId => challengeId !== id);
        }
        if (id === 'speed-run') {
            runTimerRemaining = enabled ? SPEED_RUN_LIMIT_SECONDS : null;
            if (enabled) {
                runTimerStartTime = performance.now();
                runTimerPausedDuration = 0;
            }
            updateRunTimerDisplay();
        }
        saveGame(true);
    }

    function updateRunTimerDisplay() {
        const timerGroup = document.getElementById('run-timer-group');
        const timerDisplay = document.getElementById('run-timer-display');
        const timerActive = challengeState['speed-run'] && runTimerRemaining !== null;
        if (timerGroup) timerGroup.hidden = !timerActive;
        if (timerDisplay && timerActive) {
            const totalSeconds = Math.max(0, Math.ceil(runTimerRemaining));
            timerDisplay.textContent = `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
        }
    }

    function openPhase3() {
        phase3ReturnState = gameState === 'PAUSED' ? 'PAUSED' : 'TITLE';
        missionsReturnState = gameState;
        if (gameState === 'PLAYING') leavePlayingState();
        gameState = 'PHASE3';
        showOverlay('phase3-screen');
    }
    function closePhase3() {
        const restoreState = phase3ReturnState === 'PAUSED' ? 'PAUSED' : 'TITLE';
        gameState = restoreState;
        if (restoreState === 'PAUSED') { updatePauseStats(); showOverlay('pause-screen'); } else showOverlay('title-screen');
    }
    function renderPhase3() {
        const difficulty = document.getElementById('difficulty-select');
        const build = document.getElementById('build-select');
        if (difficulty) difficulty.value = difficultyMode;
        if (build) build.value = selectedBuild;
        const desc = document.getElementById('difficulty-description');
        if (desc) desc.textContent = `${DIFFICULTY_MODES[difficultyMode].description} Multiplicateur ×${getDifficultyMultiplier()}.`;
        const phase3Runs = document.getElementById('phase3-runs');
        const phase3Victories = document.getElementById('phase3-victories');
        const phase3Score = document.getElementById('phase3-score');
        const phase3Kills = document.getElementById('phase3-kills');
        const phase3NewGamePlus = document.getElementById('phase3-ngplus');
        const phase3PlayTime = document.getElementById('phase3-play-time');
        const newGamePlusButton = document.getElementById('phase3-newgameplus-btn');
        const newGamePlusDescription = document.getElementById('newgameplus-description');
        renderEndlessMode();
        if (phase3Runs) phase3Runs.textContent = phase3Stats.runs;
        if (phase3Victories) phase3Victories.textContent = phase3Stats.victories;
        if (phase3Score) phase3Score.textContent = Math.floor(phase3Stats.bestScore);
        if (phase3NewGamePlus) phase3NewGamePlus.textContent = newGamePlusLevel;
        if (phase3PlayTime) phase3PlayTime.textContent = formatPlayTime(phase3Stats.playSeconds);
        if (newGamePlusButton) {
            newGamePlusButton.hidden = !newGamePlusUnlocked;
            newGamePlusButton.style.display = newGamePlusUnlocked ? '' : 'none';
            newGamePlusButton.textContent = `COMMENCER NEW GAME+ ${newGamePlusLevel + 1} ▶`;
        }
        if (newGamePlusDescription) {
            newGamePlusDescription.textContent = newGamePlusUnlocked
                ? `Cycle actuel : ${newGamePlusLevel}. Vos améliorations sont conservées ; les ennemis gagnent 15% de PV et 8% de dégâts par cycle.`
                : 'Terminez la campagne pour débloquer New Game+ et conserver vos améliorations.';
        }
        const bestiaryTypes = Object.keys(BESTIARY_DEFINITIONS);
        const bestiaryTotal = bestiaryTypes.reduce((total, type) => total + (bestiary[type] || 0), 0);
        if (phase3Kills) phase3Kills.textContent = bestiaryTotal;
        const phase3Levers = document.getElementById('phase3-levers');
        const leversTotal = Math.max(getUniqueLeversActivated(), getPersistedLeversCount());
        if (phase3Levers) phase3Levers.textContent = `${Math.min(leversTotal, 10)} / 10`;
        const perks = document.getElementById('build-perks');
        if (perks) perks.innerHTML = (BUILD_DEFINITIONS[selectedBuild].perks || []).map(perk => `<span class="phase3-pill">${window.t(perk)}</span>`).join('');
        const challenges = document.getElementById('challenge-list');
        if (challenges) challenges.innerHTML = [['no-potion','Sans potion'],['speed-run','Speed-run (−30 s : 2 min 30 par niveau)'],['glass-cannon','Canon de verre (+35% dégâts reçus)']].map(([id,label]) => `<label><span>${label}</span><input type="checkbox" ${challengeState[id] ? 'checked' : ''} onchange="toggleOptionalChallenge('${id}',this.checked)"></label>`).join('');
        const bestiaryList = document.getElementById('bestiary-list');
        if (bestiaryList) {
            const discovered = bestiaryTypes.filter(type => (bestiary[type] || 0) > 0).length;
            const totalCount = document.getElementById('bestiary-total');
            const discoveryCount = document.getElementById('bestiary-discovery');
            if (totalCount) totalCount.textContent = `${bestiaryTotal} élimination${bestiaryTotal === 1 ? '' : 's'}`;
            if (discoveryCount) discoveryCount.textContent = `${discovered} / ${bestiaryTypes.length} espèces rencontrées`;
            bestiaryList.replaceChildren(...bestiaryTypes.map(type => {
                const definition = BESTIARY_DEFINITIONS[type];
                const count = bestiary[type] || 0;
                const entry = document.createElement('article');
                entry.className = `bestiary-entry${count ? ' is-discovered' : ' is-unknown'}`;

                const icon = document.createElement('span');
                icon.className = 'bestiary-entry-icon';
                icon.setAttribute('aria-hidden', 'true');
                icon.textContent = definition.icon;

                const details = document.createElement('div');
                details.className = 'bestiary-entry-details';
                const name = document.createElement('strong');
                name.textContent = definition.label;
                const description = document.createElement('small');
                description.textContent = definition.description;
                details.append(name, description);

                const countLabel = document.createElement('span');
                countLabel.className = 'bestiary-entry-count';
                countLabel.textContent = count ? `${count} vaincu${count === 1 ? '' : 's'}` : 'Non rencontré';

                entry.append(icon, details, countLabel);
                return entry;
            }));
        }
        const stats = document.getElementById('advanced-stats');
        if (stats) stats.innerHTML = `<table class="phase3-table"><tr><td>Parties / victoires</td><td>${phase3Stats.runs} / ${phase3Stats.victories}</td></tr><tr><td>Temps total joué</td><td>${formatPlayTime(phase3Stats.playSeconds)}</td></tr><tr><td>Meilleur score</td><td>${Math.floor(phase3Stats.bestScore)}</td></tr><tr><td>Dégâts infligés / reçus</td><td>${Math.floor(phase3Stats.damageDealt)} / ${Math.floor(phase3Stats.damageTaken)}</td></tr><tr><td>Défi quotidien / Boss-Rush</td><td>${phase3Stats.dailyWins} / ${phase3Stats.bossRushWins}</td></tr><tr><td>${window.t('Leviers activés')}</td><td>${Math.min(Math.max(getUniqueLeversActivated(), getPersistedLeversCount()), 10)} / 10</td></tr></table>`;
        const status = document.getElementById('challenge-status');
        if (status) {
            status.textContent = activeChallenge === 'daily' && dailyChallenge
                ? `Défi seed ${dailyChallenge.seed} du ${dailyChallenge.date} · ${getDailyChallengeModifierLabels().join(' · ')}`
                : activeChallenge === 'endless' && endlessModeState.active
                    ? `Mode sans fin · Vague ${endlessModeState.currentWave} · ${endlessModeDifficultyLabel()}`
                : activeChallenge === 'boss-rush' && bossRushState
                    ? `Boss-Rush : ${bossRushState.bossesDefeated.length} / ${bossRushState.bossOrder.length} boss vaincus`
                    : dailyChallenge && dailyChallenge.result
                        ? `Dernier défi ${dailyChallenge.date} · ${dailyChallenge.result.outcome === 'victory' ? 'victoire' : 'défaite'} · score ${dailyChallenge.result.score}`
                        : 'Aucun mode spécial actif.';
        }
        renderPhase4();
    }
    function getPhase4Audit() {
        const progressionMissions = secondaryMissionDefinitions.filter(mission => mission.section.includes('Progression'));
        const completedMissions = secondaryMissionDefinitions.filter(mission => secondaryMissionProgress[mission.id] && secondaryMissionProgress[mission.id].completed).length;
        const missionIds = secondaryMissionDefinitions.map(mission => mission.id);
        const missionGoalKeys = secondaryMissionDefinitions.map(mission =>
            `${mission.description}|${mission.target}|${mission.unit}`
        );
        const rewardIds = Object.keys(SECONDARY_MISSION_REWARDS);
        const rewardSkins = secondaryMissionDefinitions
            .map(mission => SECONDARY_MISSION_REWARDS[mission.id]?.skin)
            .filter(Boolean);
        const missionCatalogComplete = missionIds.length === 30
            && new Set(missionIds).size === missionIds.length
            && new Set(secondaryMissionDefinitions.map(mission => mission.name)).size === missionIds.length
            && new Set(missionGoalKeys).size === missionIds.length;
        const rewardsComplete = rewardIds.length === missionIds.length
            && rewardIds.every(id => missionIds.includes(id))
            && secondaryMissionDefinitions.every(mission => {
                const reward = SECONDARY_MISSION_REWARDS[mission.id];
                return reward && Number.isFinite(Number(reward.gold))
                    && (mission.id === 'adventure-starts' ? Number(reward.gold) === 0 : Number(reward.gold) > 0)
                    && typeof reward.label === 'string' && reward.label.length > 0
                    && (!reward.skin || (VALID_SKIN_IDS.has(reward.skin)
                        && typeof reward.skinLabel === 'string' && reward.skinLabel.length > 0));
            })
            && new Set(rewardSkins).size === rewardSkins.length
            && rewardSkins.every(skin => VALID_SKIN_IDS.has(skin));
        const save = buildSaveData();
        const saveValid = save.saveVersion === SAVE_VERSION && Array.isArray(save.ownedSkins) && save.ownedSkins.includes('default') && save.missionTracking && Array.isArray(save.missionTracking.claimedMissionRewards);
        const renderedProductIds = Array.from(document.querySelectorAll('[data-product-id]'))
            .map(button => button.dataset.productId);
        const expectedProductIds = new Set(COLLECTIBLE_PRODUCT_IDS);
        const renderedProductIdSet = new Set(renderedProductIds);
        const catalogComplete = expectedProductIds.size === COLLECTIBLE_PRODUCT_IDS.length
            && renderedProductIds.length === expectedProductIds.size
            && renderedProductIdSet.size === renderedProductIds.length
            && [...expectedProductIds].every(id => renderedProductIdSet.has(id));
        return {
            progressionMissions,
            completedMissions,
            totalMissions: secondaryMissionDefinitions.length,
            missionCatalogComplete,
            rewardsComplete,
            saveValid,
            catalogComplete,
            expectedProductCount: expectedProductIds.size,
            renderedProductCount: renderedProductIds.length
        };
    }

    function renderPhase4() {
        const summary = document.getElementById('phase4-mission-summary');
        const auditContainer = document.getElementById('phase4-save-audit');
        if (!summary || !auditContainer) return;
        const audit = getPhase4Audit();
        const progressionDone = audit.progressionMissions.filter(mission => secondaryMissionProgress[mission.id] && secondaryMissionProgress[mission.id].completed).length;
        const progressionPercent = audit.progressionMissions.length ? Math.round((progressionDone / audit.progressionMissions.length) * 100) : 0;
        summary.innerHTML = `<div class="phase4-summary"><div class="phase4-kpi"><strong>${progressionDone}/${audit.progressionMissions.length}</strong><span>Objectifs de progression</span></div><div class="phase4-kpi"><strong>${audit.completedMissions}/${audit.totalMissions}</strong><span>Missions terminées</span></div><div class="phase4-kpi"><strong>${progressionPercent}%</strong><span>Progression des mondes</span></div></div><div class="phase4-mission-list">${audit.progressionMissions.map(mission => { const state = secondaryMissionProgress[mission.id] || { current: 0, target: mission.target }; const done = Boolean(state.completed); return `<div class="phase4-mission"><span>${done ? '✓' : '○'} ${mission.name}<small> · ${state.current}/${mission.target} ${mission.unit}</small></span><strong class="${done ? 'phase4-status-ok' : 'phase4-status-warn'}">${done ? 'TERMINÉE' : 'EN COURS'}</strong></div>`; }).join('')}</div>`;
        auditContainer.innerHTML = `<div class="phase4-audit-list"><div class="phase4-audit"><span>Catalogue des missions</span><strong class="${audit.missionCatalogComplete ? 'phase4-status-ok' : 'phase4-status-warn'}">${audit.missionCatalogComplete ? `${audit.totalMissions} missions uniques` : 'À VÉRIFIER'}</strong></div><div class="phase4-audit"><span>Récompenses des missions</span><strong class="${audit.rewardsComplete ? 'phase4-status-ok' : 'phase4-status-warn'}">${audit.rewardsComplete ? 'VALIDES' : 'À VÉRIFIER'}</strong></div><div class="phase4-audit"><span>Catalogue boutique</span><strong class="${audit.catalogComplete ? 'phase4-status-ok' : 'phase4-status-warn'}">${audit.renderedProductCount}/${audit.expectedProductCount} produits ${audit.catalogComplete ? '· VALIDE' : '· À VÉRIFIER'}</strong></div><div class="phase4-audit"><span>Sauvegarde locale</span><strong class="${audit.saveValid ? 'phase4-status-ok' : 'phase4-status-warn'}">${audit.saveValid ? 'COHÉRENTE' : 'À VÉRIFIER'}</strong></div></div>`;
    }

    function runPhase4Audit(notify = false) {
        const audit = getPhase4Audit();
        renderPhase4();
        const valid = audit.missionCatalogComplete && audit.rewardsComplete && audit.saveValid && audit.catalogComplete;
        if (notify) showNotification(valid ? window.t('✓ Phase 4 : sauvegarde et progression vérifiées.') : window.t('⚠ Phase 4 : une vérification nécessite votre attention.'), 4200);
        return valid;
    }

    async function saveToSlot() {
        // Comme saveGameNow : sans cette garde, un état par défaut (schéma futur
        // bloquant l'écriture) pouvait écraser un slot valide avec la bannière
        // trompeuse « Slot enregistré. »
        if (!saveWritesAuthorized) {
            showNotification(window.t('Enregistrement impossible : une sauvegarde locale plus récente (schéma futur) bloque l’écriture.'));
            return false;
        }
        const slot = document.getElementById('save-slot-select').value;
        const key = `dungeonsSaveSlot${slot}`;
        const save = buildSaveData();
        const serialized = JSON.stringify(save);
        if (!await persistSaveRecord(key, serialized, { force: true })) {
            showNotification(window.t('Échec de l’enregistrement du slot ') + (Number(slot) + 1) + window.t('. Vérifiez que le stockage est disponible.'));
            return false;
        }
        showNotification(window.t('Slot ') + (Number(slot) + 1) + window.t(' enregistré.'));
        return true;
    }
    async function loadFromSlot() {
        const slot = document.getElementById('save-slot-select').value;
        const data = await readSaveRecordWithFallback(`dungeonsSaveSlot${slot}`);
        if (!data) {
            showNotification(window.t('Slot vide.'));
            return false;
        }

        let save;
        try {
            save = JSON.parse(data);
        } catch (error) {
            showNotification(window.t('Slot invalide : le JSON est corrompu.'));
            return false;
        }
        if (!validateImportedSave(save)) {
            showNotification(window.t('Slot invalide : format ou version non pris en charge.'));
            return false;
        }

        const previousSave = await readSaveRecordWithFallback('dungeonsSave');
        let saveReplaced = false;
        try {
            if (!await persistSaveRecord('dungeonsSave', data, { force: true })) {
                throw new Error('La sauvegarde du slot n’a pas pu être enregistrée dans le stockage disponible.');
            }
            saveReplaced = true;
            const loaded = loadGameSave(data, { skipFallbackSaveSync: true });
            // loadGameSave retourne hasSavedProgress (état), pas un succès : un slot
            // valide enregistré avant la première partie a hasSavedProgress à false
            // alors que son état a bien été appliqué — ce n'est pas un échec.
            if (!loaded && hasSavedProgress) throw new Error('La sauvegarde n’a pas pu être restaurée.');
            updateMenuStats();
            renderOwnedSkins();
            updateShopCards();
            renderPhase3();
            updateGameCompletionDisplay();
            showNotification(window.t('Slot ') + (Number(slot) + 1) + window.t(' chargé.'));
            return true;
        } catch (error) {
            if (saveReplaced) {
                try {
                    if (previousSave === null) {
                        localStorage.removeItem('dungeonsSave');
                        await deleteFallbackSaveRecord('dungeonsSave');
                    } else {
                        await persistSaveRecord('dungeonsSave', previousSave, { force: true });
                        loadGameSave(previousSave, { skipFallbackSaveSync: true });
                    }
                    renderPhase3();
                } catch (restoreError) {
                    console.error('Impossible de restaurer la sauvegarde principale après échec du chargement du slot :', restoreError);
                    showNotification(window.t('Erreur de chargement : la sauvegarde principale n’a pas pu être restaurée.'));
                    return false;
                }
            }
            showNotification(window.t('Impossible de charger ce slot : ') + error.message);
            return false;
        }
    }
    async function exportSaveJson() {
        const fileName = `dungeons-save-v${SAVE_VERSION}.json`;
        const saveJson = JSON.stringify(buildSaveData(), null, 2);
        if (typeof File === 'function' && typeof navigator.share === 'function') {
            const file = new File([saveJson], fileName, { type: 'application/json' });
            if (navigator.canShare?.({ files: [file] })) {
                try {
                    await navigator.share({ files: [file], title: window.t('Sauvegarde Dungeons') });
                    return;
                } catch (error) {
                    if (error.name === 'AbortError') return;
                    console.warn('Le partage de la sauvegarde a échoué ; tentative de téléchargement :', error);
                }
            }
        }

        const blob = new Blob([saveJson], { type: 'application/json' });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = fileName;
        link.hidden = true;
        document.body.appendChild(link);
        try {
            link.click();
            showNotification(window.t('Export de sauvegarde lancé.'), 3500);
        } catch (error) {
            URL.revokeObjectURL(objectUrl);
            link.remove();
            console.error('Impossible de lancer le téléchargement de la sauvegarde :', error);
            showNotification(window.t('Impossible d’exporter la sauvegarde.'));
            return;
        }
        window.setTimeout(() => {
            URL.revokeObjectURL(objectUrl);
            link.remove();
        }, 60_000);
    }
    function validateImportedSave(save) {
        if (!save || typeof save !== 'object' || Array.isArray(save)) return false;
        const version = save.saveVersion === undefined ? 1 : save.saveVersion;
        if (!Number.isInteger(version) || version < 1 || version > SAVE_VERSION) return false;
        const maxSafeValue = Number.MAX_SAFE_INTEGER;
        const maxFrameMovement = Math.hypot(WORLD_WIDTH, WORLD_HEIGHT);
        const hasValidNumericValues = root => {
            const pending = [root];
            while (pending.length) {
                const value = pending.pop();
                if (typeof value === 'number') {
                    if (!Number.isFinite(value) || value < 0 || value > maxSafeValue) return false;
                } else if (value && typeof value === 'object') {
                    Object.values(value).forEach(nested => pending.push(nested));
                }
            }
            return true;
        };
        if (!hasValidNumericValues(save)) return false;
        const isInRange = (value, min, max = maxSafeValue) =>
            typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
        const optionalInRange = (object, key, min, max = maxSafeValue) =>
            object[key] === undefined || isInRange(object[key], min, max);
        if (!Number.isSafeInteger(save.gold) || save.gold < 0) return false;
        if (!Array.isArray(save.ownedSkins) || save.ownedSkins.some(skin => typeof skin !== 'string')) return false;
        if (save.relics !== undefined
            && (!Array.isArray(save.relics) || save.relics.some(relic => !VALID_RELIC_IDS.has(relic)))) return false;
        if (save.hasSavedProgress !== undefined && typeof save.hasSavedProgress !== 'boolean') return false;
        if (!optionalInRange(save, 'newGamePlusLevel', 0)
            || (save.newGamePlusLevel !== undefined && !Number.isSafeInteger(save.newGamePlusLevel))
            || (save.newGamePlusUnlocked !== undefined && typeof save.newGamePlusUnlocked !== 'boolean')
            || (save.newGamePlusRunActive !== undefined && typeof save.newGamePlusRunActive !== 'boolean')) return false;

        if (!optionalInRange(save, 'defense', 0, 0.95)
            || !optionalInRange(save, 'attackDamage', 1)
            || !optionalInRange(save, 'maxHp', 1)
            || !optionalInRange(save, 'hp', 0)
            || !optionalInRange(save, 'speed', 0.1, maxFrameMovement)
            || !optionalInRange(save, 'score', 0)) return false;
        const maxHp = save.maxHp === undefined ? 120 : save.maxHp;
        const hp = save.hp === undefined ? maxHp : save.hp;
        if (hp > maxHp) return false;

        const build = BUILD_DEFINITIONS[save.selectedBuild] || BUILD_DEFINITIONS.vanguard;
        const buildModifiers = save.buildModifiers;
        if (buildModifiers !== undefined && buildModifiers !== null) {
            if (typeof buildModifiers !== 'object' || Array.isArray(buildModifiers)) return false;
            const buildRange = key => {
                const values = Object.values(BUILD_DEFINITIONS)
                    .map(buildDefinition => buildDefinition[key])
                    .filter(Number.isFinite);
                return [Math.min(...values), Math.max(...values)];
            };
            for (const key of ['hp', 'defense', 'damage', 'speed', 'dashSpeed']) {
                if (!optionalInRange(buildModifiers, key, ...buildRange(key))) return false;
            }
        }
        const shopUpgrades = save.shopUpgrades;
        if (shopUpgrades !== undefined && shopUpgrades !== null) {
            if (typeof shopUpgrades !== 'object' || Array.isArray(shopUpgrades)
                || !optionalInRange(shopUpgrades, 'health', 0)
                || !optionalInRange(shopUpgrades, 'defense', 0, 0.95)
                || !optionalInRange(shopUpgrades, 'damage', 0)
                || !optionalInRange(shopUpgrades, 'speed', 0, maxFrameMovement)) return false;
            if ((shopUpgrades.health !== undefined && !Number.isSafeInteger(shopUpgrades.health))
                || (shopUpgrades.health !== undefined && shopUpgrades.health > maxHp)) return false;
        }
        if (save.speed !== undefined) {
            const previousBuildSpeed = buildModifiers
                ? (buildModifiers.speed === undefined ? 1 : buildModifiers.speed)
                : build.speed;
            const shopSpeed = shopUpgrades && shopUpgrades.speed !== undefined
                ? shopUpgrades.speed : 0;
            const speedAfterBuildSelection = Math.max(
                0.1,
                ((save.speed - shopSpeed) / previousBuildSpeed) * build.speed + shopSpeed
            );
            if (!Number.isFinite(speedAfterBuildSelection) || speedAfterBuildSelection < 0.1) return false;
        }

        if ((save.maxHp !== undefined && !Number.isSafeInteger(save.maxHp))
            || (save.hp !== undefined && !Number.isSafeInteger(save.hp))
            || (save.score !== undefined && !Number.isSafeInteger(save.score))) return false;

        const worldIndex = save.currentWorldIndex === undefined ? 0 : save.currentWorldIndex;
        const levelIndex = save.currentLevelIndex === undefined ? 0 : save.currentLevelIndex;
        const unlockedWorld = save.maxUnlockedWorld === undefined ? 0 : save.maxUnlockedWorld;
        const unlockedLevel = save.maxUnlockedLevel === undefined ? 0 : save.maxUnlockedLevel;
        if (!Number.isInteger(worldIndex) || worldIndex < 0 || worldIndex >= worldsData.length
            || !Number.isInteger(levelIndex) || levelIndex < 0 || levelIndex >= worldsData[worldIndex].levels.length
            || !Number.isInteger(unlockedWorld) || unlockedWorld < 0 || unlockedWorld >= worldsData.length
            || !Number.isInteger(unlockedLevel) || unlockedLevel < 0
            || unlockedLevel >= worldsData[unlockedWorld].levels.length) return false;

        if (save.settings !== undefined) {
            if (!save.settings || typeof save.settings !== 'object' || Array.isArray(save.settings)
                || !optionalInRange(save.settings, 'masterVolume', 0, 100)
                || !optionalInRange(save.settings, 'musicVolume', 0, 100)
                || !optionalInRange(save.settings, 'sfxVolume', 0, 100)) return false;
        }
        if (save.secondaryMissionProgress !== undefined) {
            if (!save.secondaryMissionProgress || typeof save.secondaryMissionProgress !== 'object'
                || Array.isArray(save.secondaryMissionProgress)) return false;
            for (const mission of secondaryMissionDefinitions) {
                const progress = save.secondaryMissionProgress[mission.id];
                if (progress === undefined) continue;
                if (!progress || typeof progress !== 'object' || Array.isArray(progress)
                    || !optionalInRange(progress, 'current', 0, mission.target)
                    || (progress.current !== undefined && !Number.isSafeInteger(progress.current))
                    || (progress.target !== undefined
                        && (!Number.isSafeInteger(progress.target)
                            || (progress.target !== mission.target
                                && !(mission.id === 'collector' && progress.target > 0 && progress.target < mission.target)
                        && !(mission.id === 'side-missions-finished'
                            && ((version <= 6 && progress.target === 27)
                                || (version === 7 && progress.target === 28)
                                || (version >= 8 && version < SAVE_VERSION && progress.target === 29))))))
                    || (progress.completed !== undefined && typeof progress.completed !== 'boolean')) return false;
            }
        }
        if (save.missionTracking !== undefined) {
            if (!save.missionTracking || typeof save.missionTracking !== 'object' || Array.isArray(save.missionTracking)
                || !optionalInRange(save.missionTracking, 'consecutiveMonsterKills', 0)
                || (save.missionTracking.consecutiveMonsterKills !== undefined
                    && !Number.isSafeInteger(save.missionTracking.consecutiveMonsterKills))) return false;
            for (const key of ['defeatedBosses', 'claimedBossRewards']) {
                const values = save.missionTracking[key];
                if (values !== undefined && (!Array.isArray(values) || values.some(index =>
                    !Number.isInteger(index) || index < 0 || index >= worldsData.length
                ))) return false;
            }
            const challengeProgress = save.missionTracking.optionalChallengeLevelProgress;
            if (challengeProgress !== undefined) {
                const validLevelIds = new Set(worldsData.flatMap(world => world.levels.map(level => level.id)));
                if (!challengeProgress || typeof challengeProgress !== 'object' || Array.isArray(challengeProgress)
                    || Object.keys(challengeProgress).some(id => !OPTIONAL_CHALLENGE_IDS.includes(id))
                    || OPTIONAL_CHALLENGE_IDS.some(id => {
                        const values = challengeProgress[id];
                        return values !== undefined && (!Array.isArray(values)
                            || new Set(values).size !== values.length
                            || values.some(levelId => typeof levelId !== 'string' || !validLevelIds.has(levelId)));
                    })) return false;
            }
        }
        if (save.phase3Stats !== undefined) {
            const integerStats = ['runs', 'victories', 'deaths', 'bestScore', 'dailyWins', 'bossRushWins', 'playSeconds'];
            const decimalStats = ['damageDealt', 'damageTaken'];
            if (!save.phase3Stats || typeof save.phase3Stats !== 'object' || Array.isArray(save.phase3Stats)
                || [...integerStats, ...decimalStats].some(key =>
                    !optionalInRange(save.phase3Stats, key, 0)
                )
                || integerStats.some(key => save.phase3Stats[key] !== undefined
                    && !Number.isSafeInteger(save.phase3Stats[key]))) return false;
        }
        if (save.bestiary !== undefined) {
            if (!save.bestiary || typeof save.bestiary !== 'object' || Array.isArray(save.bestiary)
                || Object.keys(BESTIARY_DEFINITIONS).some(key =>
                    save.bestiary[key] !== undefined
                    && (!Number.isSafeInteger(save.bestiary[key]) || save.bestiary[key] < 0)
                )) return false;
        }
        if (save.dailyChallenge !== undefined && save.dailyChallenge !== null) {
            if (typeof save.dailyChallenge !== 'object' || Array.isArray(save.dailyChallenge)
                || (save.dailyChallenge.seed !== undefined
                    && (!Number.isInteger(save.dailyChallenge.seed) || save.dailyChallenge.seed < 0 || save.dailyChallenge.seed > 0xffffffff))
                || (save.dailyChallenge.date !== undefined
                    && (typeof save.dailyChallenge.date !== 'string'
                        || !parseChallengeCode(formatChallengeCode(save.dailyChallenge.date, save.dailyChallenge.seed || 0))))
                || (save.dailyChallenge.startedAt !== undefined
                    && (typeof save.dailyChallenge.startedAt !== 'string' || !Number.isFinite(Date.parse(save.dailyChallenge.startedAt))))) return false;
            if (save.dailyChallenge.result !== undefined) {
                const result = save.dailyChallenge.result;
                if (!result || typeof result !== 'object' || Array.isArray(result)
                    || !['victory', 'defeat'].includes(result.outcome)
                    || !Number.isSafeInteger(result.score) || result.score < 0
                    || !Number.isSafeInteger(result.durationSeconds) || result.durationSeconds < 0
                    || !BUILD_DEFINITIONS[result.build]
                    || !DIFFICULTY_MODES[result.difficulty]) return false;
            }
        }
        if (save.bossRushState !== undefined && save.bossRushState !== null) {
            const rush = save.bossRushState;
            if (typeof rush !== 'object' || Array.isArray(rush)
                || !optionalInRange(rush, 'bonusGold', 0, 3000)
                || (rush.bonusGold !== undefined && rush.bonusGold !== 3000)) return false;
            if (rush.bossesDefeated !== undefined
                && (!Array.isArray(rush.bossesDefeated)
                    || rush.bossesDefeated.some(index =>
                        !Number.isInteger(index) || index < 0 || index >= worldsData.length
                    ))) return false;
            if (rush.bossOrder !== undefined
                && (!Array.isArray(rush.bossOrder)
                    || rush.bossOrder.some(boss =>
                        !boss || typeof boss !== 'object' || Array.isArray(boss)
                        || !Number.isInteger(boss.worldIndex) || boss.worldIndex < 0
                        || boss.worldIndex >= worldsData.length
                        || !Number.isInteger(boss.levelIndex) || boss.levelIndex < 0
                        || !worldsData[boss.worldIndex].levels[boss.levelIndex]?.isBoss
                    ))) return false;
        }
        if (save.activeChallenge !== undefined
            && save.activeChallenge !== null
            && !['daily', 'boss-rush', 'endless'].includes(save.activeChallenge)) return false;
        if (save.endlessModeState !== undefined) {
            const endless = save.endlessModeState;
            const goalWaves = new Set(ENDLESS_MASTERY_GOALS.map(goal => goal.wave));
            if (!endless || typeof endless !== 'object' || Array.isArray(endless)
                || typeof endless.active !== 'boolean'
                || !Number.isSafeInteger(endless.currentWave) || endless.currentWave < 0
                || !Number.isSafeInteger(endless.bestWave) || endless.bestWave < 0
                || !Number.isSafeInteger(endless.bestClearedWave) || endless.bestClearedWave < 0
                || !Number.isSafeInteger(endless.lastRunWave) || endless.lastRunWave < 0
                || !Number.isSafeInteger(endless.bestScore) || endless.bestScore < 0
                || !Array.isArray(endless.claimedMilestones)
                || endless.claimedMilestones.some(wave => !goalWaves.has(wave))
                || new Set(endless.claimedMilestones).size !== endless.claimedMilestones.length
                || endless.bestClearedWave > endless.bestWave
                || (endless.active && endless.currentWave < 1)
                || (!endless.active && endless.currentWave !== 0)) return false;
            if (endless.active && save.activeChallenge !== 'endless') return false;
        } else if (save.activeChallenge === 'endless') {
            return false;
        }
        return true;
    }

    function importSaveJson() {
        const input = document.getElementById('save-import-input');
        if (!input) return;
        input.onchange = () => {
            const file = input.files && input.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = async () => {
                let saveWritten = false;
                const previousSave = await readSaveRecordWithFallback('dungeonsSave');
                try {
                    const parsed = JSON.parse(reader.result);
                    console.log('[Import] JSON parsé, validation en cours...');
                    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Fichier non reconnaissable comme sauvegarde.');
                    if (!validateImportedSave(parsed)) {
                        console.error('[Import] Échec de validateImportedSave. Détails du fichier :', JSON.stringify(parsed).slice(0, 500));
                        throw new Error('Format ou version de sauvegarde non pris en charge. Vérifiez la console (F12) pour plus de détails.');
                    }
                    console.log('[Import] Validation réussie, écriture dans le stockage...');
                    parsed.hasSavedProgress = true;
                    const serialized = JSON.stringify(parsed);
                    if (!await persistSaveRecord('dungeonsSave', serialized, { force: true })) {
                        throw new Error('Impossible d’écrire dans le stockage local ou IndexedDB.');
                    }
                    saveWritten = true;
                    console.log('[Import] Écriture réussie, chargement de la sauvegarde...');
                    const loaded = loadGameSave(serialized, { skipFallbackSaveSync: true });
                    console.log('[Import] Résultat de loadGameSave :', loaded);
                    if (!loaded) throw new Error('La sauvegarde n’a pas pu être restaurée.');
                    if (!await saveGameAndWait(true)) throw new Error('Impossible de confirmer la sauvegarde.');
                    renderOwnedSkins();
                    renderPhase3();
                    updateShopCards();
                    updateMenuStats();
                    updateGameCompletionDisplay();
                    showNotification(window.t('Sauvegarde importée avec succès.'));
                } catch (error) {
                    if (saveWritten) {
                        try {
                            if (previousSave === null) {
                                localStorage.removeItem('dungeonsSave');
                                await deleteFallbackSaveRecord('dungeonsSave');
                            } else {
                                await persistSaveRecord('dungeonsSave', previousSave, { force: true });
                                loadGameSave(previousSave, { skipFallbackSaveSync: true });
                            }
                            renderOwnedSkins();
                            renderPhase3();
                        } catch (restoreError) {
                            console.error('Impossible de restaurer la sauvegarde précédente après échec d’import :', restoreError);
                        }
                    }
                    showNotification(window.t('Échec de l’import : ') + error.message);
                } finally {
                    input.value = '';
                }
            };
            reader.onerror = () => {
                input.value = '';
                showNotification(window.t('Impossible de lire le fichier de sauvegarde.'));
            };
            reader.readAsText(file);
        };
        input.click();
    }

function saveSettings() {
    settings = normalizeSettings(settings);
    return writeSaveData(settings, "dungeonsSettings");
}

function loadSettings() {
    const data = readSaveData("dungeonsSettings");
    if (!data) return false;
    try {
        settings = normalizeSettings(JSON.parse(data));
        return true;
    } catch (error) {
        console.warn("Réglages invalides, restauration des valeurs par défaut.", error);
        settings = createDefaultSettings();
        try { localStorage.removeItem("dungeonsSettings"); } catch (removeError) {
            console.warn("Impossible de supprimer les réglages invalides :", removeError);
        }
        return false;
    }
}

let saveTimer = null;
let savePending = false;

function cancelPendingGameSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    savePending = false;
}

function buildSaveData() {
    const saveData = {
        saveVersion: SAVE_VERSION,
        savedAt: new Date().toISOString(),
        saveSequence: getNextSaveSequence(),
        gold: player.gold,

        skin: player.skin,
        ownedSkins: player.ownedSkins,

        defense: player.defense,

        attackDamage: player.attackDamage,

        maxHp: player.maxHp,
        hp: player.hp,

        speed: player.speed,
        buildModifiers: {
            hp: player._buildHpMultiplier || 1,
            defense: player._buildDefenseBonus || 0,
            damage: player._buildDamageMultiplier || 1,
            speed: player._buildSpeedMultiplier || 1,
            dashSpeed: player._buildDashSpeedMultiplier || 1
        },
        shopUpgrades: {
            health: player._shopHealthBonus || 0,
            defense: player._shopDefenseBonus || 0,
            damage: player._shopDamageBonus || 0,
            speed: player._shopSpeedBonus || 0
        },
        abilities: player.abilities,
        relics: player.relics,
        newGamePlusLevel,
        newGamePlusUnlocked,
        newGamePlusRunActive,
        completedBuilds,
        completedDifficulties,
        buildMaxedStats,
        leversActivated: getUniqueLeversActivated(),
        activatedLeverKeys: [...activatedLeverKeys],

        maxUnlockedWorld,
        maxUnlockedLevel,
        hasSavedProgress,
        currentWorldIndex,
        currentLevelIndex,
        settings: normalizeSettings(settings),
        secondaryMissionProgress: normalizeMissionProgress(secondaryMissionProgress),
        missionTracking: {
            consecutiveMonsterKills,
            killSkinsUsed,
            purchasedProducts,
            worldCompletionSkins,
            rareSkinsUnlocked,
            discoveredSecretRooms,
            secretRewardsClaimed,
            completedLevels,
            completedLevelIds,
            optionalChallengeLevelProgress,
            defeatedBosses,
            defeatedBossIds,
            claimedBossRewards,
                claimedBossRewardIds,
                claimedMissionRewards
        },
        score,
        difficultyMode,
        selectedBuild,
        challengeState,
        phase3Stats,
        completion100Notified,
        bestiary,
        activeChallenge,
        dailyChallenge,
        bossRushState,
        endlessModeState
    };
    return saveData;
}

function saveGameNow() {
    if (!saveWritesAuthorized) return false;
    const saveData = buildSaveData();
    const serialized = JSON.stringify(saveData);
    const previousCompletion = latestSaveCompletion;
    latestSaveCompletion = previousCompletion.then(() => persistSaveRecord('dungeonsSave', serialized)).then(saved => {
        if (saved) {
            savePending = false;
            lastAutoSave = performance.now();
            saveFailureNotified = false;
            window.CloudSync?.scheduleSync?.();
            return true;
        }
        savePending = true;
        if (!saveFailureNotified) {
            saveStorageFailureMessage();
            saveFailureNotified = true;
        }
        return false;
    }).catch(error => {
        console.error('Échec de la sauvegarde persistante :', error);
        savePending = true;
        if (!saveFailureNotified) {
            saveStorageFailureMessage();
            saveFailureNotified = true;
        }
        return false;
    });
    return true;
}

function saveGame(force = false) {
    if (!saveWritesAuthorized) return false;
    if (force) {
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
        return saveGameNow();
    }
    savePending = true;
    if (!saveTimer) {
        saveTimer = setTimeout(() => {
            saveTimer = null;
            if (savePending) saveGameNow();
        }, SAVE_DEBOUNCE_MS);
    }
    return true;
}

async function saveGameAndWait(force = true) {
    if (!saveGame(force)) {
        if (!saveFailureNotified) {
            saveStorageFailureMessage();
            saveFailureNotified = true;
        }
        return false;
    }
    const saved = await latestSaveCompletion;
    if (saved) saveFailureNotified = false;
    return saved;
}

function authorizeFreshRunSave() {
    if (saveWritesAuthorized) return true;
    try {
        const testKey = 'dungeonsStorageTest';
        localStorage.setItem(testKey, '1');
        localStorage.removeItem(testKey);
        saveWritesAuthorized = true;
        return true;
    } catch (error) {
        console.warn('Impossible de vérifier le stockage avant le démarrage de la partie :', error);
        if (window.indexedDB) {
            saveWritesAuthorized = true;
            return true;
        }
    }
    return false;
}

function migrateSaveData(save) {
    const version = Number.isInteger(save.saveVersion) ? save.saveVersion : 1;
    if (version > SAVE_VERSION) {
        console.warn(`Sauvegarde plus récente détectée (v${version}), chargement prudent.`);
        return false;
    }
    return version < SAVE_VERSION;
}

function migrateV116ToV120(save) {
    const version = Number.isInteger(save.saveVersion) ? save.saveVersion : 1;
    const targetVersion = typeof SAVE_VERSION === 'number' ? SAVE_VERSION : 13;
    if (version >= targetVersion) {
        return save;
    }
    if (version < 1) {
        return save;
    }
    
    console.log('Migration de la sauvegarde v' + version + ' vers V1.2.0 (v' + targetVersion + ') détectée...');
    
    const migratedSave = { ...save };
    migratedSave.saveVersion = targetVersion;
    migratedSave.migratedFromV116 = version === 12;
    migratedSave.migrationDate = new Date().toISOString();
    
    if (!migratedSave.cloudSyncMetadata) {
        migratedSave.cloudSyncMetadata = {
            lastSyncedAt: null,
            lastSyncDeviceId: null,
            pendingUpload: false,
            conflictResolution: 'manual',
            syncEnabled: false
        };
    }
    
    if (!migratedSave.deviceId) {
        migratedSave.deviceId = window.getDeviceId ? window.getDeviceId() : null;
    }
    
    if (!migratedSave.lastSyncedAt) {
        migratedSave.lastSyncedAt = null;
    }
    
    if (migratedSave.syncEnabled === undefined) {
        migratedSave.syncEnabled = false;
    }
    
    showNotification(window.t('Sauvegarde migrée vers V1.2.0 (synchronisation cloud activée).'));
    
    return migratedSave;
}

function loadGameSave(dataOverride = undefined, options = {}) {
    saveWritesAuthorized = false;
    loadSettings();
    // Autoriser l'écriture si le stockage fonctionne, même si le chargement échoue
    authorizeFreshRunSave();
    const data = dataOverride === undefined ? readSaveData() : dataOverride;
    if (data === null) {
        applyBuildStats();
        return false;
    }

    let save;
    try {
        save = JSON.parse(data);
    } catch (error) {
        saveWritesAuthorized = false;
        const recoveryKey = preserveSaveRecoveryCopy(data, 'JSON invalide');
        showNotification(recoveryKey
            ? window.t('Sauvegarde illisible. Copie conservée sous ') + recoveryKey + window.t(' ; aucun écrasement effectué.')
            : window.t('Sauvegarde illisible. Écriture bloquée, mais la copie locale de récupération a échoué.'));
        console.error("Sauvegarde invalide, conservation de la sauvegarde d'origine.", error);
        return false;
    }
    if (!save || typeof save !== 'object' || Array.isArray(save)) {
        saveWritesAuthorized = false;
        const recoveryKey = preserveSaveRecoveryCopy(data, 'format de sauvegarde inattendu');
        showNotification(recoveryKey
            ? window.t('Sauvegarde invalide. Copie conservée sous ') + recoveryKey + window.t(' ; aucun écrasement effectué.')
            : window.t('Sauvegarde invalide. Écriture bloquée, mais la copie locale de récupération a échoué.'));
        console.error("Sauvegarde invalide : format JSON inattendu. Sauvegarde d'origine conservée.");
        return false;
    }
    if (Number.isInteger(save.saveVersion) && save.saveVersion > SAVE_VERSION) {
        saveWritesAuthorized = false;
        const recoveryKey = preserveSaveRecoveryCopy(data, `version ${save.saveVersion} plus récente que ${SAVE_VERSION}`);
        showNotification(recoveryKey
            ? window.t('Sauvegarde v') + save.saveVersion + window.t(' non prise en charge. Copie conservée sous ') + recoveryKey + window.t(' ; mise à jour requise.')
            : window.t('Sauvegarde v') + save.saveVersion + window.t(' non prise en charge. Écriture bloquée ; copie de récupération impossible.'));
        console.warn(`Sauvegarde plus récente détectée (v${save.saveVersion}) : chargement et écriture bloqués.`);
        return false;
    }
if (!validateImportedSave(save)) {
        saveWritesAuthorized = false;
        const recoveryKey = preserveSaveRecoveryCopy(data, 'validation de sauvegarde échouée');
        showNotification(recoveryKey
            ? window.t('Sauvegarde invalide. Copie conservée sous ') + recoveryKey + window.t(' ; aucun écrasement effectué.')
            : window.t('Sauvegarde invalide. Écriture bloquée, mais la copie locale de récupération a échoué.'));
        console.error('Sauvegarde invalide : validation échouée. Sauvegarde d\'origine conservée.');
        return false;
    }
    save = migrateV116ToV120(save);
    if (!options.skipFallbackSaveSync) {
        enqueueFallbackSaveWrite('dungeonsSave', data).catch(error => {
            console.warn('La copie de secours IndexedDB n’a pas pu être actualisée :', error);
        });
    }
    normalizePhase3Data(save);
    newGamePlusLevel = Number.isSafeInteger(save.newGamePlusLevel) ? Math.max(0, save.newGamePlusLevel) : 0;
    newGamePlusRunActive = save.newGamePlusRunActive === true && newGamePlusLevel > 0;
    const savedCompletedLevels = save.missionTracking && save.missionTracking.completedLevelIds;
    const savedDefeatedBosses = save.missionTracking && save.missionTracking.defeatedBossIds;
    const hasCompletedCampaign = Array.isArray(savedCompletedLevels)
        && worldsData.every(world => world.levels.every(level => savedCompletedLevels.includes(level.id)))
        && Array.isArray(savedDefeatedBosses)
        && worldsData.every((world, index) => savedDefeatedBosses.includes(`world-${index + 1}-boss`));
    newGamePlusUnlocked = save.newGamePlusUnlocked === true || newGamePlusLevel > 0 || hasCompletedCampaign;
    activeChallenge = typeof save.activeChallenge === 'string' ? save.activeChallenge : null;
    dailyChallenge = save.dailyChallenge && typeof save.dailyChallenge === 'object' ? save.dailyChallenge : null;
    bossRushState = save.bossRushState && typeof save.bossRushState === 'object' ? save.bossRushState : null;
    const savedEndlessState = save.endlessModeState;
    endlessModeState = savedEndlessState && typeof savedEndlessState === 'object' && !Array.isArray(savedEndlessState)
        ? {
            active: savedEndlessState.active === true,
            currentWave: Number.isSafeInteger(savedEndlessState.currentWave) ? Math.max(0, savedEndlessState.currentWave) : 0,
            bestWave: Number.isSafeInteger(savedEndlessState.bestWave) ? Math.max(0, savedEndlessState.bestWave) : 0,
            bestClearedWave: Number.isSafeInteger(savedEndlessState.bestClearedWave) ? Math.max(0, savedEndlessState.bestClearedWave) : 0,
            lastRunWave: Number.isSafeInteger(savedEndlessState.lastRunWave) ? Math.max(0, savedEndlessState.lastRunWave) : 0,
            bestScore: Number.isSafeInteger(savedEndlessState.bestScore) ? Math.max(0, savedEndlessState.bestScore) : 0,
            claimedMilestones: Array.isArray(savedEndlessState.claimedMilestones)
                ? [...new Set(savedEndlessState.claimedMilestones.filter(wave =>
                    ENDLESS_MASTERY_GOALS.some(goal => goal.wave === wave)
                ))]
                : []
        }
        : {
            active: false,
            currentWave: 0,
            bestWave: 0,
            bestClearedWave: 0,
            lastRunWave: 0,
            bestScore: 0,
            claimedMilestones: []
        };
    endlessRunEnded = false;
    if (activeChallenge === 'daily' && (!dailyChallenge || dailyChallenge.started !== true)) {
        activeChallenge = null;
        dailyChallenge = null;
    }
    if (activeChallenge === 'boss-rush' && (
        !bossRushState ||
        !Array.isArray(bossRushState.bossOrder) ||
        !Array.isArray(bossRushState.bossesDefeated)
    )) {
        activeChallenge = null;
        bossRushState = null;
    }
    if (activeChallenge === 'endless' && (!endlessModeState.active || endlessModeState.currentWave < 1)) {
        activeChallenge = null;
        endlessModeState.active = false;
        endlessModeState.currentWave = 0;
    }
    if (activeChallenge !== 'endless' && endlessModeState.active) {
        endlessModeState.active = false;
        endlessModeState.currentWave = 0;
    }

    const saveNeedsMigration = migrateSaveData(save);
    hasSavedProgress = save.hasSavedProgress === true;
    secondaryMissionProgress = normalizeMissionProgress(save.secondaryMissionProgress);
    const missionTracking = normalizeMissionTracking(save.missionTracking);
    consecutiveMonsterKills = missionTracking.consecutiveMonsterKills;
    killSkinsUsed = missionTracking.killSkinsUsed;
    purchasedProducts = missionTracking.purchasedProducts;
    worldCompletionSkins = missionTracking.worldCompletionSkins;
    rareSkinsUnlocked = missionTracking.rareSkinsUnlocked;
    discoveredSecretRooms = missionTracking.discoveredSecretRooms;
    secretRewardsClaimed = missionTracking.secretRewardsClaimed;
    if (!Array.isArray(save.missionTracking && save.missionTracking.secretRewardsClaimed)) {
        // Avant v4, la découverte accordait immédiatement la récompense.
        secretRewardsClaimed = [...discoveredSecretRooms];
    }
    completedLevels = missionTracking.completedLevels;
    completedLevelIds = missionTracking.completedLevelIds;
    optionalChallengeLevelProgress = missionTracking.optionalChallengeLevelProgress;
    defeatedBosses = missionTracking.defeatedBosses;
    defeatedBossIds = missionTracking.defeatedBossIds;
    claimedBossRewards = missionTracking.claimedBossRewards;
    claimedBossRewardIds = missionTracking.claimedBossRewardIds;
    claimedMissionRewards = missionTracking.claimedMissionRewards;
    // Revalider les missions conditionnelles maintenant que le suivi (skins
    // utilisés, skins de fin de monde) est restauré : normalizeMissionProgress
    // ne connaît que le compteur, falsifiable par la garde refusée en session.
    reconcileConditionalMissionCompletion(missionTracking);
    const secretMission = secondaryMissionProgress['world-secrets'];
    if (secretMission) {
        secretMission.current = Math.min(secretRoomDefinitions.length, discoveredSecretRooms.length);
        secretMission.completed = secretMission.current >= secretMission.target;
    }
    const levelMission = secondaryMissionProgress['dungeon-master'];
    if (levelMission) {
        levelMission.current = Math.min(levelMission.target, completedLevels.length);
        levelMission.completed = levelMission.current >= levelMission.target;
    }
    const bossMission = secondaryMissionProgress['finished'];
    if (bossMission) {
        bossMission.current = Math.min(bossMission.target, defeatedBosses.length);
        bossMission.completed = bossMission.current >= bossMission.target;
    }
    if (Array.isArray(save.ownedSkins) && save.ownedSkins.includes('secret')) {
        const playerSecretMission = secondaryMissionProgress['player-secrets'];
        if (playerSecretMission) {
            playerSecretMission.current = playerSecretMission.target;
            playerSecretMission.completed = true;
        }
    }
    player.gold = Number.isFinite(save.gold) ? Math.max(0, save.gold) : 0;
    let migratedMissionRewards = false;
    player.skin = typeof save.skin === 'string' ? save.skin : "default";
    player.ownedSkins = Array.isArray(save.ownedSkins)
        ? [...new Set(save.ownedSkins.filter(skin => typeof skin === 'string' && VALID_SKIN_IDS.has(skin)))]
        : [];
    if (!player.ownedSkins.length) player.ownedSkins = ["default"];
    if (!player.ownedSkins.includes('default')) player.ownedSkins.unshift('default');
    if (!player.ownedSkins.includes(player.skin)) player.skin = 'default';
    secondaryMissionDefinitions.forEach(mission => {
        const state = secondaryMissionProgress[mission.id];
        if (state && state.completed && grantMissionReward(mission.id)) migratedMissionRewards = true;
    });
    saveWasMigrated = saveNeedsMigration || migrateLegacyMissionTracking(save);
    if (!completedLevelIds.length) {
        completedLevelIds = completedLevels.map(key => {
            const [worldIndex, levelIndex] = key.split('-').map(Number);
            return worldsData[worldIndex] && worldsData[worldIndex].levels[levelIndex]
                ? worldsData[worldIndex].levels[levelIndex].id
                : null;
        }).filter(Boolean);
    }
    if (!defeatedBossIds.length) defeatedBossIds = defeatedBosses.map(index => `world-${index + 1}-boss`);
    if (!claimedBossRewardIds.length) claimedBossRewardIds = claimedBossRewards.map(index => `world-${index + 1}-boss`);
    const migratedLevelMission = secondaryMissionProgress['dungeon-master'];
    if (migratedLevelMission) {
        migratedLevelMission.current = Math.min(migratedLevelMission.target, completedLevels.length);
        migratedLevelMission.completed = migratedLevelMission.current >= migratedLevelMission.target;
    }
    const migratedBossMission = secondaryMissionProgress['finished'];
    if (migratedBossMission) {
        migratedBossMission.current = Math.min(migratedBossMission.target, defeatedBosses.length);
        migratedBossMission.completed = migratedBossMission.current >= migratedBossMission.target;
    }
    player.defense = Number.isFinite(save.defense) ? Math.max(0.1, Math.min(MAX_PLAYER_DEFENSE, save.defense)) : 0.1;
    player.attackDamage = Number.isFinite(save.attackDamage)
        ? Math.max(1, Math.min(MAX_PLAYER_ATTACK_DAMAGE, save.attackDamage)) : 22;
    player.maxHp = Number.isFinite(save.maxHp)
        ? Math.min(MAX_PLAYER_HP, Math.max(BASE_PLAYER_HP, save.maxHp)) : BASE_PLAYER_HP;
    player.hp = Number.isFinite(save.hp) ? Math.max(0, Math.min(player.maxHp, save.hp)) : player.maxHp;
    player.speed = Number.isFinite(save.speed) ? Math.max(0.1, save.speed) : 3.8;
    const shopUpgrades = save.shopUpgrades && typeof save.shopUpgrades === 'object' ? save.shopUpgrades : {};
    player._shopHealthBonus = Number.isFinite(shopUpgrades.health)
        ? Math.min(MAX_PLAYER_HP, Math.max(0, shopUpgrades.health)) : 0;
    player._shopDefenseBonus = Number.isFinite(shopUpgrades.defense)
        ? Math.max(0, Math.min(MAX_PLAYER_DEFENSE, shopUpgrades.defense)) : 0;
    player._shopDamageBonus = Number.isFinite(shopUpgrades.damage)
        ? Math.max(0, Math.min(MAX_PLAYER_ATTACK_DAMAGE, shopUpgrades.damage)) : 0;
    player._shopSpeedBonus = Number.isFinite(shopUpgrades.speed) ? Math.max(0, shopUpgrades.speed) : 0;
    const hasBuildModifiers = save.buildModifiers && typeof save.buildModifiers === 'object';
    const buildModifiers = hasBuildModifiers ? save.buildModifiers : BUILD_DEFINITIONS[selectedBuild];
    player._buildHpMultiplier = Number.isFinite(buildModifiers.hp) && buildModifiers.hp > 0 ? buildModifiers.hp : BUILD_DEFINITIONS[selectedBuild].hp;
    player._buildDefenseBonus = Number.isFinite(buildModifiers.defense) ? buildModifiers.defense : BUILD_DEFINITIONS[selectedBuild].defense;
    player._buildDamageMultiplier = Number.isFinite(buildModifiers.damage) && buildModifiers.damage > 0 ? buildModifiers.damage : BUILD_DEFINITIONS[selectedBuild].damage;
    player._buildSpeedMultiplier = Number.isFinite(buildModifiers.speed) && buildModifiers.speed > 0 ? buildModifiers.speed : BUILD_DEFINITIONS[selectedBuild].speed;
    player._buildDashSpeedMultiplier = Number.isFinite(buildModifiers.dashSpeed) && buildModifiers.dashSpeed > 0 ? buildModifiers.dashSpeed : BUILD_DEFINITIONS[selectedBuild].dashSpeed;
    // Jusqu'en V1.2.3, les choix de progression leech/fortune/shell étaient poussés
    // dans abilities alors que leurs effets consultent relics : les récupérer ici,
    // d'autant que le filtre ci-dessous les retirait d'abilities au chargement.
    const salvagedRelics = Array.isArray(save.abilities)
        ? save.abilities.filter(value => ['leech', 'fortune', 'shell'].includes(value))
        : [];
    player.abilities = Array.isArray(save.abilities) ? [...new Set(save.abilities.filter(value => ['precision', 'ember', 'vampirism'].includes(value)))] : [];
    player.relics = [...new Set([
        ...(Array.isArray(save.relics) ? save.relics.filter(value => VALID_RELIC_IDS.has(value)) : []),
        ...salvagedRelics
    ])];
    completedBuilds = Array.isArray(save.completedBuilds)
        ? [...new Set(save.completedBuilds.filter(value => typeof value === 'string' && Object.keys(BUILD_DEFINITIONS).includes(value)))]
        : [];
    completedDifficulties = Array.isArray(save.completedDifficulties)
        ? [...new Set(save.completedDifficulties.filter(value => typeof value === 'string' && Object.keys(DIFFICULTY_MODES).includes(value)))]
        : [];
    const hasBuildMaxedStats = save.buildMaxedStats
        && typeof save.buildMaxedStats === 'object'
        && !Array.isArray(save.buildMaxedStats);
    buildMaxedStats = hasBuildMaxedStats
        ? save.buildMaxedStats
        : {};
    activatedLeverKeys = Array.isArray(save.activatedLeverKeys)
        ? save.activatedLeverKeys.filter(key => typeof key === 'string' && key.length <= 16)
        : [];
    leversActivated = Math.max(
        Number.isInteger(save.leversActivated) && save.leversActivated >= 0 ? save.leversActivated : 0,
        activatedLeverKeys.length
    );
    if (hasBuildModifiers) {
        applyBuildStats();
    } else {
        player.attackRange = 60 * (selectedBuild === 'ranger' ? 1.25 : 1);
    }
    maxUnlockedWorld = Number.isInteger(save.maxUnlockedWorld) ? Math.max(0, Math.min(worldsData.length - 1, save.maxUnlockedWorld)) : 0;
    const unlockedWorldLevels = worldsData[maxUnlockedWorld].levels.length;
    maxUnlockedLevel = Number.isInteger(save.maxUnlockedLevel)
        ? Math.max(0, Math.min(unlockedWorldLevels - 1, save.maxUnlockedLevel))
        : 0;
    currentWorldIndex = Number.isInteger(save.currentWorldIndex)
        ? Math.max(0, Math.min(worldsData.length - 1, save.currentWorldIndex))
        : 0;
    currentLevelIndex = Number.isInteger(save.currentLevelIndex)
        ? Math.max(0, Math.min(worldsData[currentWorldIndex].levels.length - 1, save.currentLevelIndex))
        : 0;
    score = Number.isFinite(save.score) ? Math.max(0, save.score) : 0;
    if (save.settings && typeof save.settings === 'object'
        && !readSaveData("dungeonsSettings")) {
        settings = normalizeSettings(save.settings);
        saveSettings();
    }
    const playButton = document.getElementById('btn-continue');
    if (playButton) playButton.disabled = false;
    saveWritesAuthorized = true;
    const maxedStatsReconciled = reconcileBuildMaxedStatsFromUpgrades();
    const currentBuildMaxedStatsReconciled = recordCurrentBuildMaxedStats();
    if (saveWasMigrated || migratedMissionRewards || maxedStatsReconciled || currentBuildMaxedStatsReconciled) {
        saveGame(true);
    }
    // Réconciliation : marquer comme acheté tout produit déjà possédé mais
    // absent de purchasedProducts (ex. sauvegardes V1.0.0, artefacts obtenus
    // par choix de niveau, upgrades de caractéristiques).
    for (const id of COLLECTIBLE_PRODUCT_IDS) {
        if (purchasedProducts[id]) continue;
        let owned = false;
        if (id.startsWith('ability-')) owned = Array.isArray(player.abilities) && player.abilities.includes(id.slice(8));
        else if (id.startsWith('relic-')) owned = Array.isArray(player.relics) && player.relics.includes(id.slice(6));
        else if (id.startsWith('skin-')) owned = Array.isArray(player.ownedSkins) && player.ownedSkins.includes(id.slice(5));
        else if (id === 'health-upgrade') owned = Number.isFinite(player._shopHealthBonus) && player._shopHealthBonus > 0;
        else if (id === 'speed-upgrade') owned = Number.isFinite(player._shopSpeedBonus) && player._shopSpeedBonus > 0;
        else if (id === 'attack-upgrade') owned = Number.isFinite(player._shopDamageBonus) && player._shopDamageBonus > 0;
        else if (id === 'defense-upgrade') owned = Number.isFinite(player._shopDefenseBonus) && player._shopDefenseBonus > 0;
        if (owned) purchasedProducts[id] = true;
    }
    updateCollectionMissions();
    // Recalcule le compteur "Fini les missions secondaires !" quand une
    // mission vient de se terminer lors du chargement (ex. Le collectionneur).
    if (typeof updateSecondaryMissionMilestones === 'function') {
        updateSecondaryMissionMilestones();
    }
    // Restaurer le drapeau de notification « 100 % » : sans persistance, un
    // joueur à 100 % revoyait la notification (et un saveGame forcé) à chaque
    // session, dès le premier événement de complétion.
    completion100Notified = save.completion100Notified === true
        || (typeof getGameCompletionPercent === 'function' && getGameCompletionPercent() >= 100);
    return hasSavedProgress;
}

function recordBuildMaxedStat(statName) {
    if (!selectedBuild) return;
    if (!buildMaxedStats[selectedBuild]) buildMaxedStats[selectedBuild] = {};
    buildMaxedStats[selectedBuild][statName] = true;
    updateGameCompletionDisplay();
}

function recordCurrentBuildMaxedStats() {
    if (!BUILD_DEFINITIONS[selectedBuild]) return false;
    const existingStats = buildMaxedStats[selectedBuild];
    const stats = existingStats && typeof existingStats === 'object' && !Array.isArray(existingStats)
        ? existingStats
        : {};
    let changed = false;
    const currentStats = {
        hp: player.maxHp >= MAX_PLAYER_HP,
        speed: player.speed >= MAX_PLAYER_SPEED,
        defense: player.defense >= MAX_PLAYER_DEFENSE - 1e-9,
        damage: player.attackDamage >= MAX_PLAYER_ATTACK_DAMAGE
    };

    for (const [statName, isMaxed] of Object.entries(currentStats)) {
        if (isMaxed && stats[statName] !== true) {
            stats[statName] = true;
            changed = true;
        }
    }

    if (changed) {
        buildMaxedStats[selectedBuild] = stats;
        updateGameCompletionDisplay();
    }
    return changed;
}

function reconcileBuildMaxedStatsFromUpgrades() {
    const healthBonus = player._shopHealthBonus || 0;
    const defenseBonus = player._shopDefenseBonus || 0;
    const damageBonus = player._shopDamageBonus || 0;
    const speedBonus = player._shopSpeedBonus || 0;
    let changed = false;

    for (const [buildId, build] of Object.entries(BUILD_DEFINITIONS)) {
        const projectedStats = {
            hp: Math.min(MAX_PLAYER_HP, Math.max(BASE_PLAYER_HP, Math.round(BASE_PLAYER_HP * build.hp + healthBonus))),
            speed: Math.min(MAX_PLAYER_SPEED, Math.max(0.1, BASE_PLAYER_SPEED * build.speed + speedBonus)),
            defense: Math.max(0.1, Math.min(MAX_PLAYER_DEFENSE, BASE_PLAYER_DEFENSE + build.defense + defenseBonus)),
            damage: Math.max(1, Math.min(MAX_PLAYER_ATTACK_DAMAGE, BASE_PLAYER_ATTACK_DAMAGE * build.damage + damageBonus))
        };
        const existingStats = buildMaxedStats[buildId];
        const maxedStats = existingStats && typeof existingStats === 'object' && !Array.isArray(existingStats)
            ? { ...existingStats }
            : {};
        const maxedStatKeys = {
            hp: projectedStats.hp >= MAX_PLAYER_HP,
            speed: projectedStats.speed >= MAX_PLAYER_SPEED,
            defense: projectedStats.defense >= MAX_PLAYER_DEFENSE - 1e-9,
            damage: projectedStats.damage >= MAX_PLAYER_ATTACK_DAMAGE
        };
        let buildChanged = false;
        for (const [statName, isMaxed] of Object.entries(maxedStatKeys)) {
            if (isMaxed && maxedStats[statName] !== true) {
                maxedStats[statName] = true;
                buildChanged = true;
            }
        }
        if (buildChanged) {
            buildMaxedStats[buildId] = maxedStats;
            changed = true;
        }
    }

    if (changed) updateGameCompletionDisplay();
    return changed;
}

function buyHealthUpgrade() {
    const healthGain = Math.min(20, MAX_PLAYER_HP - player.maxHp);
    if (healthGain <= 0) {
        showNotification(window.t('Vos PV sont déjà au maximum (300 PV).'));
        return;
    }
    if (player.gold < 50) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }

    player.gold -= 50;
    player._shopHealthBonus = Math.min(MAX_PLAYER_HP,
        (player._shopHealthBonus || 0) + healthGain);
    player.maxHp = Math.min(MAX_PLAYER_HP, player.maxHp + healthGain);
    player.hp = player.maxHp;
    applyBuildStats();

    if (player.maxHp >= MAX_PLAYER_HP) recordBuildMaxedStat('hp');

    updateShopGold();
    updateMenuStats();

    markPurchasedProduct('health-upgrade');
    updateMissionByEvent('purchase');
    updateMissionByEvent('upgrade');
    updateShopCards();
    saveGame(true);

    showNotification(window.t("PV augmentés !"));
}

function buySpeedUpgrade() {
    if (player.speed >= MAX_PLAYER_SPEED) {
        showNotification(window.t("Vitesse maximale atteinte."));
        return;
    }
    if (player.gold < 60) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }

    player.gold -= 60;
    player._shopSpeedBonus = (player._shopSpeedBonus || 0) + 0.3;
    player.speed += 0.3;
    applyBuildStats();

    if (player.speed >= MAX_PLAYER_SPEED) recordBuildMaxedStat('speed');

    updateShopGold();
    updateMenuStats();

    markPurchasedProduct('speed-upgrade');
    updateMissionByEvent('purchase');
    updateMissionByEvent('upgrade');
    updateShopCards();
    saveGame(true);

    if (player.speed >= MAX_PLAYER_SPEED) {
        showNotification(window.t("Vitesse maximale atteinte !"));
    } else {
        showNotification(window.t("Vitesse augmentée !"));
    }
}

function buyAttackUpgrade() {
    const damageGain = Math.min(5, MAX_PLAYER_ATTACK_DAMAGE - player.attackDamage);
    if (damageGain <= 0) {
        showNotification(window.t('Attaque maximale atteinte (100 dégâts).'));
        return;
    }

    if (player.gold < 100) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }

    player.gold -= 100;
    player._shopDamageBonus = Math.min(MAX_PLAYER_ATTACK_DAMAGE,
        (player._shopDamageBonus || 0) + damageGain);
    player.attackDamage = Math.min(MAX_PLAYER_ATTACK_DAMAGE, player.attackDamage + damageGain);
    applyBuildStats();

    if (player.attackDamage >= MAX_PLAYER_ATTACK_DAMAGE) recordBuildMaxedStat('damage');

    updateShopGold();
    updateMenuStats();

    markPurchasedProduct('attack-upgrade');
    updateMissionByEvent('purchase');
    updateMissionByEvent('upgrade');
    updateShopCards();
    saveGame(true);
    
    showNotification(window.t("Attaque augmentée !"));
}

function buyDefenseUpgrade() {
    const defenseGain = Math.min(0.05, Math.max(0, MAX_PLAYER_DEFENSE - player.defense));
    if (defenseGain <= 1e-9) {
        showNotification(window.t("Défense maximale atteinte."));
        return;
    }

    if (player.gold < 150) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }

    player.gold -= 150;
    player._shopDefenseBonus = (player._shopDefenseBonus || 0) + defenseGain;
    player.defense += defenseGain;
    applyBuildStats();

    if (player.defense >= MAX_PLAYER_DEFENSE - 1e-9) recordBuildMaxedStat('defense');

    updateShopGold();
    updateMenuStats();

    markPurchasedProduct('defense-upgrade');
    updateMissionByEvent('purchase');
    updateMissionByEvent('upgrade');
    updateShopCards();
    saveGame(true);
    
    showNotification(window.t("Défense augmentée !"));
}

function buySkin(name, price) {

    if (player.ownedSkins.includes(name)) {
        if (player.skin === name) {
            showNotification(window.t("Ce skin est déjà équipé."));
            return;
        }
        player.skin = name;
        saveGame(true);
        updateMenuStats();
        updateShopCards();
        showNotification(window.t("Skin équipé !"));
        return;
    }

    if (player.gold < price) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }

    player.gold -= price;

    player.ownedSkins.push(name);
    player.skin = name;

    updateShopGold();

    markPurchasedProduct(`skin-${name}`);
    updateMissionByEvent('purchase');
    updateCollectionMissions();
    updateShopCards();
    saveGame(true);

    showNotification(window.t('ACHETÉ'));
}

function buyShopPower(productId, price, collection, powerId, message) {
    if (!['abilities', 'relics'].includes(collection)) return;
    if (purchasedProducts[productId] || player[collection].includes(powerId)) {
        showNotification(window.t("Cet artefact est déjà acquis !"));
        return;
    }
    if (player.gold < price) {
        showNotification(window.t("Or insuffisant !"));
        return;
    }
    player.gold -= price;
    player[collection].push(powerId);
    markPurchasedProduct(productId);
    updateMissionByEvent('purchase');
    updateCollectionMissions();
    updateShopGold();
    updateMenuStats();
    updateShopCards();
    saveGame(true);
    showNotification(window.t('ACHETÉ'));
}

function deleteSave() {
    resetGameData();
}

function closeOptions() {
    if (optionsReturnState === 'PAUSED') {
        gameState = 'PAUSED';
        showOverlay('pause-screen');
    } else {
        gameState = 'TITLE';
        showOverlay('title-screen');
    }
}

function resumeGame() {
    // Le bouton REPRENDRE de l'écran pause appelle resumeGame() directement, sans
    // passer par toggleGamePause : restaurer le chrono Speed-run ici aussi, sinon
    // runTimerStartTime reste null et le compte à rebours reste figé à la valeur
    // de la pause pour tout le reste du niveau.
    if (challengeState['speed-run'] && runTimerRemaining !== null && runTimerStartTime === null) {
        runTimerStartTime = performance.now();
    }
    enterPlayingState();
}

function returnToTitle() {
    clearChallengeRuntimeState({ keepChallengeConfig: true });
    pendingBossReward = null;
    bossRewardShown = false;
    runTimerRemaining = null;
    runTimerStartTime = null;
    runTimerPausedDuration = 0;
    currentLevelChallengeSnapshot = [];
    saveGame(true);
    renderPhase3();
    gameState = 'TITLE';
    leavePlayingState();
    showOverlay('title-screen');
}

function updatePauseStats() {
    const wName = worldsData[currentWorldIndex].name.split(':')[0].trim();
    document.getElementById('pause-world-info').innerText = `${window.t(wName)} | ${window.t('Nv')} ${currentLevelIndex + 1}`;
    document.getElementById('pause-gold-info').innerText = `${player.gold} 🪙`;
    document.getElementById('pause-score-info').innerText = score;
}

let keys = {};

window.migrateV116ToV120 = migrateV116ToV120;
window.deleteFallbackSaveRecord = deleteFallbackSaveRecord;
window.deleteFallbackSaveRecordsWhere = deleteFallbackSaveRecordsWhere;
