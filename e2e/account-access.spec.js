const { test, expect } = require('@playwright/test');

// Reproduction du bug « COMPTE JOUEUR visible mais inerte » (iPad/iPhone) :
// à la première visite, le tutoriel s'ouvre automatiquement sous le voile du
// chargement ; son voile plein écran (z-index 5000) recouvre le menu et
// interceptait tous les taps — taper le bouton COMPTE JOUEUR ne faisait rien,
// et taper à côté de la carte ne fermait pas le tutoriel.

const VIEWPORTS = [
    { name: 'mobile-portrait', width: 390, height: 844 },
    { name: 'ipad-portrait', width: 768, height: 1024 },
    { name: 'ipad-landscape', width: 1024, height: 768 },
    { name: 'desktop', width: 1280, height: 800 }
];

for (const vp of VIEWPORTS) {
    test(`${vp.name}: a fresh visit can dismiss the auto-tutorial and open the player account`, async ({ page }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));

        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.goto('/');
        await page.waitForFunction(() => window.__DUNGEONS_BUILD, null, { timeout: 15000 });

        // Fin de l'écran de chargement (les jalons avancent via rAF ; filet si
        // l'environnement ne le schedule pas).
        await page.waitForSelector('#app-loading-screen', { state: 'detached', timeout: 30000 })
            .catch(async () => {
                await page.evaluate(() => document.getElementById('app-loading-screen')?.remove());
            });

        // Le tutoriel s'ouvre automatiquement sur une installation neuve.
        await expect(page.locator('#tutorial-dialog')).toBeVisible({ timeout: 10000 });

        // Un tap DIRECT sur COMPTE JOUEUR, à travers le voile, ferme le tutoriel
        // ET ouvre l'écran Compte (le tap est transmis au bouton visé).
        await page.locator('button.title-account-btn').scrollIntoViewIfNeeded();
        const buttonBox = await page.locator('button.title-account-btn').boundingBox();
        await page.mouse.click(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
        await expect(page.locator('#tutorial-dialog')).toBeHidden({ timeout: 5000 });
        const direct = await page.evaluate(() => ({
            gameState,
            account: getComputedStyle(document.getElementById('account-screen')).display,
            tutorialDisplay: getComputedStyle(document.getElementById('tutorial-dialog')).display
        }));
        expect(direct.gameState).toBe('ACCOUNT');
        expect(direct.account).toBe('flex');
        expect(direct.tutorialDisplay).toBe('none');

        // Retour au titre pour vérifier le parcours « tap à côté de la carte ».
        await page.evaluate(() => closeAccountScreen());
        await page.evaluate(() => localStorage.removeItem('dungeonsTutorialSeen'));
        await page.evaluate(() => window.openTutorial());
        await expect(page.locator('#tutorial-dialog')).toBeVisible({ timeout: 5000 });
        await page.locator('#tutorial-dialog').click({ position: { x: 8, y: 8 } });
        await expect(page.locator('#tutorial-dialog')).toBeHidden({ timeout: 5000 });

        // Le bouton COMPTE JOUEUR ouvre maintenant l'écran Compte.
        await page.locator('button.title-account-btn').click();
        const account = await page.evaluate(() => {
            const screen = document.getElementById('account-screen');
            const card = document.querySelector('#account-screen .account-card');
            return {
                gameState,
                display: getComputedStyle(screen).display,
                cardOverflowY: getComputedStyle(card).overflowY,
                cardMaxHeight: getComputedStyle(card).maxHeight
            };
        });
        expect(account.gameState).toBe('ACCOUNT');
        expect(account.display).toBe('flex');
        // Le contenu doit rester atteignable sur un viewport court (iPad paysage…).
        expect(account.cardOverflowY).toBe('auto');
        expect(account.cardMaxHeight).not.toBe('none');
        expect(errors).toEqual([]);
    });
}
