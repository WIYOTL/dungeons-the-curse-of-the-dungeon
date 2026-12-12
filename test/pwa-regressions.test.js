const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const pwaSource = fs.readFileSync(path.join(root, 'js/pwa.js'), 'utf8');
const serviceWorkerSource = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8');

test('application version is consistent across package, page, and game markers', () => {
    const version = require(path.join(root, 'package.json')).version;
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const runtime = fs.readFileSync(path.join(root, 'js/game-runtime.js'), 'utf8');
    const progression = fs.readFileSync(path.join(root, 'js/save-progression.js'), 'utf8');
    const frenchReadme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const englishReadme = fs.readFileSync(path.join(root, 'README_en.md'), 'utf8');
    const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');

    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(lock.version, version);
    assert.equal(lock.packages[''].version, version);
    assert.match(html, new RegExp(`V${version}`, 'g'));
    assert.match(runtime, new RegExp(`__DUNGEONS_BUILD = 'V${version}'`));
    assert.match(progression, new RegExp(`__DUNGEONS_SAVE_BUILD = 'V${version}'`));
    assert.match(frenchReadme, new RegExp(`V${version}`));
    assert.match(englishReadme, new RegExp(`V${version}`));
    assert.match(changelog, new RegExp(`## V${version}`));
    assert.doesNotMatch(html, /(?:V|Ver\.\s*)1\.1\.[45]/);
});

async function createPwaPage(initialController) {
    const listeners = {};
    let reloadCount = 0;
    let registrationOptions;
    const serviceWorker = {
        controller: initialController,
        addEventListener(type, callback) {
            listeners[type] = callback;
        },
        register: async (_url, options) => {
            registrationOptions = options;
            return { update: async () => {} };
        }
    };
    const window = {
        addEventListener(type, callback) {
            listeners[type] = callback;
        },
        t: value => value
    };
    const location = {
        protocol: 'https:',
        reload() {
            reloadCount++;
        }
    };
    vm.runInNewContext(pwaSource, {
        URL,
        document: { baseURI: 'https://example.test/game/' },
        location,
        navigator: { serviceWorker },
        window,
        console
    });
    listeners.load();
    await new Promise(resolve => setImmediate(resolve));
    return {
        serviceWorker,
        controllerChanged: () => listeners.controllerchange(),
        get reloadCount() {
            return reloadCount;
        },
        get registrationOptions() {
            return registrationOptions;
        }
    };
}

test('service worker updates reload once per page and later updates are not suppressed', async () => {
    const firstPage = await createPwaPage({ scriptURL: 'service-worker-v1.js' });
    firstPage.serviceWorker.controller = { scriptURL: 'service-worker-v2.js' };
    firstPage.controllerChanged();
    firstPage.controllerChanged();
    assert.equal(firstPage.reloadCount, 1);
    assert.equal(firstPage.registrationOptions.updateViaCache, 'none');

    const reloadedPage = await createPwaPage({ scriptURL: 'service-worker-v2.js' });
    reloadedPage.serviceWorker.controller = { scriptURL: 'service-worker-v3.js' };
    reloadedPage.controllerChanged();
    assert.equal(reloadedPage.reloadCount, 1);
});

test('initial service worker control does not trigger a reload', async () => {
    const page = await createPwaPage(null);
    page.serviceWorker.controller = { scriptURL: 'service-worker-v1.js' };
    page.controllerChanged();
    assert.equal(page.reloadCount, 0);
});

test('service worker updates reload after the initial control change on the same page', async () => {
    const page = await createPwaPage(null);
    page.serviceWorker.controller = { scriptURL: 'service-worker-v1.js' };
    page.controllerChanged();
    assert.equal(page.reloadCount, 0);

    page.serviceWorker.controller = { scriptURL: 'service-worker-v2.js' };
    page.controllerChanged();
    assert.equal(page.reloadCount, 1);
});

test('service worker activation only deletes stale Dungeons caches', async () => {
    const listeners = {};
    const deleted = [];
    let activationPromise;
    const self = {
        location: { href: 'https://example.test/game/service-worker.js' },
        clients: { claim: async () => {} },
        addEventListener(type, callback) {
            listeners[type] = callback;
        }
    };
    const caches = {
        keys: async () => [
            'dungeons-shell-v7',
            'dungeons-shell-v8',
            'dungeons-shell-v9',
            'dungeons-shell-v10',
            'other-application-cache',
            'dungeons-unrelated-cache'
        ],
        delete: async key => {
            deleted.push(key);
            return true;
        }
    };
    vm.runInNewContext(serviceWorkerSource, { URL, caches, self, Promise, Response });

    listeners.activate({
        waitUntil(promise) {
            activationPromise = promise;
        }
    });
    await activationPromise;
    assert.deepEqual(deleted, ['dungeons-shell-v7', 'dungeons-shell-v8', 'dungeons-shell-v9', 'dungeons-shell-v10']);
});

test('viewport leaves browser zoom available and gesture blocking is limited to gameplay', () => {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const viewport = html.match(/<meta name="viewport" content="([^"]+)"/)?.[1] || '';
    assert.match(viewport, /width=device-width/);
    assert.doesNotMatch(viewport, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?/i);

    const runtime = fs.readFileSync(path.join(root, 'js/game-runtime.js'), 'utf8');
    assert.match(runtime, /const blockGameGestures = event => \{\s*if \(isGamePlaying\(\)\) event\.preventDefault\(\);/);
    assert.match(runtime, /if \(isGamePlaying\(\) && event\.touches\.length > 1\) event\.preventDefault\(\);/);
});
