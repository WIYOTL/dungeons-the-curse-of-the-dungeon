const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('dungeonsTutorialSeen', 'true');
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
});

async function startFirstLevel(page) {
    await page.getByRole('button', { name: /NOUVELLE PARTIE/ }).click();
    await page.locator('#newgame-confirm-screen').getByRole('button', { name: 'OUI' }).click();
    await page.locator('#world-select-container .btn-level').first().click();
    await expect(page.locator('#world-display')).toContainText('Monde 1');
}

async function readIndexedDbSave(page, key = 'dungeonsSave') {
    return page.evaluate(recordKey => new Promise((resolve, reject) => {
        const request = indexedDB.open('dungeons-save-fallback', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const get = database.transaction('records', 'readonly')
                .objectStore('records').get(recordKey);
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
                database.close();
                resolve(get.result?.data || null);
            };
        };
    }), key);
}

test('buying a skin deducts gold and survives a reload', async ({ page }) => {
    await startFirstLevel(page);
    await page.evaluate(() => {
        player.gold = 100;
        saveGame(true);
    });
    await page.keyboard.press('p');
    await page.locator('#pause-screen').getByRole('button', { name: /BOUTIQUE/ }).click();
    await page.evaluate(() => {
        player.gold = 100;
        saveGame(true);
        updateShopGold();
    });

    await page.locator('#shop-screen [data-product-id="skin-red"]').click();

    await expect(page.locator('#shop-gold-display')).toHaveText('40');
    await expect.poll(async () => page.evaluate(() => {
        const save = JSON.parse(localStorage.getItem('dungeonsSave'));
        return save.ownedSkins.includes('red') && save.skin === 'red' && save.gold === 40;
    })).toBe(true);

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator('#menu-gold')).toHaveText('40');
});

test('a saved slot restores the stored player progress', async ({ page }) => {
    await startFirstLevel(page);
    await page.evaluate(() => {
        player.gold = 173;
        saveGame(true);
    });
    await page.keyboard.press('p');
    await page.locator('#pause-screen').getByRole('button', { name: /MENU TITRE/ }).click();
    await page.getByRole('button', { name: 'Ouvrir la progression et les défis' }).click();
    await page.locator('#save-slot-select').selectOption('1');
    await page.getByRole('button', { name: 'ENREGISTRER SLOT' }).click();
    await expect.poll(async () => page.evaluate(() => {
        const save = JSON.parse(localStorage.getItem('dungeonsSaveSlot1'));
        return save && save.gold;
    })).toBe(173);

    await page.evaluate(() => {
        player.gold = 0;
        saveGame(true);
        updateMenuStats();
    });
    await page.getByRole('button', { name: 'CHARGER SLOT' }).click();
    await expect(page.locator('#menu-gold')).toHaveText('173');
});

test('manual game save still works when standalone settings storage fails', async ({ page }) => {
    await page.getByRole('button', { name: /OPTIONS/ }).click();
    await page.evaluate(() => {
        score = 987654;
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === 'dungeonsSettings') {
                throw new DOMException('Quota exceeded', 'QuotaExceededError');
            }
            return originalSetItem.call(this, key, value);
        };
    });

    await page.locator('#options-screen').getByRole('button', { name: 'SAUVEGARDER MAINTENANT' }).click();

    await expect.poll(() => page.evaluate(() => {
        const save = JSON.parse(localStorage.getItem('dungeonsSave'));
        return save && save.score;
    })).toBe(987654);
    await expect(page.locator('#notification-banner')).toContainText('Sauvegarde effectuée');
});

