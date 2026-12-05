if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => {
        let hasSeenController = Boolean(navigator.serviceWorker.controller);
        let reloadedForNewSw = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!navigator.serviceWorker.controller || reloadedForNewSw) return;
            if (!hasSeenController) {
                hasSeenController = true;
                return;
            }
            reloadedForNewSw = true;
            location.reload();
        });

        navigator.serviceWorker.register(new URL('./service-worker.js', document.baseURI), {
            scope: './',
            // Le script du service worker ne doit jamais sortir du cache HTTP Safari :
            // un SW périmé sert sinon du JS périmé (compteur de leviers à 0/10 sur iPhone).
            updateViaCache: 'none'
        }).then(registration => {
            // Vérifie immédiatement s'il existe un service worker plus récent côté serveur.
            if (registration.update) registration.update().catch(() => {});
        }).catch(error => console.error(window.t('Installation hors ligne indisponible :'), error));
    });
}
