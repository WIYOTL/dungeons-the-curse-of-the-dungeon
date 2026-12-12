const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadCloudSyncHarness({ online = true, storedQueue, client, localSave } = {}) {
    const source = fs.readFileSync(path.join(root, 'js/cloud-sync.js'), 'utf8');
    const store = new Map();
    if (storedQueue) store.set('dungeonsSyncQueue', storedQueue);
    const timers = [];
    const notifications = [];
    const navigator = { onLine: online };
    const window = {
        DUNGEONS_SUPABASE_CONFIG: { url: 'https://test.supabase.co', anonKey: 'a'.repeat(30) },
        addEventListener() {},
        getSupabaseClient: async () => client,
        readSaveRecordWithFallback: async () => localSave ? JSON.stringify(localSave) : null,
        getDeviceId: () => 'test-device',
        t: value => value,
        showNotification: message => notifications.push(message)
    };
    vm.runInNewContext(source, {
        window,
        navigator,
        localStorage: {
            getItem: key => (store.has(key) ? store.get(key) : null),
            setItem: (key, value) => store.set(key, String(value))
        },
        crypto: { randomUUID: () => 'test-uuid' },
        performance,
        console,
        setTimeout: (callback, delay) => {
            timers.push({ callback, delay });
            return timers.length;
        },
        clearTimeout() {}
    });
    return { sync: window.CloudSync, store, timers, navigator, notifications };
}

function loadCloudSync() {
    return loadCloudSyncHarness().sync;
}

test('cloud sync hash is stable regardless of key order', () => {
    const sync = loadCloudSync();
    const a = sync.computeHash({ gold: 10, nested: { x: 1, y: 2 }, list: [1, 2] });
    const b = sync.computeHash({ nested: { y: 2, x: 1 }, list: [1, 2], gold: 10 });
    assert.equal(a, b);
    assert.notEqual(a, sync.computeHash({ gold: 11, nested: { x: 1, y: 2 }, list: [1, 2] }));
});

test('cloud sync ignores volatile fields when detecting conflicts', () => {
    const sync = loadCloudSync();
    const local = { gold: 10, savedAt: '2026-12-09T10:00:00.000Z', saveSequence: 1, device_id: 'a' };
    const cloud = { gold: 10, savedAt: '2026-12-09T09:00:00.000Z', saveSequence: 2, device_id: 'b' };
    assert.equal(sync.detectConflict(local, cloud), null);

    const changed = { ...cloud, gold: 25, savedAt: '2026-12-09T11:00:00.000Z' };
    const conflict = sync.detectConflict(local, changed);
    assert.equal(conflict.hasConflict, true);
    assert.equal(conflict.cloudNewer, true);
    assert.equal(conflict.localNewer, false);
    assert.ok(conflict.diffs.some(diff => diff.path === 'gold' && diff.local === 10 && diff.cloud === 25));
});

test('cloud sync merge applies per-field choices', () => {
    const sync = loadCloudSync();
    const local = { gold: 10, hp: 5, nested: { a: 1 }, onlyLocal: true };
    const cloud = { gold: 99, hp: 5, nested: { a: 2 } };
    const merged = sync.mergeSaves(local, cloud, [
        { path: 'gold', choice: 'cloud' },
        { path: 'nested.a', choice: 'local' }
    ]);
    assert.equal(merged.gold, 99);
    assert.equal(merged.hp, 5);
    assert.equal(merged.nested.a, 1);
    assert.equal(merged.onlyLocal, true);
    assert.equal(local.gold, 10);
});

function loadMigration() {
    const source = fs.readFileSync(path.join(root, 'js/save-progression.js'), 'utf8');
    const match = source.match(/function migrateV116ToV120[\s\S]*?\r?\n\}\r?\n/);
    assert.ok(match, 'migrateV116ToV120 must exist in save-progression.js');
    const sandbox = {
        window: { t: value => value, getDeviceId: () => 'test-device-id' },
        showNotification() {},
        console
    };
    vm.runInNewContext(match[0] + '\nthis.__migrate = migrateV116ToV120;', sandbox);
    return sandbox.__migrate;
}

