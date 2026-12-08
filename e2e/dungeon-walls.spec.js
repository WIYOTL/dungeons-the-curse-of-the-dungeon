const { test, expect } = require('@playwright/test');

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('dungeonsTutorialSeen', 'true');
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
});

test('every level adds dungeon walls without blocking level, secret, or enemy paths', async ({ page }) => {
    const levelAudit = await page.evaluate(() => {
        activeChallenge = null;
        const originalRandom = Math.random;
        const seeds = [1, 0x5eed, 0xc0ffee];
        const results = [];
        try {
            for (const seed of seeds) {
                let randomState = seed;
                Math.random = () => {
                    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
                    return randomState / 0x100000000;
                };
                for (let worldIndex = 0; worldIndex < worldsData.length; worldIndex++) {
                    for (let levelIndex = 0; levelIndex < worldsData[worldIndex].levels.length; levelIndex++) {
                        const definition = worldsData[worldIndex].levels[levelIndex];
                        if (!loadLevel(worldIndex, levelIndex)) {
                            results.push({ seed, level: definition.id, loaded: false });
                            continue;
                        }
                        const secretRoom = getSecretRoomForLevel(worldIndex, levelIndex);
                        const secretEntrance = secretRoom && getSecretRoomEntrancePoint(secretRoom);
                        const addedWalls = walls.filter(wall => wall.kind === 'masonry');
                        const wallsWithMasonry = walls;
                        walls = walls.filter(wall => wall.kind !== 'masonry');
                        const secretReachableWithoutMasonry = !secretEntrance || hasWalkablePath(
                            { x: player.x, y: player.y },
                            secretEntrance
                        );
                        walls = wallsWithMasonry;
                        results.push({
                            seed,
                            level: definition.id,
                            loaded: true,
                            addedWalls: addedWalls.length,
                            enemyCount: enemies.length,
                            expectedEnemyCount: Math.min(12, definition.enemyCount),
                            enemiesReachable: enemies.every(enemy => {
                                const field = getEnemyNavigationField(enemy.radius);
                                const cell = findEnemyNavigationCell(field, enemy.x, enemy.y);
                                return cell >= 0 && field.nextCell[cell] >= 0;
                            }),
                            secretAccessPreserved: !secretReachableWithoutMasonry || !secretEntrance || hasWalkablePath(
                                { x: player.x, y: player.y },
                                secretEntrance
                            )
                        });
                    }
                }
            }
        } finally {
            Math.random = originalRandom;
        }
        return results;
    });

    expect(levelAudit).toHaveLength(21 * 3);
    for (const result of levelAudit) {
        const context = `${result.level} (seed ${result.seed})`;
        expect(result, context).toMatchObject({ loaded: true });
        expect(result.addedWalls, context).toBeGreaterThanOrEqual(3);
        expect(result.enemyCount, context).toBe(result.expectedEnemyCount);
        expect(result.enemiesReachable, context).toBe(true);
        expect(result.secretAccessPreserved, context).toBe(true);
    }
});

test('each added wall blocks player and enemy movement', async ({ page }) => {
    const collisionResults = await page.evaluate(() => {
        const results = [];
        for (let worldIndex = 0; worldIndex < worldsData.length; worldIndex++) {
            for (let levelIndex = 0; levelIndex < worldsData[worldIndex].levels.length; levelIndex++) {
                if (!loadLevel(worldIndex, levelIndex)) continue;
                for (const wall of walls.filter(candidate => candidate.kind === 'masonry')) {
                    const checkEntity = radius => {
                        const entity = {
                            x: wall.x - radius - 4,
                            y: wall.y + wall.h / 2,
                            radius
                        };
                        moveCircleWithCollision(entity, radius + 16, 0);
                        return entity.x + radius <= wall.x;
                    };
                    results.push({
                        level: worldsData[worldIndex].levels[levelIndex].id,
                        playerBlocked: checkEntity(player.radius),
                        enemyBlocked: checkEntity(16)
                    });
                }
            }
        }
        return results;
    });

    expect(collisionResults.length).toBeGreaterThanOrEqual(21 * 3);
    for (const result of collisionResults) {
        expect(result.playerBlocked, result.level).toBe(true);
        expect(result.enemyBlocked, result.level).toBe(true);
    }
});