test('main save falls back to IndexedDB when localStorage writes are blocked', async ({ page }) => {
    const blockSaveStorage = () => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (['dungeonsSave', 'dungeonsSettings', 'dungeonsStorageTest'].includes(key)) {
                throw new DOMException('Storage blocked', 'QuotaExceededError');
            }
            return originalSetItem.call(this, key, value);
        };
    };
    await page.addInitScript(blockSaveStorage);
    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await startFirstLevel(page);
    await page.keyboard.press('p');
    await page.locator('#pause-screen').getByRole('button', { name: /MENU TITRE/ }).click();
    await page.getByRole('button', { name: /OPTIONS/ }).click();
    await page.evaluate(() => {
        score = 987654;
    });

    await page.locator('#options-screen').getByRole('button', { name: 'SAUVEGARDER MAINTENANT' }).click();

    const fallbackSave = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('dungeons-save-fallback', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const get = database.transaction('records', 'readonly')
                .objectStore('records').get('dungeonsSave');
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
                database.close();
                resolve(get.result?.data || null);
            };
        };
    }));
    expect(JSON.parse(fallbackSave).score).toBe(987654);
    expect(await page.evaluate(() => localStorage.getItem('dungeonsSave'))).toBeNull();

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => score)).toBe(987654);
    await expect.poll(() => page.evaluate(() =>
        secondaryMissionProgress['protect-your-save']?.completed
    )).toBe(true);

    await page.evaluate(() => resetGameData());
    const resetFallbackSave = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('dungeons-save-fallback', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const get = database.transaction('records', 'readonly')
                .objectStore('records').get('dungeonsSave');
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
                database.close();
                resolve(get.result?.data || null);
            };
        };
    }));
    const resetSaveData = JSON.parse(resetFallbackSave);
    expect(resetSaveData.hasSavedProgress).toBe(false);
    expect(resetSaveData.score).toBe(0);
    expect(resetSaveData.secondaryMissionProgress['protect-your-save'].completed).toBe(false);
});

test('startup preserves a newer IndexedDB save schema', async ({ page }) => {
    await startFirstLevel(page);
    const futureSaveVersion = await page.evaluate(() => SAVE_VERSION + 1);
    await page.evaluate(() => {
        score = 765432;
        saveGame(true);
    });
    await page.evaluate(async () => {
        const futureSave = buildSaveData();
        futureSave.saveVersion = SAVE_VERSION + 1;
        futureSave.savedAt = new Date(Date.now() + 60_000).toISOString();
        await new Promise((resolve, reject) => {
            const request = indexedDB.open('dungeons-save-fallback', 1);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const database = request.result;
                const transaction = database.transaction('records', 'readwrite');
                transaction.objectStore('records').put({
                    key: 'dungeonsSave',
                    data: JSON.stringify(futureSave)
                });
                transaction.oncomplete = () => {
                    database.close();
                    resolve();
                };
                transaction.onerror = () => reject(transaction.error);
            };
        });
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    const storedVersion = await page.evaluate(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('dungeons-save-fallback', 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const database = request.result;
            const get = database.transaction('records', 'readonly')
                .objectStore('records').get('dungeonsSave');
            get.onerror = () => reject(get.error);
            get.onsuccess = () => {
                database.close();
                resolve(JSON.parse(get.result.data).saveVersion);
            };
        };
    }));
    expect(storedVersion).toBe(futureSaveVersion);
});

test('pagehide waits for the active save to reach IndexedDB when localStorage is blocked', async ({ page }) => {
    const blockMainSave = () => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === 'dungeonsSave') {
                throw new DOMException('Storage blocked', 'QuotaExceededError');
            }
            return originalSetItem.call(this, key, value);
        };
    };
    await page.addInitScript(blockMainSave);
    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await startFirstLevel(page);
    await page.evaluate(() => {
        score = 321654;
        window.dispatchEvent(new Event('pagehide'));
    });

    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(321654);
});

test('save slots can be saved and loaded through IndexedDB when localStorage is blocked', async ({ page }) => {
    await page.addInitScript(() => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (['dungeonsSave', 'dungeonsSaveSlot1'].includes(key)) {
                throw new DOMException('Storage blocked', 'QuotaExceededError');
            }
            return originalSetItem.call(this, key, value);
        };
    });
    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await startFirstLevel(page);
    await page.evaluate(() => {
        player.gold = 173;
        saveGame(true);
    });
    await page.keyboard.press('p');
    await page.locator('#pause-screen').getByRole('button', { name: /MENU TITRE/ }).click();
    await page.getByRole('button', { name: 'Ouvrir la progression et les défis' }).click();
    await page.locator('#save-slot-select').selectOption('1');
    await page.getByRole('button', { name: 'ENREGISTRER SLOT' }).click();
    await expect.poll(async () => {
        const data = await readIndexedDbSave(page, 'dungeonsSaveSlot1');
        return data ? JSON.parse(data).gold : null;
    }).toBe(173);

    await page.evaluate(() => {
        player.gold = 0;
        updateMenuStats();
    });
    await page.getByRole('button', { name: 'CHARGER SLOT' }).click();
    await expect.poll(() => page.evaluate(() => player.gold)).toBe(173);
});

