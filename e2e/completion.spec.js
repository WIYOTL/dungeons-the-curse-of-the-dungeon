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
