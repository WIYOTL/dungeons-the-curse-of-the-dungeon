const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('dungeonsTutorialSeen', 'true');
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
});

test('every campaign victory records its build and difficulty after all bosses are already defeated', async ({ page }) => {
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

test('maxing stats with every build contributes the complete maxed-stats share to 100%', async ({ page }) => {
    const result = await page.evaluate(() => {
        const originalSaveGame = saveGame;
        saveGame = () => true;
        player.gold = 1_000_000;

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
            buildMaxedStats = {};
            const percentWithoutMaxedStats = getGameCompletionPercent();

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
