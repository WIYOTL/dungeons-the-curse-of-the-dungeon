(function () {
    const VOLATILE_FIELDS = new Set([
        'savedAt', 'saveSequence', 'device_id', 'checksum', 'migratedAt'
    ]);

    function deepClone(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function getNested(obj, path) {
        return path.split('.').reduce((o, k) => (o && typeof o === 'object') ? o[k] : undefined, obj);
    }

    function setNested(obj, path, value) {
        const parts = path.split('.');
        const last = parts.pop();
        const target = parts.reduce((o, k) => {
            if (!(k in o) || typeof o[k] !== 'object') o[k] = {};
            return o[k];
        }, obj);
        target[last] = value;
    }

    function deleteNested(obj, path) {
        const parts = path.split('.');
        const last = parts.pop();
        const target = parts.reduce((o, k) => (o && typeof o === 'object') ? o[k] : undefined, obj);
        if (target && typeof target === 'object') delete target[last];
    }

    function stableStringify(value) {
        if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
        if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
        return '{' + Object.keys(value).sort()
            .map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}';
    }

    function computeHash(data) {
        const str = stableStringify(data);
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            hash = ((hash << 5) - hash) + str.charCodeAt(i);
            hash |= 0;
        }
        return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
    }

    function filterVolatile(save) {
        const filtered = deepClone(save);
        for (const field of VOLATILE_FIELDS) {
            deleteNested(filtered, field);
        }
        return filtered;
    }

    // État du nuage tel que cet appareil l'a vu lors de sa dernière écriture
    // (envoi, téléchargement ou résolution de conflit) : permet de distinguer
    // « j'ai joué localement depuis mon dernier envoi » (simple upload, pas un
    // conflit) d'« un autre appareil a modifié le nuage » (vrai conflit).
    const LAST_CLOUD_SYNC_KEY = 'dungeonsLastCloudSync';

    function readLastCloudSync() {
        try {
            const raw = localStorage.getItem(LAST_CLOUD_SYNC_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object') ? parsed : null;
        } catch (e) { return null; }
    }

    function noteCloudWrite(userId, cloudState) {
        try {
            localStorage.setItem(LAST_CLOUD_SYNC_KEY, JSON.stringify({
                userId,
                checksum: cloudState?.checksum || null,
                updatedAt: cloudState?.updatedAt || null
            }));
        } catch (e) {
            // Stockage indisponible : la prochaine synchro proposera un conflit en cas
            // de divergence, comportement sûr par défaut.
        }
    }

    function isCloudRowUnchanged(userId, cloudRow) {
        const last = readLastCloudSync();
        if (!last || last.userId !== userId) return false;
        if (!cloudRow) return !last.checksum;
        if (last.checksum) return last.checksum === cloudRow.checksum;
        return last.updatedAt === (cloudRow.updated_at || null);
    }

    function diffObjects(local, cloud, prefix = '') {
        const diffs = [];
        const allKeys = new Set([...Object.keys(local || {}), ...Object.keys(cloud || {})]);
        for (const key of allKeys) {
            const path = prefix ? `${prefix}.${key}` : key;
            if (VOLATILE_FIELDS.has(key)) continue;
            const lVal = local?.[key];
            const cVal = cloud?.[key];
            if (typeof lVal === 'object' && lVal !== null && !Array.isArray(lVal)
                && typeof cVal === 'object' && cVal !== null && !Array.isArray(cVal)) {
                diffs.push(...diffObjects(lVal, cVal, path));
            } else if (JSON.stringify(lVal) !== JSON.stringify(cVal)) {
                diffs.push({ path, local: lVal, cloud: cVal });
            }
        }
        return diffs;
    }

    function detectConflict(localSave, cloudSave) {
        if (!localSave || !cloudSave) return null;
        const localHash = computeHash(filterVolatile(localSave));
        const cloudHash = computeHash(filterVolatile(cloudSave));
        if (localHash === cloudHash) return null;
        const localTime = Date.parse(localSave.savedAt || '') || 0;
        const cloudTime = Date.parse(cloudSave.updated_at || cloudSave.savedAt || '') || 0;
        const diffs = diffObjects(filterVolatile(localSave), filterVolatile(cloudSave));
        return {
            hasConflict: diffs.length > 0,
            diffs,
            localHash,
            cloudHash,
            localNewer: localTime > cloudTime,
            cloudNewer: cloudTime > localTime,
            localTime,
            cloudTime
        };
    }

    function mergeSaves(localSave, cloudSave, choices) {
        const merged = deepClone(localSave);
        for (const { path, choice } of choices) {
            if (choice === 'cloud') {
                const val = getNested(cloudSave, path);
                if (val !== undefined) setNested(merged, path, val);
                else deleteNested(merged, path);
            } else if (choice === 'local') {
            }
        }
        merged.savedAt = new Date().toISOString();
        merged.saveSequence = (typeof performance !== 'undefined' && performance.timeOrigin)
            ? performance.timeOrigin + performance.now() : Date.now();
        return merged;
    }

    class SyncQueue {
        constructor() {
            this.queue = [];
            this.processing = false;
            this.retryDelays = [1000, 2000, 4000, 8000, 16000, 32000, 60000];
            this.loadQueue();
        }

        loadQueue() {
            try {
                const stored = localStorage.getItem('dungeonsSyncQueue');
                if (stored) {
                    const parsed = JSON.parse(stored);
                    this.queue = Array.isArray(parsed)
                        ? parsed.filter(op => op && op.type === 'sync')
                        : [];
                }
            } catch (e) { this.queue = []; }
        }

        saveQueue() {
            try {
                localStorage.setItem('dungeonsSyncQueue', JSON.stringify(this.queue));
            } catch (e) { console.warn('Failed to persist sync queue', e); }
        }

        enqueueSync() {
            const queuedSync = this.queue.find(op => op.type === 'sync');
            if (queuedSync) {
                delete queuedSync.lastError;
            } else {
                this.queue.push({
                    type: 'sync',
                    direction: 'auto',
                    id: crypto.randomUUID(),
                    retries: 0,
                    createdAt: Date.now()
                });
            }
            this.saveQueue();
        }

        async process() {
            if (this.processing || this.queue.length === 0) return;
            if (!navigator.onLine) return;
            // Verrou inter-onglets : un seul onglet traite la file à la fois.
            // Tester lockHeldByOther seul : lockOwnerId est null dès que cet onglet a
            // relâché le verrou une fois, ce qui désactivait la garde pour toujours.
            if (lockHeldByOther) return;
            acquireLock();
            this.processing = true;
            try {
                while (this.queue.length > 0 && navigator.onLine) {
                    if (lockHeldByOther) break;
                    const op = this.queue[0];
                    try {
                        await window.CloudSync.syncNow({ direction: op.direction || 'auto', silent: true });
                        this.queue.shift();
                        this.saveQueue();
                    } catch (error) {
                        if (error.message === 'CONFLICT_DETECTED') {
                            this.queue.shift();
                            this.saveQueue();
                            window.cloudShowConflict?.();
                            break;
                        }
                        if (error.message === 'Non connecté' || error.message === 'Hors ligne') {
                            this.queue.shift();
                            this.saveQueue();
                            break;
                        }
                        if (!navigator.onLine) break;

                        op.retries = (Number.isInteger(op.retries) ? op.retries : 0) + 1;
                        op.lastError = error.message || String(error);
                        this.saveQueue();
                        if (op.retries >= this.retryDelays.length) {
                            console.error('Cloud sync remains queued after repeated failures', error);
                            window.showNotification?.(window.t('La synchronisation cloud reste en attente. Réessayez lorsque la connexion sera rétablie.'));
                            break;
                        }
                        await new Promise(resolve => setTimeout(resolve, this.retryDelays[op.retries - 1]));
                    }
                }
            } finally {
                this.processing = false;
                releaseLock();
            }
        }

        retryFailed() {
            if (lockHeldByOther) return Promise.resolve();
            acquireLock();
            const operation = (async () => {
                try {
                    for (const op of this.queue) {
                        op.retries = 0;
                        delete op.lastError;
                    }
                    this.saveQueue();
                    return this.process();
                } finally {
                    releaseLock();
                }
            })();
            return operation;
        }
    }

    const syncQueue = new SyncQueue();

    // Verrou inter-onglets pour éviter les races sur la file de sync hors-ligne.
    const BROADCAST_CHANNEL_NAME = 'dungeons-sync-lock';
    let broadcastChannel = null;
    let lockOwnerId = null;
    let lockHeartbeatTimer = null;

    function acquireLock() {
        if (!broadcastChannel) {
            lockOwnerId = crypto.randomUUID();
            return true;
        }
        lockOwnerId = crypto.randomUUID();
        broadcastChannel.postMessage({ type: 'sync-lock-acquired', owner: lockOwnerId, at: Date.now() });
        startLockHeartbeat();
        return true;
    }

    function releaseLock() {
        if (!lockOwnerId) return;
        if (broadcastChannel) {
            broadcastChannel.postMessage({ type: 'sync-lock-released', owner: lockOwnerId });
        }
        stopLockHeartbeat();
        lockOwnerId = null;
    }

    function startLockHeartbeat() {
        stopLockHeartbeat();
        lockHeartbeatTimer = setInterval(() => {
            if (broadcastChannel && lockOwnerId) {
                broadcastChannel.postMessage({ type: 'sync-lock-heartbeat', owner: lockOwnerId, at: Date.now() });
            }
        }, 2000);
    }

    function stopLockHeartbeat() {
        if (lockHeartbeatTimer) {
            clearInterval(lockHeartbeatTimer);
            lockHeartbeatTimer = null;
        }
    }

    let lockHeldByOther = false;
    let lockLastSeen = 0;

    if (typeof BroadcastChannel !== 'undefined') {
        try {
            const bc = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
            broadcastChannel = bc;
            bc.onmessage = (event) => {
                const { type, owner, at } = event.data || {};
                if (owner === lockOwnerId) return;
                if (type === 'sync-lock-acquired' || type === 'sync-lock-heartbeat') {
                    lockHeldByOther = true;
                    lockLastSeen = at || Date.now();
                } else if (type === 'sync-lock-released') {
                    if (!lockHeldByOther) return;
                    // Lever le drapeau immédiatement : l'ancienne temporisation
                    // comparait lockLastSeen à plus de 3 s, or le heartbeat (2 s)
                    // est stoppé au release — la condition était inatteignable et
                    // l'onglet observateur restait bloqué jusqu'au rechargement.
                    // Si un autre onglet détient encore le verrou, ses heartbeats
                    // remettront lockHeldByOther à true bien avant le prochain
                    // process().
                    lockHeldByOther = false;
                }
            };
            bc.onerror = () => {};
        } catch (error) {
            broadcastChannel = null;
        }
    }

    window.CloudSync = {
        status: 'idle',
        lastSyncAt: null,
        pendingConflict: null,
        statusListeners: [],
        _inSync: false,
        _syncTimer: null,

        onStatusChange(cb) {
            this.statusListeners.push(cb);
        },

        _setStatus(status) {
            this.status = status;
            for (const cb of this.statusListeners) cb(status);
        },

        getStatus() {
            return {
                status: this.status,
                lastSyncAt: this.lastSyncAt,
                pendingConflict: this.pendingConflict,
                queueLength: syncQueue.queue.length,
                isOnline: navigator.onLine
            };
        },

        scheduleSync(delayMs = 4000) {
            const config = window.DUNGEONS_SUPABASE_CONFIG;
            if (!config || !/^https:\/\/[^/]+\.supabase\.co\/?$/.test(config.url || '')
                || typeof config.anonKey !== 'string' || config.anonKey.length < 20) {
                return;
            }
            syncQueue.enqueueSync();
            if (this._syncTimer) clearTimeout(this._syncTimer);
            this._syncTimer = setTimeout(() => {
                this._syncTimer = null;
                if (!navigator.onLine) {
                    this._setStatus('offline');
                    return;
                }
                void syncQueue.process();
            }, delayMs);
        },

        async syncNow(options = {}) {
            const { force = false, direction = 'auto', silent = false } = options;
            if (!navigator.onLine) {
                this._setStatus('offline');
                throw new Error('Hors ligne');
            }
            this._setStatus('syncing');

            try {
                const client = await window.getSupabaseClient();
                const { data: { user } } = await client.auth.getUser();
                if (!user) throw new Error('Non connecté');

                const localRaw = await window.readSaveRecordWithFallback('dungeonsSave');
                if (!localRaw && direction === 'upload') throw new Error('Aucune sauvegarde locale');
                const localSave = localRaw ? JSON.parse(localRaw) : null;

                const { data: cloudRow, error } = await client.from('player_saves')
                    .select('save_data, updated_at, device_id, checksum')
                    .eq('user_id', user.id)
                    .maybeSingle();
                if (error) throw error;
                const cloudSave = cloudRow?.save_data || null;

                // Le nuage correspond-il à ce que cet appareil a écrit en dernier ?
                // Si oui, une divergence locale est un simple upload, jamais un conflit.
                const cloudUnchanged = isCloudRowUnchanged(user.id, cloudRow);
                const conflict = detectConflict(localSave, cloudSave);

                if (conflict?.hasConflict && !force && !cloudUnchanged) {
                    this.pendingConflict = { localSave, cloudSave, conflict, user };
                    this._setStatus('conflict');
                    throw new Error('CONFLICT_DETECTED');
                }

                let action = direction;
                if (action === 'auto') {
                    if (!localSave) action = 'download';
                    else if (!cloudSave) action = 'upload';
                    else if (conflict?.localNewer) action = 'upload';
                    else if (conflict?.cloudNewer) action = 'download';
                    else action = 'upload';
                }

                if (action === 'upload' && localSave) {
                    const saveToUpload = { ...localSave, device_id: window.getDeviceId() };
                    const checksum = computeHash(filterVolatile(saveToUpload));
                    if (cloudRow && cloudRow.checksum && cloudRow.checksum !== checksum && !force && !cloudUnchanged) {
                        this.pendingConflict = { localSave, cloudSave, conflict: detectConflict(localSave, cloudSave), user };
                        this._setStatus('conflict');
                        throw new Error('CONFLICT_DETECTED');
                    }
                    if (cloudRow && cloudRow.checksum && cloudRow.checksum === checksum) {
                        // La sauvegarde distante est déjà identique : ne pas réécrire ni
                        // gonfler l'historique à chaque synchronisation automatique.
                        noteCloudWrite(user.id, { checksum: cloudRow.checksum, updatedAt: cloudRow.updated_at });
                        this.lastSyncAt = Date.now();
                        this._setStatus('idle');
                        return { success: true, action: 'none' };
                    }
                    const uploadedAt = new Date().toISOString();
                    const { error: saveError } = await client.from('player_saves').upsert({
                        user_id: user.id,
                        save_data: saveToUpload,
                        save_version: saveToUpload.saveVersion || 13,
                        checksum,
                        device_id: window.getDeviceId(),
                        updated_at: uploadedAt
                    }, { onConflict: 'user_id' });
                    if (saveError) throw saveError;
                    const { error: historyError } = await client.from('player_save_history').insert({
                        user_id: user.id,
                        save_data: saveToUpload,
                        save_version: saveToUpload.saveVersion || 13,
                        checksum,
                        action: 'upload',
                        device_id: window.getDeviceId()
                    });
                    if (historyError) throw historyError;
                    noteCloudWrite(user.id, { checksum, updatedAt: uploadedAt });
                } else if (action === 'download' && cloudSave) {
                    cloudSave.hasSavedProgress = true;
                    if (!window.validateImportedSave(cloudSave)) throw new Error('Sauvegarde cloud invalide');
                    const previousSave = await window.readSaveRecordWithFallback('dungeonsSave');
                    const cloudSaveData = JSON.stringify(cloudSave);
                    if (!await window.persistSaveRecord('dungeonsSave', cloudSaveData, { force: true })) {
                        throw new Error('Échec écriture locale');
                    }
                    if (!window.loadGameSave(cloudSaveData, { skipFallbackSaveSync: true })) {
                        throw new Error('Échec chargement');
                    }
                    if (!await window.saveGameAndWait(true)) throw new Error('Échec confirmation');
                    const { error: historyError } = await client.from('player_save_history').insert({
                        user_id: user.id,
                        save_data: cloudSave,
                        save_version: cloudSave.saveVersion || 13,
                        checksum: computeHash(filterVolatile(cloudSave)),
                        action: 'download',
                        device_id: window.getDeviceId()
                    });
                    if (historyError) throw historyError;
                    noteCloudWrite(user.id, {
                        checksum: cloudRow?.checksum || computeHash(filterVolatile(cloudSave)),
                        updatedAt: cloudRow?.updated_at || null
                    });
                    window.renderOwnedSkins();
                    window.renderPhase3();
                }

                this.lastSyncAt = Date.now();
                this._setStatus('idle');
                // La file ne contient que des synchronisations automatiques :
                // un toast en pleine partie à chaque autosave n'est pas un envoi
                // « silencieux ». Les appelants manuels (futurs) gardent le toast.
                if (!silent) window.showNotification(window.t('Synchronisation terminée'));
                return { success: true, action };
            } catch (error) {
                if (error.message === 'CONFLICT_DETECTED') throw error;
                this._setStatus('error');
                throw error;
            }
        },

        async resolveConflict(resolution, mergedData) {
            if (!this.pendingConflict) throw new Error('Aucun conflit en cours');
            const { localSave, cloudSave, conflict, user } = this.pendingConflict;
            const client = await window.getSupabaseClient();

            let finalSave;
            if (resolution === 'merge' && mergedData) {
                finalSave = mergedData;
            } else if (resolution === 'local') {
                finalSave = localSave;
            } else if (resolution === 'cloud') {
                finalSave = cloudSave;
            } else {
                throw new Error('Résolution invalide');
            }

            finalSave = { ...finalSave, device_id: window.getDeviceId() };
            const checksum = computeHash(filterVolatile(finalSave));
            const resolvedAt = new Date().toISOString();

            const { error: saveError } = await client.from('player_saves').upsert({
                user_id: user.id,
                save_data: finalSave,
                save_version: finalSave.saveVersion || 13,
                checksum,
                device_id: window.getDeviceId(),
                updated_at: resolvedAt
            }, { onConflict: 'user_id' });
            if (saveError) throw saveError;

            const { error: historyError } = await client.from('player_save_history').insert({
                user_id: user.id,
                save_data: finalSave,
                save_version: finalSave.saveVersion || 13,
                checksum,
                action: 'conflict_resolution',
                device_id: window.getDeviceId()
            });
            if (historyError) throw historyError;
            noteCloudWrite(user.id, { checksum, updatedAt: resolvedAt });

            const finalSaveData = JSON.stringify(finalSave);
            if (!await window.persistSaveRecord('dungeonsSave', finalSaveData, { force: true })) {
                throw new Error('Échec écriture locale post-conflit');
            }
            if (!window.loadGameSave(finalSaveData, { skipFallbackSaveSync: true })) {
                throw new Error('Échec chargement post-conflit');
            }
            if (!await window.saveGameAndWait(true)) throw new Error('Échec confirmation post-conflit');

            this.pendingConflict = null;
            this.lastSyncAt = Date.now();
            this._setStatus('idle');
            window.renderOwnedSkins();
            window.renderPhase3();
            window.showNotification(window.t('Conflit résolu, synchronisation terminée'));
        },

        getConflictDiff() {
            if (!this.pendingConflict) return null;
            return {
                diffs: this.pendingConflict.conflict.diffs,
                localNewer: this.pendingConflict.conflict.localNewer,
                cloudNewer: this.pendingConflict.conflict.cloudNewer,
                localTime: this.pendingConflict.conflict.localTime,
                cloudTime: this.pendingConflict.conflict.cloudTime
            };
        },

        async retryFailedOps() {
            await syncQueue.retryFailed();
        },

        computeHash,
        detectConflict,
        mergeSaves,
        diffObjects,
        filterVolatile,
        noteCloudWrite,
        isCloudRowUnchanged
    };

    window.cloudSync = window.CloudSync;

    window.addEventListener('online', () => {
        void window.CloudSync.retryFailedOps();
    });
})();