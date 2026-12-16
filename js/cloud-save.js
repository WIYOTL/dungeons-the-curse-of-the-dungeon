(function () {
    let supabaseClientPromise = null;
    let authStateListenerAttached = false;

    function setCloudStatus(message) {
        const status = document.getElementById('cloud-save-status');
        if (status) status.textContent = window.t(message);
    }

    function getCredentials() {
        const config = window.DUNGEONS_SUPABASE_CONFIG;
        if (!config || !/^https:\/\/[^/]+\.supabase\.co\/?$/.test(config.url || '')
            || typeof config.anonKey !== 'string' || config.anonKey.length < 20) {
            throw new Error(window.t('Supabase n\'est pas configuré. Renseignez l\'URL du projet et sa clé anon publique dans js/supabase-config.js.'));
        }
        return config;
    }

    async function getSupabaseClient() {
        const config = getCredentials();
        if (!supabaseClientPromise) {
            supabaseClientPromise = import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm')
                .then(({ createClient }) => createClient(config.url, config.anonKey, {
                    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
                }))
                .catch(error => {
                    supabaseClientPromise = null;
                    throw new Error(window.t('Impossible de charger le client Supabase : ') + error.message);
                });
        }
        return supabaseClientPromise;
    }

    window.getSupabaseClient = getSupabaseClient;

    const CREDENTIAL_PAIRS = [
        ['cloud-email', 'cloud-password'],
        ['cf-signup-email', 'cf-signup-password'],
        ['cf-link-email', 'cf-link-password']
    ];

    function credentialsFromForm() {
        // Passer par l'ancêtre dont l'id se termine par « -screen » : closest() examine
        // d'abord l'élément lui-même, et l'input de connexion a justement l'id
        // cloud-email — l'« écran » détecté était donc l'input, jamais masqué, et les
        // champs de connexion (autofill, échec précédent) écrasaient inscription et
        // liaison invité.
        const readPair = ([emailId, passwordId]) => {
            const emailInput = document.getElementById(emailId);
            const passwordInput = document.getElementById(passwordId);
            const email = emailInput?.value.trim() || '';
            const password = passwordInput?.value || '';
            if (!email || !password) return null;
            return { email, password, screen: emailInput?.closest('[id$="-screen"]') || null };
        };
        for (const pair of CREDENTIAL_PAIRS) {
            const found = readPair(pair);
            if (found && (!found.screen || !found.screen.classList.contains('hidden'))) {
                return { email: found.email, password: found.password };
            }
        }
        // Aucun écran visible avec des champs complets : dernier recours, la première
        // paire non vide (comportement historique, écrans de test hors DOM).
        for (const pair of CREDENTIAL_PAIRS) {
            const found = readPair(pair);
            if (found) return { email: found.email, password: found.password };
        }
        throw new Error(window.t('Saisissez votre e-mail et votre mot de passe.'));
    }

    function friendlyCloudError(message) {
        if (!message || typeof message !== 'string') return message;
        if (/Error sending .*email/i.test(message)) {
            return window.t('L\'envoi de l\'e-mail a échoué côté Supabase (service d\'e-mails saturé ou non configuré). Réessayez dans quelques minutes ; en attendant, votre progression reste sauvegardée localement.');
        }
        if (/rate limit/i.test(message)) {
            return window.t('Trop d\'e-mails envoyés en peu de temps. Attendez quelques minutes avant de réessayer.');
        }
        if (/Invalid login credentials/i.test(message)) {
            return window.t('E-mail ou mot de passe incorrect.');
        }
        if (/Email not confirmed/i.test(message)) {
            return window.t('E-mail non encore vérifié. Vérifiez votre boîte de réception.');
        }
        if (/User already registered/i.test(message)) {
            return window.t('Un compte existe déjà avec cet e-mail. Utilisez « Se connecter » ou « Mot de passe oublié ».');
        }
        if (/Signups not allowed/i.test(message)) {
            return window.t('Les nouvelles inscriptions sont désactivées sur ce serveur.');
        }
        return message;
    }

    async function runCloudAction(action) {
        try {
            await action();
        } catch (error) {
            const message = friendlyCloudError(error.message);
            console.error(window.t('Échec de la sauvegarde cloud :'), error);
            setCloudStatus(message || window.t('Échec de l\'opération cloud.'));
            showNotification(message || window.t('Échec de l\'opération cloud.'));
        }
    }

    // AUD-01 (V1.2.1) : aucun mot de passe ne doit être conservé dans un stockage persistant.
    // Les versions antérieures écrivaient { email, password } dans dungeons_guest_link_pending ;
    // l'entrée est réduite à l'e-mail seul, la liaison étant finalisée à la prochaine connexion.
    function sanitizeStoredGuestLink() {
        try {
            const raw = localStorage.getItem('dungeons_guest_link_pending');
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') {
                localStorage.removeItem('dungeons_guest_link_pending');
                return;
            }
            if (parsed.password !== undefined) {
                localStorage.setItem('dungeons_guest_link_pending', JSON.stringify({ email: parsed.email || '' }));
            }
        } catch (error) {
            localStorage.removeItem('dungeons_guest_link_pending');
        }
    }

    // AUD-02 (V1.2.1) : distinguer une sauvegarde cloud inexistante d'une erreur réseau,
    // de permission ou de serveur, afin d'interrompre tout envoi dans le doute.
    function describeCloudStateError(error) {
        const message = error && error.message ? error.message : String(error || '');
        const code = String((error && error.code) || '');
        const status = Number((error && error.status) || 0);
        if ((error instanceof TypeError && /fetch|network/i.test(message))
            || /failed to fetch|networkerror|load failed|fetch failed|err_name_not_resolved|err_internet_disconnected|timed?\s?out|aborted/i.test(message)) {
            return window.t('Connexion au serveur impossible : rien n\'a été envoyé et votre progression locale est intacte. Vérifiez votre connexion, puis réessayez.');
        }
        if (code === '42501' || /permission denied|row-level security|row level security/i.test(message) || status === 401 || status === 403) {
            return window.t('Accès refusé par le serveur : rien n\'a été envoyé et votre progression locale est intacte. Reconnectez-vous, puis réessayez.');
        }
        if (status >= 500 || /^5/.test(code) || /internal error|server error|service unavailable|bad gateway|gateway timeout/i.test(message)) {
            return window.t('Le serveur de sauvegarde rencontre un problème : rien n\'a été envoyé et votre progression locale est intacte. Réessayez dans quelques minutes.');
        }
        return window.t('Impossible de vérifier la sauvegarde cloud avant l\'envoi : rien n\'a été envoyé et votre progression locale est intacte. (') + message + window.t(')');
    }

    async function readCloudSaveRow(client, userId) {
        let result;
        try {
            result = await client.from('player_saves')
                .select('save_data, checksum, updated_at')
                .eq('user_id', userId)
                .maybeSingle();
        } catch (thrownError) {
            // Les échecs réseau se manifestent par une exception, pas par error.
            throw new Error(describeCloudStateError(thrownError));
        }
        if (result.error) throw new Error(describeCloudStateError(result.error));
        return result.data || null;
    }

    // N'écrase jamais une sauvegarde cloud plus récente ou invérifiable : l'état distant
    // doit pouvoir être comparé avant l'envoi, sinon un conflit est proposé au joueur.
    function guardCloudOverwrite(user, saveData, cloudRow, divergentBehavior) {
        if (!cloudRow) return true;
        const sync = window.CloudSync;
        const localHash = sync ? sync.computeHash(sync.filterVolatile(saveData)) : null;
        if (localHash && cloudRow.checksum && localHash === cloudRow.checksum) return true;
        // Le nuage correspond à ce que cet appareil a écrit en dernier : aucun autre
        // appareil n'est intervenu, la divergence vient du jeu local — envoi autorisé.
        if (sync?.isCloudRowUnchanged?.(user.id, cloudRow)) return true;
        if (divergentBehavior === 'complete-without-upload') return false;
        const conflict = (sync && sync.detectConflict)
            ? (sync.detectConflict(saveData, cloudRow.save_data || {})
                || { hasConflict: true, diffs: [], localHash, cloudHash: cloudRow.checksum })
            : { hasConflict: true, diffs: [], localHash, cloudHash: cloudRow.checksum };
        if (sync) {
            sync.pendingConflict = {
                localSave: saveData,
                cloudSave: cloudRow.save_data || null,
                conflict,
                user
            };
        }
        window.cloudShowConflict?.();
        throw new Error(window.t('Conflit détecté : la sauvegarde cloud a été modifiée par un autre appareil ou son état n\'a pas pu être vérifié. Résolvez le conflit avant d\'envoyer ; votre progression locale est intacte.'));
    }

    async function uploadSaveRecord(client, user, saveData) {
        const checksum = window.CloudSync ? window.CloudSync.computeHash(window.CloudSync.filterVolatile(saveData)) : '';
        const uploadedAt = new Date().toISOString();
        const { error } = await client.from('player_saves').upsert({
            user_id: user.id,
            save_data: saveData,
            save_version: saveData.saveVersion || 13,
            checksum,
            device_id: window.getDeviceId(),
            updated_at: uploadedAt
        }, { onConflict: 'user_id' });
        if (error) throw error;
        window.CloudSync?.noteCloudWrite?.(user.id, { checksum, updatedAt: uploadedAt });
    }

    async function guardedUpload(client, user, saveData, divergentBehavior) {
        const cloudRow = await readCloudSaveRow(client, user.id);
        if (!guardCloudOverwrite(user, saveData, cloudRow, divergentBehavior)) return false;
        await uploadSaveRecord(client, user, saveData);
        return true;
    }

    async function updateAuthUI() {
        let user = null;
        try {
            const client = await getSupabaseClient();
            ({ data: { user } } = await client.auth.getUser());
        } catch (error) {
            hideAllAuthScreens();
            const hubScreen = document.getElementById('cloud-hub-screen');
            if (hubScreen) hubScreen.classList.remove('hidden');
            setCloudStatus(error.message || window.t('Supabase n\'est pas configuré.'));
            return;
        }
        const isGuest = !user && localStorage.getItem('dungeons_guest_mode') === 'true';
        
        const hubScreen = document.getElementById('cloud-hub-screen');
        const signInScreen = document.getElementById('cloud-signin-screen');
        const signUpScreen = document.getElementById('cloud-signup-screen');
        const accountScreen = document.getElementById('cloud-account-screen');
        const guestScreen = document.getElementById('cloud-guest-screen');
        const resetPasswordScreen = document.getElementById('cloud-reset-password-screen');
        const updatePasswordScreen = document.getElementById('cloud-update-password-screen');
        const verifyEmailScreen = document.getElementById('cloud-verify-email-screen');
        const conflictScreen = document.getElementById('cloud-conflict-screen');

        if (user) {
            hideAllAuthScreens();
            if (accountScreen) accountScreen.classList.remove('hidden');
            setCloudStatus(window.t('Connecté en tant que ') + user.email);
        } else if (isGuest) {
            hideAllAuthScreens();
            if (guestScreen) guestScreen.classList.remove('hidden');
            setCloudStatus(window.t('Mode invité — progression locale uniquement'));
        } else {
            hideAllAuthScreens();
            if (hubScreen) hubScreen.classList.remove('hidden');
            setCloudStatus(window.t('Non connecté'));
        }
    }

    window.cloudRefreshAccountUI = () => {
        updateAuthUI();
    };

    function hideAllAuthScreens() {
        const screens = [
            'cloud-hub-screen', 'cloud-signin-screen', 'cloud-signup-screen', 'cloud-account-screen',
            'cloud-guest-screen', 'cloud-reset-password-screen', 'cloud-update-password-screen',
            'cloud-verify-email-screen', 'cloud-conflict-screen'
        ];
        screens.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.classList.add('hidden');
        });
    }

    function showConflictScreen() {
        hideAllAuthScreens();
        const conflictScreen = document.getElementById('cloud-conflict-screen');
        if (conflictScreen) conflictScreen.classList.remove('hidden');
        setCloudStatus(window.t('Conflit entre la sauvegarde locale et la sauvegarde cloud : choisissez comment le résoudre.'));
    }

    window.cloudShowConflict = showConflictScreen;

    function attachAuthStateListener() {
        if (authStateListenerAttached) return;
        // Poser le drapeau avant l'appel évite les écouteurs en double si la
        // fonction est rappelée pendant la résolution de la promesse.
        authStateListenerAttached = true;
        getSupabaseClient().then(client => {
            client.auth.onAuthStateChange((event, session) => {
                // Un rafraîchissement de token (~1×/heure) ne doit pas fermer l'écran
                // en cours : updateAuthUI masque tous les écrans, y compris celui d'un
                // conflit en attente de résolution.
                if (event === 'TOKEN_REFRESHED') return;
                updateAuthUI();
                if (event === 'SIGNED_IN' && session) {
                    window.CloudSync?.scheduleSync?.();
                }
                if (event === 'SIGNED_OUT' && window.CloudSync) {
                    window.CloudSync.pendingConflict = null;
                }
            });
        }).catch(() => {
            // Échec au démarrage (lancement hors ligne, CDN indisponible) :
            // réarmer le drapeau pour qu'une connexion ou une inscription
            // ultérieure rattache l'écouteur au lieu d'un no-op silencieux.
            authStateListenerAttached = false;
        });
    }

    window.cloudSignUp = () => runCloudAction(async () => {
        const { email, password } = credentialsFromForm();
        if (password.length < 8) {
            throw new Error(window.t('Le mot de passe doit contenir au moins 8 caractères.'));
        }
        const client = await getSupabaseClient();
        const { data, error } = await client.auth.signUp({ email, password });
        if (error) throw error;
        
        if (data.session) {
            setCloudStatus(window.t('Compte créé et connecté : ') + email + window.t('.'));
            showNotification(window.t('Compte créé et connecté : ') + email + window.t('.'));
            attachAuthStateListener();
            updateAuthUI();
        } else {
            pendingVerificationCredentials = { email, password };
            hideAllAuthScreens();
            const verifyScreen = document.getElementById('cloud-verify-email-screen');
            if (verifyScreen) verifyScreen.classList.remove('hidden');
            setCloudStatus(window.t('Compte créé pour ') + email + window.t('. Vérifiez votre e-mail pour confirmer l\'inscription.'));
            showNotification(window.t('Compte créé pour ') + email + window.t('. Vérifiez votre e-mail pour confirmer l\'inscription.'));
        }
    });

    window.cloudSignIn = () => runCloudAction(async () => {
        const { email, password } = credentialsFromForm();
        const client = await getSupabaseClient();
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        // Identifiants de vérification obsolètes : ils appartenaient à une inscription
        // antérieure et ne doivent plus être rejoués pour un autre compte.
        pendingVerificationCredentials = null;
        setCloudStatus(window.t('Connecté : ') + data.user.email + window.t('.'));
        showNotification(window.t('Connexion cloud réussie.'));
        attachAuthStateListener();
        updateAuthUI();
        await uploadPendingGuestLink(client);
    });

    async function uploadPendingGuestLink(client) {
        const pending = localStorage.getItem('dungeons_guest_link_pending');
        if (!pending) return;
        let pendingEmail = '';
        try {
            pendingEmail = JSON.parse(pending).email || '';
        } catch (error) {
            pendingEmail = '';
        }
        const { data: { user } } = await client.auth.getUser();
        if (!user) return;
        try {
            const localSave = await readSaveRecordWithFallback('dungeonsSave');
            let saveData = null;
            if (localSave) {
                try {
                    saveData = JSON.parse(localSave);
                    saveData.hasSavedProgress = true;
                } catch (error) {
                    saveData = null;
                }
            }
            if (saveData) {
                // Une sauvegarde cloud plus récente ou invérifiable n'est jamais écrasée :
                // la liaison est quand même finalisée et la synchronisation proposera un conflit.
                await guardedUpload(client, user, saveData, 'complete-without-upload');
            }
            localStorage.removeItem('dungeons_guest_mode');
            localStorage.removeItem('dungeons_guest_link_pending');
            setCloudStatus(window.t('Compte invité lié à ') + pendingEmail + window.t('.'));
            showNotification(window.t('Compte invité lié avec succès.'));
        } catch (error) {
            console.error('Échec du lien invité en attente :', error);
            setCloudStatus(window.t('La liaison du compte invité n\'a pas pu être finalisée : votre progression locale et la sauvegarde cloud sont intactes. Reconnectez-vous pour réessayer.'));
            showNotification(window.t('Liaison du compte invité en attente : reconnectez-vous pour réessayer.'));
        }
    }

    window.cloudSignOut = () => runCloudAction(async () => {
        const client = await getSupabaseClient();
        const { error } = await client.auth.signOut();
        if (error) throw error;
        pendingVerificationCredentials = null;
        localStorage.removeItem('dungeons_guest_mode');
        setCloudStatus(window.t('Déconnecté. La sauvegarde locale reste disponible.'));
        showNotification(window.t('Déconnexion cloud effectuée.'));
        updateAuthUI();
    });

    window.cloudRequestPasswordReset = () => runCloudAction(async () => {
        const email = (document.getElementById('cf-reset-email')?.value.trim()
            || document.getElementById('cloud-email')?.value.trim());
        if (!email) throw new Error(window.t('Saisissez votre e-mail.'));
        const client = await getSupabaseClient();
        const { error } = await client.auth.resetPasswordForEmail(email, {
            redirectTo: window.location.origin + window.location.pathname + '?reset=true'
        });
        if (error) throw error;
        hideAllAuthScreens();
        const resetScreen = document.getElementById('cloud-reset-password-screen');
        if (resetScreen) resetScreen.classList.remove('hidden');
        setCloudStatus(window.t('E-mail de réinitialisation envoyé à ') + email + window.t('.'));
        showNotification(window.t('E-mail de réinitialisation envoyé.'));
    });

    window.cloudUpdatePassword = () => runCloudAction(async () => {
        const newPassword = document.getElementById('cloud-new-password')?.value;
        const confirmPassword = document.getElementById('cloud-confirm-password')?.value;
        if (!newPassword || !confirmPassword) throw new Error(window.t('Saisissez et confirmez le nouveau mot de passe.'));
        if (newPassword !== confirmPassword) throw new Error(window.t('Les mots de passe ne correspondent pas.'));
        if (newPassword.length < 8) throw new Error(window.t('Le mot de passe doit contenir au moins 8 caractères.'));
        
        const client = await getSupabaseClient();
        const { error } = await client.auth.updateUser({ password: newPassword });
        if (error) throw error;
        setCloudStatus(window.t('Mot de passe mis à jour.'));
        showNotification(window.t('Mot de passe mis à jour.'));
        updateAuthUI();
    });

    window.cloudEnableGuestMode = () => runCloudAction(async () => {
        localStorage.setItem('dungeons_guest_mode', 'true');
        setCloudStatus(window.t('Mode invité activé. Votre progression reste locale.'));
        showNotification(window.t('Mode invité activé.'));
        updateAuthUI();
    });

    window.cloudLinkGuestAccount = () => runCloudAction(async () => {
        const { email, password } = credentialsFromForm();
        if (password.length < 8) {
            throw new Error(window.t('Le mot de passe doit contenir au moins 8 caractères.'));
        }
        const client = await getSupabaseClient();
        
        const { data: signUpData, error: signUpError } = await client.auth.signUp({ email, password });
        if (signUpError) throw signUpError;
        
        if (signUpData.session) {
            const { data: { user } } = await client.auth.getUser();
            const localSave = await readSaveRecordWithFallback('dungeonsSave');
            let saveData = null;
            if (localSave) {
                try {
                    saveData = JSON.parse(localSave);
                    saveData.hasSavedProgress = true;
                } catch (error) {
                    saveData = null;
                }
            }
            try {
                if (saveData) {
                    await guardedUpload(client, user, saveData, 'complete-without-upload');
                }
            } catch (uploadError) {
                // La liaison sera reprise à la prochaine connexion réussie (e-mail seul, sans mot de passe).
                localStorage.setItem('dungeons_guest_link_pending', JSON.stringify({ email }));
                throw uploadError;
            }

            localStorage.removeItem('dungeons_guest_mode');
            localStorage.removeItem('dungeons_guest_link_pending');
            setCloudStatus(window.t('Compte invité lié à ') + email + window.t('.'));
            showNotification(window.t('Compte invité lié avec succès.'));
            attachAuthStateListener();
            updateAuthUI();
        } else {
            // Email non confirmé : mémoriser le lien en attente (e-mail seul, jamais le mot de
            // passe) et garder le mode invité. La progression sera uploadée à la prochaine
            // connexion réussie.
            pendingVerificationCredentials = { email, password };
            localStorage.setItem('dungeons_guest_link_pending', JSON.stringify({ email }));
            hideAllAuthScreens();
            const verifyScreen = document.getElementById('cloud-verify-email-screen');
            if (verifyScreen) verifyScreen.classList.remove('hidden');
            setCloudStatus(window.t('Compte créé pour ') + email + window.t('. Vérifiez votre e-mail pour confirmer, puis reconnectez-vous pour lier votre progression.'));
            showNotification(window.t('Compte créé. Vérifiez votre e-mail, puis reconnectez-vous pour lier votre progression.'));
        }
    });

    window.cloudUploadSave = () => runCloudAction(async () => {
        const client = await getSupabaseClient();
        const { data: { user }, error: userError } = await client.auth.getUser();
        if (userError) throw userError;
        if (!user) throw new Error(window.t('Connectez-vous avant d\'envoyer une sauvegarde.'));
        
        const localSave = await readSaveRecordWithFallback('dungeonsSave');
        if (!localSave) throw new Error(window.t('Aucune sauvegarde locale trouvée.'));

        let saveData;
        try {
            saveData = JSON.parse(localSave);
        } catch (error) {
            throw new Error(window.t('La sauvegarde locale est illisible : rien n\'a été envoyé.'));
        }
        saveData.hasSavedProgress = true;

        // AUD-02 : l'état cloud est lu avec gestion d'erreur complète ; l'envoi est interrompu
        // si l'état distant ne peut pas être vérifié ou s'il diverge de la copie locale.
        await guardedUpload(client, user, saveData, 'conflict');

        const { error: deviceError } = await client.from('player_devices').upsert({
            user_id: user.id,
            device_id: window.getDeviceId(),
            last_sync_at: new Date().toISOString()
        }, { onConflict: 'user_id,device_id' });
        if (deviceError) throw deviceError;
        
        setCloudStatus(window.t('Sauvegarde locale envoyée pour ') + user.email + window.t('.'));
        showNotification(window.t('Sauvegarde cloud mise à jour.'));
    });

    window.cloudDownloadSave = () => runCloudAction(async () => {
        const client = await getSupabaseClient();
        const { data: { user }, error: userError } = await client.auth.getUser();
        if (userError) throw userError;
        if (!user) throw new Error(window.t('Connectez-vous avant de charger une sauvegarde.'));
        
        const { data, error } = await client.from('player_saves')
            .select('save_data, updated_at, checksum')
            .eq('user_id', user.id)
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error(window.t('Aucune sauvegarde cloud trouvée pour ce compte.'));
        
        // La sauvegarde cloud peut être migrée (format v12) : réassignation requise.
        let save = data.save_data;
        if (!save || typeof save !== 'object' || Array.isArray(save)) {
            throw new Error(window.t('La sauvegarde cloud a un format invalide ; la progression locale est conservée.'));
        }
        save.hasSavedProgress = true;
        if (!validateImportedSave(save)) {
            throw new Error(window.t('La sauvegarde cloud est invalide pour cette version du jeu ; la progression locale est conservée.'));
        }
        if (window.migrateV116ToV120) {
            save = window.migrateV116ToV120(save);
        }
        
        const localRaw = await readSaveRecordWithFallback('dungeonsSave');
        const localSave = localRaw ? JSON.parse(localRaw) : null;
        if (window.CloudSync && localSave) {
            const conflict = window.CloudSync.detectConflict(localSave, save);
            if (conflict?.hasConflict) {
                window.CloudSync.pendingConflict = { localSave, cloudSave: save, conflict, user };
                window.cloudShowConflict?.();
                throw new Error(window.t('Conflit détecté : résolvez-le avant de charger la sauvegarde cloud.'));
            }
        }
        
        const previousSave = await readSaveRecordWithFallback('dungeonsSave');
        const cloudSaveData = JSON.stringify(save);
        if (!await persistSaveRecord('dungeonsSave', cloudSaveData, { force: true })) {
            throw new Error(window.t('Impossible d\'écrire la sauvegarde cloud dans le stockage local ou IndexedDB.'));
        }
        
        try {
            if (!loadGameSave(cloudSaveData, { skipFallbackSaveSync: true })) {
                throw new Error(window.t('La sauvegarde cloud n\'a pas pu être activée.'));
            }
            if (!await saveGameAndWait(true)) {
                throw new Error(window.t('La sauvegarde chargée n\'a pas pu être confirmée localement.'));
            }
        } catch (error) {
            try {
                if (previousSave === null) {
                    resetGameData();
                } else {
                    if (!await persistSaveRecord('dungeonsSave', previousSave, { force: true })) {
                        throw new Error(window.t('La sauvegarde locale restaurée n\'a pas pu être persistée.'));
                    }
                    if (!loadGameSave(previousSave, { skipFallbackSaveSync: true })) {
                        throw new Error(window.t('La sauvegarde locale restaurée ne peut pas être rechargée.'));
                    }
                    renderOwnedSkins();
                    renderPhase3();
                }
            } catch (restoreError) {
                console.error(window.t('Échec de restauration de la sauvegarde locale :'), restoreError);
                throw new Error(window.t('Le chargement cloud a échoué et la sauvegarde locale n\'a pas pu être restaurée : ') + restoreError.message);
            }
            throw error;
        }
        renderOwnedSkins();
        renderPhase3();
        // Le nuage téléchargé devient l'état de référence de cet appareil : la
        // prochaine divergence locale est un envoi, pas un conflit.
        window.CloudSync?.noteCloudWrite?.(user.id, {
            checksum: data.checksum || (window.CloudSync ? window.CloudSync.computeHash(window.CloudSync.filterVolatile(save)) : ''),
            updatedAt: data.updated_at || null
        });
        const message = window.t('Sauvegarde cloud chargée') + ' (' + new Date(data.updated_at).toLocaleString() + '). ' + window.t('La progression locale a été remplacée.');
        setCloudStatus(message);
        showNotification(window.t('Sauvegarde cloud chargée.'));
    });

    window.cloudResolveConflict = (choice) => runCloudAction(async () => {
        const client = await getSupabaseClient();
        const { data: { user } } = await client.auth.getUser();
        if (!user) throw new Error(window.t('Connectez-vous pour résoudre le conflit.'));
        
        const localSave = await readSaveRecordWithFallback('dungeonsSave');
        const { data: cloudData, error: cloudReadError } = await client.from('player_saves')
            .select('save_data, checksum, updated_at')
            .eq('user_id', user.id)
            .maybeSingle();
        if (cloudReadError) throw new Error(describeCloudStateError(cloudReadError));
        
        let finalSave;
        if (choice === 'local') {
            finalSave = localSave ? JSON.parse(localSave) : null;
        } else if (choice === 'cloud') {
            finalSave = cloudData?.save_data || null;
        } else if (choice === 'merge') {
            const localParsed = localSave ? JSON.parse(localSave) : null;
            const cloudParsed = cloudData?.save_data || null;
            if (!localParsed || !cloudParsed) {
                throw new Error(window.t('Fusion impossible : une des deux sauvegardes est manquante.'));
            }
            const sync = window.CloudSync;
            if (!sync) throw new Error(window.t('Moteur de synchronisation indisponible.'));
            const diffs = sync.diffObjects(localParsed, cloudParsed);
            const cloudNewer = (Date.parse(cloudParsed.savedAt || '') || 0)
                > (Date.parse(localParsed.savedAt || '') || 0);
            const choices = diffs.map(diff => {
                let diffChoice = cloudNewer ? 'cloud' : 'local';
                if (typeof diff.local === 'number' && typeof diff.cloud === 'number') {
                    diffChoice = diff.cloud > diff.local ? 'cloud' : 'local';
                }
                return { path: diff.path, choice: diffChoice };
            });
            finalSave = sync.mergeSaves(localParsed, cloudParsed, choices);
            for (const diff of diffs) {
                if (!Array.isArray(diff.local) || !Array.isArray(diff.cloud)) continue;
                const parts = diff.path.split('.');
                let target = finalSave;
                for (let i = 0; i < parts.length - 1 && target; i++) target = target[parts[i]];
                if (!target) continue;
                const seen = new Set();
                target[parts[parts.length - 1]] = [...diff.local, ...diff.cloud].filter(item => {
                    const key = JSON.stringify(item);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            }
        }
        
        if (window.migrateV116ToV120) {
            finalSave = window.migrateV116ToV120(finalSave);
        }
        
        if (!finalSave) throw new Error(window.t('Aucune sauvegarde valide pour résoudre le conflit.'));
        
        finalSave.hasSavedProgress = true;
        if (!validateImportedSave(finalSave)) {
            throw new Error(window.t('La sauvegarde fusionnée est invalide.'));
        }
        
        const finalSaveStr = JSON.stringify(finalSave);
        if (!await persistSaveRecord('dungeonsSave', finalSaveStr, { force: true })) {
            throw new Error(window.t('Impossible de persister la sauvegarde résolue.'));
        }
        
        const finalChecksum = window.CloudSync ? window.CloudSync.computeHash(window.CloudSync.filterVolatile(finalSave)) : '';
        const resolvedAt = new Date().toISOString();
        const { error } = await client.from('player_saves').upsert({
            user_id: user.id,
            save_data: finalSave,
            save_version: finalSave.saveVersion || 13,
            checksum: finalChecksum,
            device_id: window.getDeviceId(),
            updated_at: resolvedAt
        }, { onConflict: 'user_id' });
        if (error) throw error;
        window.CloudSync?.noteCloudWrite?.(user.id, { checksum: finalChecksum, updatedAt: resolvedAt });

        if (!loadGameSave(finalSaveStr, { skipFallbackSaveSync: true })) {
            throw new Error(window.t('La sauvegarde résolue n\'a pas pu être activée.'));
        }
        if (!await saveGameAndWait(true)) {
            throw new Error(window.t('La sauvegarde résolue n\'a pas pu être confirmée localement.'));
        }
        
        renderOwnedSkins();
        renderPhase3();
        if (window.CloudSync) {
            window.CloudSync.pendingConflict = null;
            window.CloudSync._setStatus?.('idle');
        }
        hideAllAuthScreens();
        const accountScreen = document.getElementById('cloud-account-screen');
        if (accountScreen) accountScreen.classList.remove('hidden');
        
        setCloudStatus(window.t('Conflit résolu : sauvegarde ') + choice + window.t(' appliquée.'));
        showNotification(window.t('Conflit résolu.'));
    });

    window.cloudDeleteAccount = () => runCloudAction(async () => {
        if (!confirm(window.t('Êtes-vous sûr de vouloir supprimer votre compte ? Cette action est irréversible.'))) return;
        const client = await getSupabaseClient();
        const { data: { user } } = await client.auth.getUser();
        if (!user) throw new Error(window.t('Aucun utilisateur connecté.'));
        
        const { error } = await client.rpc('delete_own_account');
        if (error) throw error;
        await client.auth.signOut().catch(() => {});
        
        localStorage.removeItem('dungeons_guest_mode');
        localStorage.removeItem('dungeonsSave');
        localStorage.removeItem('dungeonsSettings');
        localStorage.removeItem('dungeons_guest_link_pending');
        localStorage.removeItem('dungeonsSyncQueue');
        // Mémorise l'identifiant utilisateur, le checksum et l'horodatage du
        // dernier envoi cloud : le purger aussi, conformément à la politique
        // de confidentialité (« Compte et données locales supprimés »).
        localStorage.removeItem('dungeonsLastCloudSync');
        // Les slots de sauvegarde contiennent aussi une progression locale : la
        // politique de confidentialité promet leur suppression avec le compte.
        for (let slot = 0; slot < 3; slot++) {
            localStorage.removeItem('dungeonsSaveSlot' + slot);
        }
        // Les copies de récupération (progression complète) sont également purgées.
        Object.keys(localStorage)
            .filter(key => key.startsWith('dungeonsSaveRecovery') || key.includes('FutureRecovery-'))
            .forEach(key => localStorage.removeItem(key));
        try {
            if (window.deleteFallbackSaveRecord) {
                await window.deleteFallbackSaveRecord('dungeonsSave');
                for (let slot = 0; slot < 3; slot++) {
                    await window.deleteFallbackSaveRecord('dungeonsSaveSlot' + slot);
                }
            }
            // Les copies de récupération sont stockées sous des clés horodatées
            // (dungeonsSave*FutureRecovery-<ts>) : elles ne peuvent pas être supprimées
            // clé par clé. Les purger aussi du store IndexedDB, conformément à la
            // politique de confidentialité (la purge localStorage ne suffit pas).
            if (window.deleteFallbackSaveRecordsWhere) {
                await window.deleteFallbackSaveRecordsWhere(key => key.includes('FutureRecovery-'));
            }
        } catch (e) { console.warn('Impossible de purger la sauvegarde IndexedDB :', e); }
        try {
            if (window.resetGameData) window.resetGameData();
        } catch (e) { console.warn('Impossible de réinitialiser le jeu :', e); }
        setCloudStatus(window.t('Compte et données locales supprimés.'));
        showNotification(window.t('Compte et données locales supprimés.'));
        updateAuthUI();
    });

    window.cloudOpenAccount = () => {
        hideAllAuthScreens();
        const accountScreen = document.getElementById('cloud-account-screen');
        if (accountScreen) accountScreen.classList.remove('hidden');
    };

    window.cloudShowHub = () => {
        hideAllAuthScreens();
        const hubScreen = document.getElementById('cloud-hub-screen');
        if (hubScreen) hubScreen.classList.remove('hidden');
    };

    window.cloudShowSignUp = () => {
        hideAllAuthScreens();
        const signUpScreen = document.getElementById('cloud-signup-screen');
        if (signUpScreen) signUpScreen.classList.remove('hidden');
    };

    window.cloudShowSignIn = () => {
        hideAllAuthScreens();
        const signInScreen = document.getElementById('cloud-signin-screen');
        if (signInScreen) signInScreen.classList.remove('hidden');
    };

    window.cloudShowForgotPassword = () => {
        hideAllAuthScreens();
        const resetScreen = document.getElementById('cloud-reset-password-screen');
        if (resetScreen) resetScreen.classList.remove('hidden');
    };

    window.cloudShowUpdatePassword = () => {
        hideAllAuthScreens();
        const updateScreen = document.getElementById('cloud-update-password-screen');
        if (updateScreen) updateScreen.classList.remove('hidden');
    };

    let pendingVerificationCredentials = null;

    window.cloudCheckEmailVerification = () => runCloudAction(async () => {
        const client = await getSupabaseClient();
        const { data: { session } } = await client.auth.getSession();
        if (session?.user?.email_confirmed_at) {
            setCloudStatus(window.t('E-mail vérifié. Vous pouvez maintenant vous connecter.'));
            showNotification(window.t('E-mail vérifié.'));
            hideAllAuthScreens();
            const signInScreen = document.getElementById('cloud-signin-screen');
            if (signInScreen) signInScreen.classList.remove('hidden');
            return;
        }

        // Hors session, la seule façon fiable de savoir si l'e-mail a été confirmé
        // est de retenter une connexion : Supabase refuse tant que ce n'est pas fait.
        const remembered = pendingVerificationCredentials;
        if (remembered) {
            const { error } = await client.auth.signInWithPassword(remembered);
            if (!error) {
                pendingVerificationCredentials = null;
                setCloudStatus(window.t('E-mail vérifié. Vous pouvez maintenant vous connecter.'));
                showNotification(window.t('Connexion cloud réussie.'));
                attachAuthStateListener();
                updateAuthUI();
                await uploadPendingGuestLink(client);
                return;
            }
            if (/not confirmed/i.test(error.message || '')) {
                setCloudStatus(window.t('E-mail non encore vérifié. Vérifiez votre boîte de réception.'));
                showNotification(window.t('E-mail non encore vérifié.'));
                return;
            }
            throw error;
        }

        setCloudStatus(window.t('E-mail non encore vérifié. Vérifiez votre boîte de réception.'));
        showNotification(window.t('E-mail non encore vérifié.'));
    });

    window.cloudResendVerificationEmail = () => runCloudAction(async () => {
        const client = await getSupabaseClient();
        let email = pendingVerificationCredentials?.email || null;
        if (!email) {
            const { data: { user } } = await client.auth.getUser();
            email = user?.email || null;
        }
        if (!email) {
            const signInEmail = document.getElementById('cloud-email');
            email = signInEmail?.value?.trim() || null;
        }
        if (!email) {
            setCloudStatus(window.t('Adresse e-mail inconnue. Saisissez votre adresse sur l\'écran de connexion, puis revenez renvoyer l\'e-mail.'));
            showNotification(window.t('Adresse e-mail inconnue.'));
            return;
        }
        const { error } = await client.auth.resend({ type: 'signup', email });
        if (error) throw error;
        setCloudStatus(window.t('E-mail de vérification renvoyé. Vérifiez votre boîte de réception.'));
        showNotification(window.t('E-mail renvoyé.'));
    });

    function initCloudSave() {
        sanitizeStoredGuestLink();
        attachAuthStateListener();
        getSupabaseClient().then(client => {
            client.auth.getSession().then(({ data: { session } }) => {
                if (session) {
                    attachAuthStateListener();
                    window.CloudSync?.scheduleSync?.(0);
                }
                updateAuthUI();
            });
        }).catch(() => updateAuthUI());
        
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('reset') === 'true') {
            hideAllAuthScreens();
            const updateScreen = document.getElementById('cloud-update-password-screen');
            if (updateScreen) updateScreen.classList.remove('hidden');
            urlParams.delete('reset');
            window.history.replaceState({}, '', window.location.pathname);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initCloudSave);
    } else {
        initCloudSave();
    }
})();