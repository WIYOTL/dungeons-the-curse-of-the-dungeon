const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('dungeonsTutorialSeen', 'true');
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
});

test('campaign completion recorder adds unique build and difficulty entries', async ({ page }) => {
    await page.evaluate(() => {
        completedBuilds = [];
        completedDifficulties = [];
        defeatedBosses = [0, 1, 2];

        const builds = Object.keys(BUILD_DEFINITIONS);
        const difficulties = Object.keys(DIFFICULTY_MODES);
        builds.forEach((build, index) => {
            selectedBuild = build;
            difficultyMode = difficulties[index];
            recordCompletedCampaignRun();
        });
        difficulties.forEach(difficulty => {
            selectedBuild = builds[0];
            difficultyMode = difficulty;
            recordCompletedCampaignRun();
        });
    });

    await expect.poll(() => page.evaluate(() => completedBuilds.length)).toBe(4);
    await expect.poll(() => page.evaluate(() => completedDifficulties.length)).toBe(4);
});

test('a campaign victory records and persists its build and difficulty after prior boss defeats', async ({ page }) => {
    await page.evaluate(async () => {
        completedBuilds = [];
        completedDifficulties = [];
        defeatedBosses = [0, 1, 2];
        selectedBuild = 'duelist';
        difficultyMode = 'hell';
        currentWorldIndex = worldsData.length - 1;
        currentLevelIndex = worldsData[currentWorldIndex].levels.length - 1;
        enemies = [];
        exitDoor = { x: player.x - 10, y: player.y - 10, w: 20, h: 20, open: true };
        gameState = 'PLAYING';

        update(1);
        if (gameState !== 'CREDITS') throw new Error('The campaign victory path did not complete');
        if (!await saveGameAndWait(true)) throw new Error('The victory progression was not saved');
    });

    await expect.poll(() => page.evaluate(() => ({
        builds: completedBuilds,
        difficulties: completedDifficulties
    }))).toEqual({ builds: ['duelist'], difficulties: ['hell'] });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => ({
        builds: completedBuilds,
        difficulties: completedDifficulties
    }))).toEqual({ builds: ['duelist'], difficulties: ['hell'] });
});

test('maxing stats with every build contributes the complete share and survives reload', async ({ page }) => {
    const result = await page.evaluate(async () => {
        const originalSaveGame = saveGame;
        saveGame = () => true;
        player.gold = 1_000_000_000;

        const buildIds = Object.keys(BUILD_DEFINITIONS);
        const purchaseUntilMax = (readValue, maximum, purchase, statName) => {
            let attempts = 0;
            while (readValue() < maximum - 1e-9 && attempts < 50) {
                const previousValue = readValue();
                purchase();
                if (readValue() <= previousValue) {
                    throw new Error(`${statName} did not increase while purchasing an upgrade`);
                }
                attempts++;
            }
            if (readValue() < maximum - 1e-9) {
                throw new Error(`${statName} did not reach its maximum`);
            }
        };

        try {
            buildIds.forEach(buildId => {
                setBuild(buildId);
                purchaseUntilMax(() => player.maxHp, MAX_PLAYER_HP, buyHealthUpgrade, `${buildId} HP`);
                purchaseUntilMax(() => player.speed, MAX_PLAYER_SPEED, buySpeedUpgrade, `${buildId} speed`);
                purchaseUntilMax(() => player.defense, MAX_PLAYER_DEFENSE, buyDefenseUpgrade, `${buildId} defense`);
                purchaseUntilMax(
                    () => player.attackDamage,
                    MAX_PLAYER_ATTACK_DAMAGE,
                    buyAttackUpgrade,
                    `${buildId} damage`
                );
            });

            const recordedStats = Object.fromEntries(buildIds.map(buildId => [
                buildId,
                ['hp', 'speed', 'defense', 'damage'].every(stat => buildMaxedStats[buildId]?.[stat] === true)
            ]));
            const percentWithMaxedStats = getGameCompletionPercent();
            const persistedStats = JSON.parse(JSON.stringify(buildMaxedStats));
            buildMaxedStats = {};
            const percentWithoutMaxedStats = getGameCompletionPercent();
            buildMaxedStats = persistedStats;

            saveGame = originalSaveGame;
            if (!await saveGameAndWait(true)) throw new Error('Maxed build stats were not saved');
            return {
                recordedStats,
                maxedStatsCompletionShare: percentWithMaxedStats - percentWithoutMaxedStats
            };
        } finally {
            saveGame = originalSaveGame;
        }
    });

    expect(result.recordedStats).toEqual({
        vanguard: true,
        duelist: true,
        ranger: true,
        paladin: true
    });
    expect(result.maxedStatsCompletionShare).toBe(13);

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => Object.fromEntries(
        Object.keys(BUILD_DEFINITIONS).map(buildId => [
            buildId,
            ['hp', 'speed', 'defense', 'damage'].every(stat => buildMaxedStats[buildId]?.[stat] === true)
        ])
    ))).toEqual({
        vanguard: true,
        duelist: true,
        ranger: true,
        paladin: true
    });
});

