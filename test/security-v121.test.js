const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function makeElement(id) {
    const classes = new Set(['hidden']);
    return {
        id,
        value: '',
        textContent: '',
        classList: {
            add: name => classes.add(name),
            remove: name => classes.delete(name),
            contains: name => classes.has(name)
        },
        closest: () => null
    };
}

function buildHarness({ localSave = null, client = null, stored = {}, overrides = {} } = {}) {
    const store = new Map(Object.entries(stored));
    const elements = new Map();
    const notifications = [];
    let conflictShown = 0;

    const window = {
        t: value => value,
        DUNGEONS_SUPABASE_CONFIG: { url: 'https://test.supabase.co', anonKey: 'a'.repeat(30) },
        location: { search: '', origin: 'https://game.test', pathname: '/index.html' },
        history: { replaceState() {} },
        addEventListener() {},
        getDeviceId: () => 'test-device',
        getSupabaseClient: async () => client
    };

    const sandbox = {
        __supabaseEsm: { createClient: () => client },
        window,
        navigator: { onLine: true },
        localStorage: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value)),
            removeItem: key => store.delete(key)
        },
        sessionStorage: {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {}
        },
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
                if (!elements.has(id)) elements.set(id, makeElement(id));
                return elements.get(id);
            }
        }
    };
    sandbox.window.migrateV116ToV120 = save => (save && save.saveVersion === 13 ? save : { ...save, saveVersion: 13 });
    // cloud-save appelle certains helpers en direct et d'autres via window ;
    // cloud-sync les appelle via window : ils sont exposés aux deux endroits.
    for (const name of ['readSaveRecordWithFallback', 'persistSaveRecord', 'loadGameSave', 'saveGameAndWait',
        'resetGameData', 'validateImportedSave', 'renderOwnedSkins', 'renderPhase3']) {
        sandbox.window[name] = sandbox[name];
    }
    Object.assign(sandbox, overrides);
    Object.assign(sandbox.window, overrides);

    vm.createContext(sandbox);
    // Le module cloud-save charge le SDK via un import dynamique CDN : il est acheminé
    // vers __supabaseEsm (client factice) pour rester hors réseau dans le bac à sable.
    const cloudSaveSource = fs.readFileSync(path.join(root, 'js/cloud-save.js'), 'utf8')
        .replace("import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')", 'Promise.resolve(__supabaseEsm)');
    assert.match(cloudSaveSource, /Promise\.resolve\(__supabaseEsm\)/);
    vm.runInContext(fs.readFileSync(path.join(root, 'js/cloud-sync.js'), 'utf8'), sandbox);
    vm.runInContext(cloudSaveSource, sandbox);

    const realShowConflict = window.cloudShowConflict;
    window.cloudShowConflict = () => { conflictShown++; realShowConflict?.(); };

    const el = id => {
        if (!elements.has(id)) elements.set(id, makeElement(id));
        return elements.get(id);
    };

    return { window, store, elements, notifications, el, conflictShown: () => conflictShown };
}

function makeClient({
    cloudRow = null,
    rowError = null,
    rowThrows = null,
    onMaybeSingle = null,
    onUpsert = null,
    signUpImpl = null,
    signInError = null
} = {}) {
    const calls = { upserts: [], maybeSingle: 0 };
    return {
        calls,
        client: {
            auth: {
                getUser: async () => ({ data: { user: { id: 'user-1', email: 'player@example.test' } } }),
                getSession: async () => ({ data: { session: null } }),
                signUp: signUpImpl || (async () => ({ data: { session: null, user: { id: 'user-1' } }, error: null })),
                signInWithPassword: async () => ({ data: { user: { id: 'user-1' } }, error: signInError }),
                onAuthStateChange() {},
                signOut: async () => ({ error: null }),
                resetPasswordForEmail: async () => ({ error: null }),
                updateUser: async () => ({ error: null }),
                resend: async () => ({ error: null })
            },
            from(table) {
                return {
                    select() { return this; },
                    eq() { return this; },
                    maybeSingle: async () => {
                        calls.maybeSingle++;
                        if (onMaybeSingle) return onMaybeSingle();
                        if (rowThrows) throw rowThrows;
                        return rowError ? { data: null, error: rowError } : { data: cloudRow, error: null };
                    },
                    upsert: async payload => {
                        calls.upserts.push({ table, payload });
                        if (onUpsert) return onUpsert(payload);
                        return { error: null };
                    },
                    insert: async () => ({ error: null })
                };
            },
            rpc: async () => ({ error: null })
        }
    };
}