test('JSON import persists to IndexedDB when localStorage is blocked', async ({ page }) => {
    await page.addInitScript(() => {
        const originalSetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (key === 'dungeonsSave') {
                throw new DOMException('Storage blocked', 'QuotaExceededError');
            }
            return originalSetItem.call(this, key, value);
        };
    });
    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await startFirstLevel(page);
    const saveToImport = await page.evaluate(() => {
        const save = buildSaveData();
        save.gold = 246;
        save.score = 654321;
        return save;
    });
    await page.keyboard.press('p');
    await page.locator('#pause-screen').getByRole('button', { name: /MENU TITRE/ }).click();
    await page.getByRole('button', { name: 'Ouvrir la progression et les défis' }).click();
    const fileChooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'IMPORTER JSON' }).click();
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles({
        name: 'dungeons-save.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(saveToImport))
    });

    await expect(page.locator('#notification-banner')).toContainText('Sauvegarde importée avec succès');
    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(654321);
});

test('simultaneous tabs do not replace a newer persisted save with an older one', async ({ page, context }) => {
    await startFirstLevel(page);
    const secondPage = await context.newPage();
    await secondPage.goto('/');
    await secondPage.waitForFunction(() => window.__dungeonsEngineReady === true);
    const baseTime = Date.now();
    const [firstResult, secondResult] = await Promise.all([
        page.evaluate(timestamp => {
            const save = buildSaveData();
            save.savedAt = new Date(timestamp).toISOString();
            save.score = 111;
            return persistSaveRecord('dungeonsSave', JSON.stringify(save));
        }, baseTime),
        secondPage.evaluate(timestamp => {
            const save = buildSaveData();
            save.savedAt = new Date(timestamp + 1000).toISOString();
            save.score = 222;
            return persistSaveRecord('dungeonsSave', JSON.stringify(save));
        }, baseTime)
    ]);

    expect(firstResult || secondResult).toBe(true);
    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(222);
    await expect.poll(() => page.evaluate(() =>
        JSON.parse(localStorage.getItem('dungeonsSave')).score
    )).toBe(222);
    await secondPage.close();
});

test('same-millisecond saves preserve the higher-sequence save across tabs', async ({ page, context }) => {
    expect(await page.evaluate(() => {
        const first = buildSaveData().saveSequence;
        const second = buildSaveData().saveSequence;
        return Number.isFinite(first) && second > first;
    })).toBe(true);

    const secondPage = await context.newPage();
    await secondPage.goto('/');
    await secondPage.waitForFunction(() => window.__dungeonsEngineReady === true);
    const sameTimestamp = new Date(Date.now() + 60_000).toISOString();
    await Promise.all([
        page.evaluate(async timestamp => {
            const save = buildSaveData();
            save.savedAt = timestamp;
            save.saveSequence = 2;
            save.score = 222;
            await persistSaveRecord('dungeonsSave', JSON.stringify(save));
        }, sameTimestamp),
        secondPage.evaluate(async timestamp => {
            const save = buildSaveData();
            save.savedAt = timestamp;
            save.saveSequence = 1;
            save.score = 111;
            await persistSaveRecord('dungeonsSave', JSON.stringify(save));
        }, sameTimestamp)
    ]);

    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(222);
    await expect.poll(() => page.evaluate(() =>
        JSON.parse(localStorage.getItem('dungeonsSave')).score
    )).toBe(222);

    const tiedWriteSaved = await secondPage.evaluate(async timestamp => {
        const save = buildSaveData();
        save.savedAt = timestamp;
        save.saveSequence = 2;
        save.score = 111;
        return persistSaveRecord('dungeonsSave', JSON.stringify(save));
    }, sameTimestamp);
    expect(tiedWriteSaved).toBe(false);
    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(222);
    await secondPage.close();
});