test('V1.1.6 saves migrate to V1.2.0 without losing progression fields', () => {
    const migrate = loadMigration();
    const original = { saveVersion: 12, gold: 123, ownedSkins: ['default', 'cyan'] };
    const migrated = migrate(original);
    assert.equal(migrated.saveVersion, 13);
    assert.equal(migrated.gold, 123);
    assert.deepEqual(migrated.ownedSkins, ['default', 'cyan']);
    assert.equal(migrated.migratedFromV116, true);
    assert.equal(migrated.deviceId, 'test-device-id');
    assert.equal(migrated.cloudSyncMetadata.syncEnabled, false);
    assert.equal(migrated.cloudSyncMetadata.pendingUpload, false);
    assert.equal(original.saveVersion, 12);
});

test('V1.2.0 saves are not migrated again', () => {
    const migrate = loadMigration();
    const current = { saveVersion: 13, gold: 7 };
    assert.equal(migrate(current), current);
});

test('cloud schema grants history inserts and own-account deletion', () => {
    const schema = fs.readFileSync(path.join(root, 'supabase-schema.sql'), 'utf8');
    assert.match(schema, /Players can insert their own history/);
    assert.match(schema, /function public\.delete_own_account\(\)/);
    assert.match(schema, /grant execute on function public\.delete_own_account\(\) to authenticated/);
    assert.match(schema, /add column if not exists device_id text/i);
    assert.match(schema, /add column if not exists save_version int/i);
    assert.match(schema, /save_version int not null default 13/);
});

test('auth forms use unique field ids', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    for (const id of ['cloud-email', 'cloud-password', 'cf-signup-email', 'cf-signup-password', 'cf-reset-email', 'cf-link-email', 'cf-link-password']) {
        assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, `duplicate id ${id}`);
    }
});

test('offline sync is stored as a serializable queued operation and resumes later', async () => {
    const offline = loadCloudSyncHarness({ online: false });
    offline.sync.scheduleSync();
    const serializedQueue = offline.store.get('dungeonsSyncQueue');
    assert.ok(serializedQueue);
    assert.equal(JSON.parse(serializedQueue)[0].type, 'sync');
    assert.equal(offline.sync.getStatus().queueLength, 1);

    let upsertCount = 0;
    const client = {
        auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
        from() {
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle: async () => ({ data: null, error: null }),
                upsert: async () => { upsertCount++; return { error: null }; },
                insert: async () => ({ error: null })
            };
        }
    };
    const online = loadCloudSyncHarness({
        online: true,
        storedQueue: serializedQueue,
        client,
        localSave: { saveVersion: 13, gold: 10, savedAt: new Date().toISOString() }
    });
    await online.sync.retryFailedOps();
    assert.equal(upsertCount, 1);
    assert.equal(online.sync.getStatus().queueLength, 0);
});

test('cloud sync reports a Supabase upsert error instead of success', async () => {
    const client = {
        auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
        from() {
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle: async () => ({ data: null, error: null }),
                upsert: async () => ({ error: new Error('permission denied') }),
                insert: async () => ({ error: null })
            };
        }
    };
    const harness = loadCloudSyncHarness({
        client,
        localSave: { saveVersion: 13, gold: 10, savedAt: new Date().toISOString() }
    });

    await assert.rejects(harness.sync.syncNow(), /permission denied/);
    assert.equal(harness.sync.getStatus().status, 'error');
    assert.equal(harness.notifications.includes('Synchronisation terminée'), false);
});

test('signup and guest linking reject passwords shorter than eight characters', async () => {
    const status = { textContent: '' };
    const values = {
        'cloud-email': '',
        'cloud-password': '',
        'cf-signup-email': 'player@example.test',
        'cf-signup-password': '1234567',
        'cf-link-email': '',
        'cf-link-password': ''
    };
    const inputs = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, {
        value,
        closest: () => ({ classList: { contains: () => false } })
    }]));
    let clientRequested = false;
    const window = {
        t: value => value,
        DUNGEONS_SUPABASE_CONFIG: { url: 'https://test.supabase.co', anonKey: 'a'.repeat(30) },
        getSupabaseClient: async () => { clientRequested = true; throw new Error('unexpected client request'); }
    };
    const document = {
        readyState: 'loading',
        addEventListener() {},
        getElementById: id => id === 'cloud-save-status' ? status : inputs[id] || null
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'js/cloud-save.js'), 'utf8'), {
        window,
        document,
        console: { error() {}, warn() {} },
        showNotification() {}
    });

    await window.cloudSignUp();
    assert.match(status.textContent, /au moins 8 caractères/);
    assert.equal(clientRequested, false);
});