const PASSWORD = 'correct horse battery';

function assertStoreNeverContainsPassword(store, password) {
    for (const [key, value] of store.entries()) {
        assert.equal(
            String(value).includes(password),
            false,
            `persistent storage entry "${key}" must never contain the password`
        );
    }
}

// --- AUD-01 : aucun mot de passe persisté -------------------------------------

test('AUD-01: guest link with unconfirmed email persists the email only, never the password', async () => {
    const { client } = makeClient({
        signUpImpl: async () => ({ data: { session: null, user: { id: 'user-1' } }, error: null })
    });
    const harness = buildHarness({ client, stored: { dungeons_guest_mode: 'true' } });
    harness.el('cf-link-email').value = 'player@example.test';
    harness.el('cf-link-password').value = PASSWORD;

    await harness.window.cloudLinkGuestAccount();

    const pending = JSON.parse(harness.store.get('dungeons_guest_link_pending'));
    assert.equal(pending.email, 'player@example.test');
    assert.equal('password' in pending, false, 'dungeons_guest_link_pending must not contain a password');
    assert.equal(harness.store.get('dungeons_guest_mode'), 'true', 'guest mode must be preserved until link completion');
    assertStoreNeverContainsPassword(harness.store, PASSWORD);
});

test('AUD-01: legacy pending link written by V1.2.0 is sanitized of its plaintext password at startup', () => {
    const { client } = makeClient();
    const harness = buildHarness({
        client,
        stored: {
            dungeons_guest_mode: 'true',
            dungeons_guest_link_pending: JSON.stringify({ email: 'legacy@example.test', password: PASSWORD })
        }
    });

    const pending = JSON.parse(harness.store.get('dungeons_guest_link_pending'));
    assert.equal(pending.email, 'legacy@example.test', 'the link must be preserved (email only)');
    assert.equal('password' in pending, false, 'the legacy plaintext password must be removed');
    assertStoreNeverContainsPassword(harness.store, PASSWORD);
});

test('AUD-01: completing a pending guest link stores no credential anywhere persistent', async () => {
    const { client, calls } = makeClient({ cloudRow: null });
    const harness = buildHarness({
        client,
        localSave: { saveVersion: 13, gold: 77, savedAt: new Date().toISOString() },
        stored: {
            dungeons_guest_mode: 'true',
            dungeons_guest_link_pending: JSON.stringify({ email: 'player@example.test' })
        }
    });
    harness.el('cloud-email').value = 'player@example.test';
    harness.el('cloud-password').value = PASSWORD;

    await harness.window.cloudSignIn();

    assert.equal(harness.store.has('dungeons_guest_link_pending'), false, 'pending link is consumed');
    assert.equal(harness.store.has('dungeons_guest_mode'), false, 'guest mode ends after linking');
    const saveUpsert = calls.upserts.find(upsert => upsert.table === 'player_saves');
    assert.ok(saveUpsert, 'local progression is uploaded when linking');
    assert.ok(saveUpsert.payload.checksum, 'uploaded save carries a checksum');
    assert.ok(saveUpsert.payload.save_data.gold === 77, 'progression is preserved');
    assertStoreNeverContainsPassword(harness.store, PASSWORD);
});