test('legacy saves infer maxed stats for builds supported by their saved upgrades', async ({ page }) => {
    await page.evaluate(async () => {
        const originalSaveGame = saveGame;
        saveGame = () => true;
        player.gold = 1_000_000_000;
        const purchaseUntilMax = (readValue, maximum, purchase, statName) => {
            let attempts = 0;
            while (readValue() < maximum - 1e-9 && attempts < 50) {
                const previousValue = readValue();
                purchase();
                if (readValue() <= previousValue) {
                    throw new Error(`${statName} did not increase while purchasing an upgrade`);
                }
                attempts++;
            }
            if (readValue() < maximum - 1e-9) throw new Error(`${statName} did not reach its maximum`);
        };

        try {
            for (const buildId of Object.keys(BUILD_DEFINITIONS)) {
                setBuild(buildId);
                purchaseUntilMax(() => player.maxHp, MAX_PLAYER_HP, buyHealthUpgrade, `${buildId} HP`);
                purchaseUntilMax(() => player.speed, MAX_PLAYER_SPEED, buySpeedUpgrade, `${buildId} speed`);
                purchaseUntilMax(() => player.defense, MAX_PLAYER_DEFENSE, buyDefenseUpgrade, `${buildId} defense`);
                purchaseUntilMax(
                    () => player.attackDamage,
                    MAX_PLAYER_ATTACK_DAMAGE,
                    buyAttackUpgrade,
                    `${buildId} damage`
                );
            }

            const legacySave = buildSaveData();
            delete legacySave.buildMaxedStats;
            if (!await persistSaveRecord('dungeonsSave', JSON.stringify(legacySave), { force: true })) {
                throw new Error('Could not persist the legacy save fixture');
            }
        } finally {
            saveGame = originalSaveGame;
        }
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => Object.fromEntries(
        Object.keys(BUILD_DEFINITIONS).map(buildId => [
            buildId,
            ['hp', 'speed', 'defense', 'damage'].every(stat => buildMaxedStats[buildId]?.[stat] === true)
        ])
    ))).toEqual({
        vanguard: true,
        duelist: true,
        ranger: true,
        paladin: true
    });
});

