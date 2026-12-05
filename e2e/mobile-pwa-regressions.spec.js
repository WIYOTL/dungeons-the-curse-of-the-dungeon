const { test, expect } = require('@playwright/test');

test.use({
    hasTouch: true,
    viewport: { width: 390, height: 844 }
});

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem('dungeonsTutorialSeen', 'true');
    });
    await page.goto('/');
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect(page.locator('#app-loading-screen')).toHaveCount(0, { timeout: 10_000 });
});

test('browser zoom remains available in menus while gameplay gestures are prevented', async ({ page }) => {
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
    expect(viewport).not.toMatch(/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\.0)?/i);

    const menuGesturesPrevented = await page.evaluate(() => {
        const gesture = new Event('gesturestart', { cancelable: true });
        document.dispatchEvent(gesture);
        const pinch = new Event('touchstart', { cancelable: true });
        Object.defineProperty(pinch, 'touches', { value: [{}, {}] });
        document.dispatchEvent(pinch);
        return [gesture.defaultPrevented, pinch.defaultPrevented];
    });
    expect(menuGesturesPrevented).toEqual([false, false]);

    const gameGesturesPrevented = await page.evaluate(() => {
        document.body.classList.add('game-playing');
        const gesture = new Event('gesturestart', { cancelable: true });
        document.dispatchEvent(gesture);
        const pinch = new Event('touchstart', { cancelable: true });
        Object.defineProperty(pinch, 'touches', { value: [{}, {}] });
        document.dispatchEvent(pinch);
        lastGameTouchEndTime = performance.now() - 100;
        const doubleTap = new Event('touchend', { cancelable: true });
        document.dispatchEvent(doubleTap);
        return [gesture.defaultPrevented, pinch.defaultPrevented, doubleTap.defaultPrevented];
    });
    expect(gameGesturesPrevented).toEqual([true, true, true]);
});

test('a brief mobile interaction tap activates and immediately persists a lever', async ({ page }) => {
    await page.evaluate(() => document.body.classList.add('mobile-touch-enabled'));
    await page.getByRole('button', { name: /NOUVELLE PARTIE/ }).click();
    await page.locator('#newgame-confirm-screen').getByRole('button', { name: 'OUI' }).click();
    await page.locator('#world-select-container .btn-level').first().click();
    await expect(page.locator('#world-display')).toContainText('Monde 1');

    await page.evaluate(() => {
        const lever = levelElements.find(element => element.type === 'lever');
        lever.x = player.x;
        lever.y = player.y;
    });
    const actionButton = page.locator('.touch-controls [data-touch-key="e"]');
    const box = await actionButton.boundingBox();
    expect(box).not.toBeNull();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);

    await expect.poll(async () => page.evaluate(() => {
        const save = JSON.parse(localStorage.getItem('dungeonsSave'));
        return {
            activated: levelElements.some(element => element.type === 'lever' && element.activated),
            keys: save?.activatedLeverKeys
        };
    })).toEqual({
        activated: true,
        keys: ['w0-l0']
    });

    await page.reload();
    await page.waitForFunction(() => window.__dungeonsEngineReady === true);
    await expect.poll(() => page.evaluate(() => getUniqueLeversActivated())).toBe(1);
});