test('AUD-01: sign-up, sign-in and link flows never persist the password in any storage entry', async () => {
    const { client } = makeClient({
        signUpImpl: async () => ({ data: { session: null, user: { id: 'user-1' } }, error: null })
    });
    const harness = buildHarness({ client, stored: { dungeons_guest_mode: 'true' } });

    harness.el('cf-signup-email').value = 'player@example.test';
    harness.el('cf-signup-password').value = PASSWORD;
    await harness.window.cloudSignUp();

    harness.el('cloud-email').value = 'player@example.test';
    harness.el('cloud-password').value = PASSWORD;
    await harness.window.cloudSignIn();

    harness.el('cf-link-email').value = 'player@example.test';
    harness.el('cf-link-password').value = PASSWORD;
    await harness.window.cloudLinkGuestAccount();

    assertStoreNeverContainsPassword(harness.store, PASSWORD);
});

// --- AUD-02 : envois de sauvegardes cloud sécurisés ----------------------------

function baseLocalSave() {
    return { saveVersion: 13, gold: 42, savedAt: '2026-12-09T10:00:00.000Z' };
}

async function runCloudUpload({ localSave = baseLocalSave(), clientOptions = {} } = {}) {
    const { client, calls } = makeClient(clientOptions);
    const harness = buildHarness({ client, localSave });
    await harness.window.cloudUploadSave();
    return { harness, calls, sync: harness.window.CloudSync };
}

function saveUpsertOf(calls) {
    return calls.upserts.find(upsert => upsert.table === 'player_saves') || null;
}

test('AUD-02: upload succeeds when the cloud row is readable and matches the local save', async () => {
    const localSave = baseLocalSave();
    const { harness, calls } = await runCloudUploadWithMatchingCloudRow(localSave);
    const upsert = saveUpsertOf(calls);
    assert.ok(upsert, 'the save is uploaded');
    assert.equal(upsert.payload.save_data.gold, 42);
    assert.ok(upsert.payload.checksum, 'the uploaded save carries a checksum');
    assert.ok(calls.upserts.some(upsert => upsert.table === 'player_devices'), 'device record is refreshed');
    assert.ok(harness.notifications.includes('Sauvegarde cloud mise à jour.'));
});

async function runCloudUploadWithMatchingCloudRow(localSave) {
    // La ligne cloud est écrite par le jeu avec hasSavedProgress: true ; le checksum
    // stocké a donc été calculé sur ce contenu exact.
    const storedSave = { ...localSave, hasSavedProgress: true };
    const probe = buildHarness({ localSave });
    const hash = probe.window.CloudSync.computeHash(probe.window.CloudSync.filterVolatile(storedSave));
    return runCloudUpload({
        localSave,
        clientOptions: { cloudRow: { save_data: storedSave, checksum: hash, updated_at: '2026-12-09T10:00:00.000Z' } }
    });
}

test('AUD-02: a missing cloud save is distinct from an error and allows the upload', async () => {
    const { harness, calls } = await runCloudUpload({ clientOptions: { cloudRow: null } });
    assert.ok(saveUpsertOf(calls), 'upload proceeds when there is no remote save');
    assert.ok(harness.notifications.includes('Sauvegarde cloud mise à jour.'));
});

test('AUD-02: a network error interrupts the upload and preserves the local save', async () => {
    const localSave = baseLocalSave();
    const { harness, calls } = await runCloudUpload({
        localSave,
        clientOptions: { rowThrows: new TypeError('Failed to fetch') }
    });
    assert.equal(saveUpsertOf(calls), null, 'nothing is uploaded when the cloud state cannot be read');
    assert.match(harness.el('cloud-save-status').textContent, /Connexion au serveur impossible/);
    assert.equal(localSave.gold, 42, 'local progression unchanged');
});