test('an older future-schema copy does not block a newer valid local save', async ({ page }) => {
    await startFirstLevel(page);
    await page.evaluate(async () => {
        score = 4321;
        if (!await saveGameAndWait(true)) throw new Error('Initial save failed');
        const olderFutureSave = buildSaveData();
        olderFutureSave.saveVersion = SAVE_VERSION + 1;
        olderFutureSave.score = 1111;
        olderFutureSave.savedAt = new Date('2020-01-01T00:00:00.000Z').toISOString();
        await new Promise((resolve, reject) => {
            const request = indexedDB.open('dungeons-save-fallback', 1);
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const database = request.result;
                const transaction = database.transaction('records', 'readwrite');
                transaction.objectStore('records').put({
                    key: 'dungeonsSave',
                    data: JSON.stringify(olderFutureSave)
                });
                transaction.oncomplete = () => {
                    database.close();
                    resolve();
                };
                transaction.onerror = () => reject(transaction.error);
            };
        });
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => score)).toBe(4321);
    await page.evaluate(async () => {
        score = 5678;
        if (!await saveGameAndWait(true)) throw new Error('Updated save failed');
    });
    await expect.poll(async () => {
        const data = await readIndexedDbSave(page);
        return data ? JSON.parse(data).score : null;
    }).toBe(5678);
    const recoveredFutureSave = await readIndexedDbSave(page, `dungeonsSaveFutureRecovery-${Date.parse('2020-01-01T00:00:00.000Z')}`);
    expect(recoveredFutureSave).not.toBeNull();
});

test('a closed IndexedDB connection is reopened on the next save', async ({ page }) => {
    const reopened = await page.evaluate(async () => {
        const firstConnection = await openFallbackSaveDatabase();
        firstConnection.onversionchange(new Event('versionchange'));
        const nextConnection = await openFallbackSaveDatabase();
        const isNewConnection = nextConnection !== firstConnection;
        nextConnection.close();
        return isNewConnection;
    });

    expect(reopened).toBe(true);
});

test('save warns when IndexedDB backup fails but localStorage save succeeds', async ({ page }) => {
    await page.evaluate(async () => {
        fallbackSaveDatabase = null;
        window.indexedDB.open = () => {
            throw new DOMException('IndexedDB blocked', 'SecurityError');
        };
        score = 789123;
        if (!await saveGameAndWait(true)) throw new Error('Local save should still succeed');
    });

    await expect.poll(() => page.evaluate(() => {
        const save = JSON.parse(localStorage.getItem('dungeonsSave'));
        return save && save.score;
    })).toBe(789123);
    await expect(page.locator('#notification-banner')).toContainText('copie de secours n’a pas pu être actualisée');
});

test('JSON export uses the native share sheet when available', async ({ page }) => {
    const sharedFile = await page.evaluate(async () => {
        Object.defineProperty(navigator, 'canShare', {
            configurable: true,
            value: ({ files }) => files.length === 1 && files[0] instanceof File
        });
        Object.defineProperty(navigator, 'share', {
            configurable: true,
            value: async ({ files }) => {
                window.__sharedSaveFile = {
                    name: files[0].name,
                    type: files[0].type,
                    content: await files[0].text()
                };
            }
        });
        await exportSaveJson();
        return window.__sharedSaveFile;
    });

    const fileVersion = Number(sharedFile.name.match(/^dungeons-save-v(\d+)\.json$/)?.[1]);
    expect(fileVersion).toBeGreaterThan(0);
    expect(sharedFile.type).toBe('application/json');
    expect(JSON.parse(sharedFile.content).saveVersion).toBe(fileVersion);
});

test('JSON download fallback keeps its object URL alive after triggering the link', async ({ page }) => {
    const exportState = await page.evaluate(async () => {
        let revoked = false;
        let clicked = false;
        let revokeDelay = 0;
        URL.createObjectURL = () => 'blob:dungeons-save-test';
        URL.revokeObjectURL = () => {
            revoked = true;
        };
        HTMLAnchorElement.prototype.click = function () {
            clicked = this.download === `dungeons-save-v${SAVE_VERSION}.json`;
        };
        window.setTimeout = (callback, delay) => {
            revokeDelay = delay;
            return 1;
        };
        await exportSaveJson();
        return { clicked, revoked, revokeDelay };
    });

    expect(exportState.clicked).toBe(true);
    expect(exportState.revoked).toBe(false);
    expect(exportState.revokeDelay).toBeGreaterThanOrEqual(10_000);
});