test('partially tracked saves reconcile all maxed builds on desktop and mobile', async ({ page }) => {
    await page.evaluate(async () => {
        const save = buildSaveData();
        save.selectedBuild = 'duelist';
        save.buildModifiers = {
            hp: BUILD_DEFINITIONS.duelist.hp,
            defense: BUILD_DEFINITIONS.duelist.defense,
            damage: BUILD_DEFINITIONS.duelist.damage,
            speed: BUILD_DEFINITIONS.duelist.speed,
            dashSpeed: BUILD_DEFINITIONS.duelist.dashSpeed
        };
        save.shopUpgrades = { health: 200, defense: 0.65, damage: 80, speed: 4.5 };
        save.maxHp = 300;
        save.hp = 300;
        save.defense = MAX_PLAYER_DEFENSE;
        save.attackDamage = MAX_PLAYER_ATTACK_DAMAGE;
        save.speed = MAX_PLAYER_SPEED;
        save.buildMaxedStats = {
            vanguard: { hp: true },
            duelist: { hp: true, speed: true }
        };
        if (!await persistSaveRecord('dungeonsSave', JSON.stringify(save), { force: true })) {
            throw new Error('Could not persist the partially tracked save fixture');
        }
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    const readMastery = () => page.evaluate(() => Object.fromEntries(
        Object.keys(BUILD_DEFINITIONS).map(buildId => [
            buildId,
            ['hp', 'speed', 'defense', 'damage'].every(stat => buildMaxedStats[buildId]?.[stat] === true)
        ])
    ));
    const expectedMastery = {
        vanguard: true,
        duelist: true,
        ranger: true,
        paladin: true
    };
    await expect.poll(readMastery).toEqual(expectedMastery);
    expect(await page.evaluate(() => getGameCompletionPercent())).toBe(13);
    await page.evaluate(async () => {
        if (!await saveGameAndWait(true)) throw new Error('Reconciled build mastery was not saved');
    });
    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(readMastery).toEqual(expectedMastery);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(readMastery).toEqual(expectedMastery);
});

test('legacy saves do not receive maxed build credit when their upgrades are below the caps', async ({ page }) => {
    await page.evaluate(async () => {
        const legacySave = buildSaveData();
        delete legacySave.buildMaxedStats;
        if (!await persistSaveRecord('dungeonsSave', JSON.stringify(legacySave), { force: true })) {
            throw new Error('Could not persist the legacy save fixture');
        }
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    expect(await page.evaluate(() => Object.values(buildMaxedStats).some(stats =>
        ['hp', 'speed', 'defense', 'damage'].some(stat => stats?.[stat] === true)
    ))).toBe(false);
});

test('complete save data reaches 100 percent on desktop and mobile layouts', async ({ page }) => {
    const completeAllProgress = () => {
        const levelIds = worldsData.flatMap(world => world.levels.map(level => level.id));
        completedLevelIds = [...levelIds];
        completedLevels = worldsData.flatMap((world, worldIndex) =>
            world.levels.map((level, levelIndex) => `${worldIndex}-${levelIndex}`)
        );
        secondaryMissionProgress = Object.fromEntries(secondaryMissionDefinitions.map(mission => [
            mission.id,
            { current: mission.target, target: mission.target, completed: true }
        ]));
        discoveredSecretRooms = secretRoomDefinitions.map(room => room.id);
        bestiary = Object.fromEntries(Object.keys(BESTIARY_DEFINITIONS).map(type => [type, 1]));
        phase3Stats.dailyWins = 1;
        phase3Stats.bossRushWins = 1;
        endlessModeState.bestClearedWave = 50;
        optionalChallengeLevelProgress = Object.fromEntries(
            OPTIONAL_CHALLENGE_IDS.map(id => [id, [...levelIds]])
        );
        completedBuilds = Object.keys(BUILD_DEFINITIONS);
        completedDifficulties = Object.keys(DIFFICULTY_MODES);
        buildMaxedStats = Object.fromEntries(Object.keys(BUILD_DEFINITIONS).map(id => [
            id,
            { hp: true, speed: true, defense: true, damage: true }
        ]));
        leversActivated = 10;
        activatedLeverKeys = [];
        updateGameCompletionDisplay();
        return getGameCompletionPercent();
    };

    expect(await page.evaluate(completeAllProgress)).toBe(100);
    await expect(page.locator('#game-completion-percent')).toHaveText('100%');

    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(completeAllProgress)).toBe(100);
    await expect(page.locator('#game-completion-percent')).toHaveText('100%');
});

test('mastery maxed on a single build credits every build in the completion share', async ({ page }) => {
    const completeAllProgressOnVanguardOnly = () => {
        const levelIds = worldsData.flatMap(world => world.levels.map(level => level.id));
        completedLevelIds = [...levelIds];
        completedLevels = worldsData.flatMap((world, worldIndex) =>
            world.levels.map((level, levelIndex) => `${worldIndex}-${levelIndex}`)
        );
        secondaryMissionProgress = Object.fromEntries(secondaryMissionDefinitions.map(mission => [
            mission.id,
            { current: mission.target, target: mission.target, completed: true }
        ]));
        discoveredSecretRooms = secretRoomDefinitions.map(room => room.id);
        bestiary = Object.fromEntries(Object.keys(BESTIARY_DEFINITIONS).map(type => [type, 1]));
        phase3Stats.dailyWins = 1;
        phase3Stats.bossRushWins = 1;
        endlessModeState.bestClearedWave = 50;
        optionalChallengeLevelProgress = Object.fromEntries(
            OPTIONAL_CHALLENGE_IDS.map(id => [id, [...levelIds]])
        );
        completedBuilds = Object.keys(BUILD_DEFINITIONS);
        completedDifficulties = Object.keys(DIFFICULTY_MODES);
        // Shop bonuses are shared across builds, so stats were only ever maxed
        // while the cheapest build (Vanguard) was active.
        buildMaxedStats = {
            vanguard: { hp: true, speed: true, defense: true, damage: true }
        };
        leversActivated = 10;
        activatedLeverKeys = [];
        updateGameCompletionDisplay();
        return getGameCompletionPercent();
    };

    expect(await page.evaluate(completeAllProgressOnVanguardOnly)).toBe(100);
    await expect(page.locator('#game-completion-percent')).toHaveText('100%');

    // Persisted variant: shop upgrades bought up to the active build's caps
    // (Vanguard) cannot be reconciled into the other builds, yet the save
    // must still display 100 percent after a reload.
    await page.evaluate(async () => {
        const levelIds = worldsData.flatMap(world => world.levels.map(level => level.id));
        completedLevelIds = [...levelIds];
        completedLevels = worldsData.flatMap((world, worldIndex) =>
            world.levels.map((level, levelIndex) => `${worldIndex}-${levelIndex}`)
        );
        secondaryMissionProgress = Object.fromEntries(secondaryMissionDefinitions.map(mission => [
            mission.id,
            { current: mission.target, target: mission.target, completed: true }
        ]));
        discoveredSecretRooms = secretRoomDefinitions.map(room => room.id);
        bestiary = Object.fromEntries(Object.keys(BESTIARY_DEFINITIONS).map(type => [type, 1]));
        phase3Stats.dailyWins = 1;
        phase3Stats.bossRushWins = 1;
        endlessModeState.bestWave = 50;
        endlessModeState.bestClearedWave = 50;
        optionalChallengeLevelProgress = Object.fromEntries(
            OPTIONAL_CHALLENGE_IDS.map(id => [id, [...levelIds]])
        );
        completedBuilds = Object.keys(BUILD_DEFINITIONS);
        completedDifficulties = Object.keys(DIFFICULTY_MODES);
        // The collector mission is recomputed from purchasedProducts on load
        // and the boss mission from defeatedBosses.
        defeatedBosses = [0, 1, 2];
        purchasedProducts = Object.fromEntries(COLLECTIBLE_PRODUCT_IDS.map(id => [id, true]));
        buildMaxedStats = {
            vanguard: { hp: true, speed: true, defense: true, damage: true }
        };
        leversActivated = 10;
        activatedLeverKeys = [];

        const originalSaveGame = saveGame;
        saveGame = () => true;
        player.gold = 1_000_000_000;
        const purchaseUntilMax = (readValue, maximum, purchase, statName) => {
            let attempts = 0;
            while (readValue() < maximum - 1e-9 && attempts < 50) {
                const previousValue = readValue();
                purchase();
                if (readValue() <= previousValue) throw new Error(`${statName} did not increase`);
                attempts++;
            }
            if (readValue() < maximum - 1e-9) throw new Error(`${statName} did not reach its maximum`);
        };

        try {
            // Stats were maxed while Vanguard was active; the shared shop
            // bonuses are below the caps of the three other builds.
            setBuild('vanguard');
            purchaseUntilMax(() => player.maxHp, MAX_PLAYER_HP, buyHealthUpgrade, 'vanguard HP');
            purchaseUntilMax(() => player.speed, MAX_PLAYER_SPEED, buySpeedUpgrade, 'vanguard speed');
            purchaseUntilMax(() => player.defense, MAX_PLAYER_DEFENSE, buyDefenseUpgrade, 'vanguard defense');
            purchaseUntilMax(
                () => player.attackDamage,
                MAX_PLAYER_ATTACK_DAMAGE,
                buyAttackUpgrade,
                'vanguard damage'
            );
            buildMaxedStats = {
                vanguard: { hp: true, speed: true, defense: true, damage: true }
            };

            const save = buildSaveData();
            save.buildMaxedStats = {
                vanguard: { hp: true, speed: true, defense: true, damage: true }
            };
            if (!await persistSaveRecord('dungeonsSave', JSON.stringify(save), { force: true })) {
                throw new Error('Could not persist the single-build mastery save fixture');
            }
        } finally {
            saveGame = originalSaveGame;
        }
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => getGameCompletionPercent())).toBe(100);
    await expect(page.locator('#game-completion-percent')).toHaveText('100%');

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => getGameCompletionPercent())).toBe(100);
    await expect(page.locator('#game-completion-percent')).toHaveText('100%');
});