test('AUD-02: a permission error interrupts the upload with an explicit message', async () => {
    const { harness, calls } = await runCloudUpload({
        clientOptions: { rowError: { code: '42501', message: 'permission denied for table player_saves' } }
    });
    assert.equal(saveUpsertOf(calls), null, 'nothing is uploaded on a permission error');
    assert.match(harness.el('cloud-save-status').textContent, /Accès refusé par le serveur/);
    assert.doesNotMatch(harness.el('cloud-save-status').textContent, /permission denied for table/);
});

test('AUD-02: a server error interrupts the upload with an explicit message', async () => {
    const { harness, calls } = await runCloudUpload({
        clientOptions: { rowError: { code: '500', message: 'Internal server error' } }
    });
    assert.equal(saveUpsertOf(calls), null, 'nothing is uploaded on a server error');
    assert.match(harness.el('cloud-save-status').textContent, /serveur de sauvegarde rencontre un problème/);
});

test('AUD-02: a divergent, more recent remote save triggers a conflict instead of being overwritten', async () => {
    const localSave = baseLocalSave();
    const remoteSave = { ...localSave, gold: 999, savedAt: '2026-12-09T12:00:00.000Z' };
    const probe = buildHarness({ localSave });
    const remoteHash = probe.window.CloudSync.computeHash(probe.window.CloudSync.filterVolatile(remoteSave));
    const { harness, calls, sync } = await runCloudUpload({
        localSave,
        clientOptions: { cloudRow: { save_data: remoteSave, checksum: remoteHash, updated_at: '2026-12-09T12:00:00.000Z' } }
    });

    assert.equal(saveUpsertOf(calls), null, 'the remote save is never overwritten blindly');
    assert.ok(harness.conflictShown() >= 1, 'the conflict screen is shown');
    assert.ok(sync.pendingConflict, 'the conflict is registered for resolution');
    assert.equal(sync.pendingConflict.cloudSave.gold, 999);
    assert.equal(sync.pendingConflict.localSave.gold, 42);
    assert.match(harness.el('cloud-save-status').textContent, /Conflit détecté/);
});

test('AUD-02: a remote row without checksum cannot be verified and is never overwritten', async () => {
    const localSave = baseLocalSave();
    const remoteSave = { ...localSave, gold: 999 };
    const { harness, calls } = await runCloudUpload({
        localSave,
        clientOptions: { cloudRow: { save_data: remoteSave, checksum: null, updated_at: '2026-12-09T12:00:00.000Z' } }
    });

    assert.equal(saveUpsertOf(calls), null, 'an unverifiable remote state blocks the upload');
    assert.ok(harness.conflictShown() >= 1, 'the conflict screen is shown for the unverifiable state');
    assert.match(harness.el('cloud-save-status').textContent, /Conflit détecté/);
});

test('AUD-02: upload distinguishes a missing cloud save (no error) from a read error', async () => {
    const missing = await runCloudUpload({ clientOptions: { cloudRow: null } });
    assert.ok(saveUpsertOf(missing.calls), 'missing save: upload allowed');

    const failed = await runCloudUpload({
        clientOptions: { rowError: { code: 'PGRST301', message: 'JWT expired', status: 401 } }
    });
    assert.equal(saveUpsertOf(failed.calls), null, 'read error: upload blocked');
    assert.match(failed.harness.el('cloud-save-status').textContent, /Accès refusé/);
});

test('AUD-02: a read error during guest-link completion keeps the link pending and both saves intact', async () => {
    const localSave = { saveVersion: 13, gold: 55, savedAt: '2026-12-09T10:00:00.000Z' };
    const { client, calls } = makeClient({
        rowThrows: new TypeError('Failed to fetch')
    });
    const harness = buildHarness({
        client,
        localSave,
        stored: {
            dungeons_guest_mode: 'true',
            dungeons_guest_link_pending: JSON.stringify({ email: 'player@example.test' })
        }
    });
    harness.el('cloud-email').value = 'player@example.test';
    harness.el('cloud-password').value = PASSWORD;

    await harness.window.cloudSignIn();

    assert.equal(saveUpsertOf(calls), null, 'nothing is uploaded when the cloud state cannot be verified');
    assert.equal(JSON.parse(harness.store.get('dungeons_guest_link_pending')).email, 'player@example.test', 'the pending link is preserved');
    assert.equal(harness.store.get('dungeons_guest_mode'), 'true', 'guest mode is preserved');
});

// --- Régressions V1.2.1 : bugs bloquants du chargement et de la vérification cloud ----

test('regression: cloud download of a legacy v12 save succeeds instead of throwing on const reassignment', async () => {
    const v12CloudSave = { saveVersion: 12, gold: 100, savedAt: '2026-12-08T09:00:00.000Z' };
    const persisted = [];
    const loaded = [];
    const { client, calls } = makeClient({
        cloudRow: { save_data: v12CloudSave, checksum: null, updated_at: '2026-12-08T09:00:00.000Z' }
    });
    const harness = buildHarness({
        client,
        localSave: null,
        overrides: {
            persistSaveRecord: async (key, data) => { persisted.push({ key, data }); return true; },
            loadGameSave: data => { loaded.push(data); return true; }
        }
    });

    await harness.window.cloudDownloadSave();

    // Avant correctif, la réassignation de la constante `save` levait
    // "TypeError: Assignment to constant variable" et le téléchargement échouait toujours.
    assert.equal(persisted.length, 1, 'the migrated save is persisted locally');
    assert.equal(JSON.parse(persisted[0].data).saveVersion, 13, 'the v12 save is migrated to v13');
    assert.equal(JSON.parse(persisted[0].data).gold, 100, 'progression is preserved through migration');
    assert.equal(loaded.length, 1, 'the migrated save is activated in the game');
    assert.ok(harness.notifications.includes('Sauvegarde cloud chargée.'));
});

test('regression: CloudSync.filterVolatile is exported and the checksum comparison no longer crashes', () => {
    const harness = buildHarness({});
    const sync = harness.window.CloudSync;

    assert.equal(typeof sync.filterVolatile, 'function', 'filterVolatile must be exported on window.CloudSync');
    const filtered = sync.filterVolatile({
        gold: 42,
        savedAt: '2026-12-09T10:00:00.000Z',
        saveSequence: 7,
        device_id: 'test-device',
        checksum: 'abc',
        migratedAt: 'x'
    });
    assert.deepEqual(JSON.parse(JSON.stringify(filtered)), { gold: 42 }, 'volatile fields are stripped, progression is kept');
    // Exactement la séquence utilisée par cloudUploadSave, qui plantait avant correctif.
    const hash = sync.computeHash(sync.filterVolatile({ gold: 42, savedAt: 'x' }));
    assert.match(hash, /^[0-9a-f]{8}$/);
    assert.equal(hash, sync.computeHash(sync.filterVolatile({ savedAt: 'x', gold: 42 })));
});

// --- Audit supplémentaire V1.2.1 ------------------------------------------------

test('audit: account deletion also purges the three local save slots (localStorage and IndexedDB)', async () => {
    const fallbackDeletes = [];
    const { client, calls } = makeClient({ cloudRow: null });
    const harness = buildHarness({
        client,
        localSave: { saveVersion: 13, gold: 5 },
        stored: {
            dungeonsSave: JSON.stringify({ saveVersion: 13 }),
            dungeonsSaveSlot0: JSON.stringify({ saveVersion: 13, gold: 1 }),
            dungeonsSaveSlot1: JSON.stringify({ saveVersion: 13, gold: 2 }),
            dungeonsSaveSlot2: JSON.stringify({ saveVersion: 13, gold: 3 }),
            dungeonsSettings: '{}'
        },
        overrides: {
            deleteFallbackSaveRecord: async key => { fallbackDeletes.push(key); return true; }
        }
    });

    await harness.window.cloudDeleteAccount();

    for (const key of ['dungeonsSave', 'dungeonsSaveSlot0', 'dungeonsSaveSlot1', 'dungeonsSaveSlot2', 'dungeonsSettings']) {
        assert.equal(harness.store.has(key), false, `${key} must be removed from localStorage`);
    }
    assert.deepEqual(
        fallbackDeletes.sort(),
        ['dungeonsSave', 'dungeonsSaveSlot0', 'dungeonsSaveSlot1', 'dungeonsSaveSlot2'],
        'slot fallback copies are purged from IndexedDB'
    );
    assert.equal(saveUpsertOf(calls), null);
});

test('audit: automatic sync does not rewrite a cloud save that is already identical', async () => {
    const localSave = { saveVersion: 13, gold: 42, hasSavedProgress: true, savedAt: '2026-12-09T10:00:00.000Z' };
    const probe = buildHarness({ localSave });
    const checksum = probe.window.CloudSync.computeHash(probe.window.CloudSync.filterVolatile(localSave));
    const { client, calls } = makeClient({
        cloudRow: { save_data: localSave, checksum, device_id: 'other-device', updated_at: '2026-12-09T10:00:00.000Z' }
    });
    const harness = buildHarness({ client, localSave });

    const result = await harness.window.CloudSync.syncNow();

    assert.deepEqual(calls.upserts, [], 'identical remote state is not rewritten');
    assert.equal(result.action, 'none');
    assert.equal(result.success, true);
    assert.equal(harness.window.CloudSync.getStatus().status, 'idle');
    assert.equal(harness.notifications.includes('Synchronisation terminée'), false, 'no noisy notification for a no-op sync');
});

test('audit: sign-in with another account discards remembered verification credentials', async () => {
    let signInAttempts = 0;
    const { client } = makeClient({
        signUpImpl: async () => ({ data: { session: null, user: { id: 'user-1' } }, error: null })
    });
    const originalSignIn = client.auth.signInWithPassword.bind(client.auth);
    client.auth.signInWithPassword = async credentials => {
        signInAttempts++;
        return originalSignIn(credentials);
    };
    const harness = buildHarness({ client, stored: { dungeons_guest_mode: 'true' } });

    // Inscription A (sans session immédiate) : des identifiants sont mémorisés.
    harness.el('cf-signup-email').value = 'a@example.test';
    harness.el('cf-signup-password').value = PASSWORD;
    await harness.window.cloudSignUp();

    // Connexion manuelle au compte B : les identifiants mémorisés doivent être abandonnés.
    harness.el('cloud-email').value = 'b@example.test';
    harness.el('cloud-password').value = PASSWORD;
    await harness.window.cloudSignIn();

    // « J'ai vérifié mon e-mail » ne doit plus rejouer les identifiants du compte A.
    await harness.window.cloudCheckEmailVerification();

    assert.equal(signInAttempts, 1, 'only the manual sign-in attempts a password sign-in');
    assert.match(harness.el('cloud-save-status').textContent, /E-mail non encore vérifié/);
});

test('audit: every cloud status message has an English translation', () => {
    const i18n = fs.readFileSync(path.join(root, 'js/i18n.js'), 'utf8');
    const english = new Set();
    for (const m of i18n.matchAll(/\['((?:[^'\\]|\\.)*)',\s*'((?:[^'\\]|\\.)*)'\]/g)) {
        english.add(m[1].replace(/\\'/g, "'"));
    }
    for (const file of ['js/cloud-save.js', 'js/cloud-sync.js']) {
        const src = fs.readFileSync(path.join(root, file), 'utf8');
        for (const m of src.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) {
            const key = m[1].replace(/\\'/g, "'");
            if (!key.trim() || /^[.()…]$/.test(key)) continue;
            assert.ok(english.has(key), `missing EN translation for: ${key}`);
        }
    }
});
