# Changelog

## V1.2.4 — Bugfix & Reliability Update - 15 decembre 2026

### Corrections
- Reliques de choix de progression réellement efficaces : `offerProgressionChoice` poussait « Relique sanguinaire », « Idole dorée » et « Cœur de pierre » dans `player.abilities` alors que leurs effets consultent `player.relics` — les trois bonus (4 % de dégâts volés en PV, +25 % d'or, −10 % de dégâts subis) ne s'appliquaient jamais, tout en créditant la boutique (« ACHETÉ ») et la mission « Le collectionneur » ; les cinq reliques vont désormais dans `relics` (« Précision » et « Embrasement » restent des capacités), et les sauvegardes existantes récupèrent les reliques égarées dans `abilities` au chargement (le filtre de chargement les y supprimait à chaque session)
- Missions « Des monstres de toutes les couleurs » et « Les mondes arc-en-ciel » plus jamais complétées sans leurs conditions : `updateMissionProgress` persiste le compteur (3/3) même quand la garde de condition refuse (rouge + or + distincts) et `normalizeMissionProgress` recalculait « terminée » à partir du seul compteur au rechargement — la récompense (+250/+700 Or) était versée et la complétion gonflée ; le chargement revalide les deux missions depuis le suivi restauré (`killSkinsUsed`, `worldCompletionSkins`) via `reconcileConditionalMissionCompletion`, en ne touchant pas aux sauvegardes dépourvues de données de suivi
- Verrou inter-onglets de la file de synchro libéré chez les onglets observateurs : la remise à zéro de `lockHeldByOther` exigeait un écart `lockLastSeen` > 3 s, or le heartbeat (2 s) est stoppé au release — la condition était inatteignable et le premier onglet restait bloqué (plus de synchro automatique) jusqu'au rechargement dès qu'un second onglet avait synchronisé une fois ; le drapeau est levé immédiatement au message de release, les heartbeats d'un éventuel autre détenteur le remettant en place
- Chrono Speed-run ne décompte plus le temps passé hors du jeu : l'onglet masqué suspend rAF (le jeu est figé) mais pas l'horloge murale du chrono — changer d'application ou verrouiller l'écran en défi pouvait déclencher un « TEMPS ÉCOULÉ ! » au retour ; le chrono est mis en pause sur `visibilitychange` et repris au retour (sauf si le jeu est en pause)
- Time-out du Speed-run enregistre le résultat du défi quotidien : le GAME OVER « TEMPS ÉCOULÉ ! » n'appelait pas `finishDailyChallenge('defeat')` (contrairement au chemin mort par PV) — un défi quotidien joué avec l'option Speed-run n'apparaissait jamais dans l'historique et le bouton de partage restait masqué
- Échec de chargement de niveau : chrono Speed-run et générateur seedé restaurés — `loadLevel` réinitialise les deux avant ses points d'échec, et `restorePreviousLevel` ne les remontait pas (150 s pleines au retour au niveau précédent ; le défi quotidien repassait en `Math.random`, cassant l'équité entre appareils)
- Synchronisation automatique réellement silencieuse : la file n'affiche plus le toast « Synchronisation terminée » à chaque envoi automatique (un toast surgissait en pleine partie ~4 s après chaque autosave d'un joueur connecté) ; les envois manuels gardent le toast
- Suppression de compte : `dungeonsLastCloudSync` (identifiant utilisateur, checksum, horodatage du dernier envoi) est purgée avec le reste des données locales, conformément à la politique de confidentialité
- Écouteur d'authentification rattrapé après un démarrage sans réseau : le drapeau était posé avant la résolution et l'échec du client Supabase avalé — toute la session restait sans `onAuthStateChange` (plus de mise à jour d'UI ni de synchro déclenchée à la connexion) ; l'échec réarme le drapeau et la prochaine connexion/inscription rattache l'écouteur
- Rétrotraduction FR→EN→FR fidèle : la carte inverse gardait la dernière occurrence pour chaque cible EN — 18 collisions écrasaient des libellés FR distincts au retour de langue (« OUVRIR » devenait « OUVERT », « RETOURNER » devenait « RETOUR », « Capital Or : » devenait « Or : »…) ; le premier libellé FR gagne désormais
- Temps de jeu traduit en anglais dans sa totalité : « Temps total joué » restait au format `1 h 05 min 30 s` ; unités (`h`/`s`) traduites et motifs dynamiques étendus au format complet (`1 hr 05 min 30 sec`), avec rétrotraduction
- Notification « COMPLÉTION 100 % ATTEINTE ! » jouée une seule fois : `completion100Notified` n'était ni persisté ni restauré — un joueur à 100 % revoyait la notification (et un `saveGame` forcé) à chaque session, dès le premier événement de complétion ; le drapeau est sérialisé, restauré et déduit de la complétion existante
- Enregistrement de slot bloqué comme l'écriture de sauvegarde : `saveToSlot` n'avait pas la garde `saveWritesAuthorized` — avec une sauvegarde de schéma futur (état par défaut en mémoire), « ENREGISTRER SLOT » écrasait un slot valide et affichait « Slot enregistré. »
- Identifiant d'appareil résistant au stockage bloqué : `getDeviceId` accédait à localStorage sans garde — un stockage refusé faisait échouer tout envoi cloud avec une exception brute ; un identifiant volatil est généré à la place
- Accessibilité : la bannière de notifications du jeu (portail, missions, erreurs de sauvegarde) annonce désormais son contenu aux lecteurs d'écran (`role="status"`, `aria-live="polite"`)

### Tests
- Nouvelle suite `test/v124-regressions.test.js` : reliques poussées dans `player.relics` (et récupération des reliques égarées au chargement), garde de condition des missions colorées et revalidation au chargement, libération effective du verrou inter-onglets, pause/reprise du chrono Speed-run sur `visibilitychange`, `finishDailyChallenge` appelé au time-out, restauration chrono + seed dans `restorePreviousLevel`, envoi automatique silencieux, purge `dungeonsLastCloudSync`, réarmement de l'écouteur d'auth, aller-retour i18n fidèle, temps de jeu traduit, notification 100 % unique, garde de `saveToSlot`, `getDeviceId` sans stockage, bannière `aria-live` et cohérence de version

### Maintenance
- Cache du service worker renouvelé (v22) pour servir le shell de la V1.2.4

## V1.2.3 — Cloud Sync & Mobile Usability Update - 15 decembre 2026

### Corrections
- Écran de conflit cloud plus jamais déclenché par une simple partie locale : `syncNow` distinguait mal « j'ai joué depuis mon dernier envoi » d'« un autre appareil a modifié le nuage » — dès que la sauvegarde locale différait du nuage (donc après chaque partie d'un joueur connecté), le conflit était levé avant l'arbitrage par horodatage et l'écran de conflit réapparaissait ~4 s après chaque autosave, même après « Garder locale » ; l'état du nuage tel que l'appareil l'a écrit en dernier est désormais mémorisé (`dungeonsLastCloudSync`) et une divergence purement locale repart en envoi silencieux, les branches `localNewer`/`cloudNewer` redevenant atteignables
- Inscription et liaison invité utilisent les champs de leur propre écran : `credentialsFromForm` identifiait l'« écran » via `closest('[id^="cloud-"]')`, qui retournait l'input lui-même (`cloud-email`, jamais masqué) — des champs de connexion remplis (échec précédent, autofill du navigateur) envoyaient l'inscription ou la liaison avec les identifiants du formulaire de connexion ; la visibilité de l'écran parent (`[id$="-screen"]`) décide désormais, avec repli sur l'ancien comportement hors DOM
- Chrono Speed-run réparé via le bouton REPRENDRE : `resumeGame()` remettait `runTimerStartTime` à null sans le restaurer — le bouton REPRENDRE de l'écran pause (qui l'appelle directement, sans passer par `toggleGamePause`) figeait le compte à rebours à la valeur de la pause pour tout le reste du niveau ; le chrono est restauré dans `resumeGame()` lui-même
- « Pause → Sélection niveau » quitte proprement le défi en cours : `startSelectedLevel` ne purgeait jamais l'état de défi — lancer un niveau depuis la sélection pendant un défi quotidien ou un Boss-Rush générait le niveau avec la seed et les modificateurs du défi, créditait `dailyWins` et la mission hors défi et activait le portail boss-rush ; l'état (`activeChallenge`, `dailyChallenge`, `bossRushState`) est purgé avant le chargement (les lancements de défi ne passent pas par cette fonction)
- Suppression de compte complète dans IndexedDB : les copies de récupération de schéma futur (`dungeonsSave*FutureRecovery-<ts>`, progression complète) n'étaient purgées que du localStorage — le store IndexedDB les conservait malgré le message « Compte et données locales supprimés » ; elles sont supprimées par curseur (`deleteFallbackSaveRecordsWhere`)
- Envoi manuel sans conflit inutile : `guardCloudOverwrite` (envoi manuel, liaison invité) laisse passer l'envoi quand le nuage correspond à ce que cet appareil a écrit en dernier — aucun autre appareil n'est intervenu
- Écran de conflit résistant aux rafraîchissements de token : chaque événement Supabase (y compris `TOKEN_REFRESHED`, ~1×/h) réaffichait l'écran compte et fermait l'écran de conflit sans moyen de le rouvrir ; les rafraîchissements de token sont ignorés
- Verrou inter-onglets de la file de synchro réellement effectif : la garde testait `lockHeldByOther && lockOwnerId`, or `lockOwnerId` est null dès que l'onglet a relâché le verrou une fois — deux onglets pouvaient traiter la file en parallèle (lectures/upserts concurrents) ; la garde porte sur `lockHeldByOther` seul
- Écran « Compte Joueur » utilisable sur iPad/iPhone : l'overlay est fixe et sans défilement, et la carte compte dépassait la hauteur du viewport (paysage iPad, clavier ouvert) — le bas de l'écran (boutons, création de compte, zone sensible) restait inatteignable ; la carte défile désormais en interne (`max-height` en `dvh`, `overflow-y: auto`) et l'overlay tient compte des barres dynamiques iOS (`100dvh`)
- Premier tap sur COMPTE JOUEUR à travers le voile du tutoriel désormais effectif : le voile (z-index 5000) avalait le tap — il ne faisait que se fermer, sans ouvrir l'écran compte, et le bouton paraissait inerte tant que le tutoriel n'avait pas déjà été levé (le tutoriel se rouvre à chaque session quand le localStorage iOS a été purgé) ; un tap sur le fond ferme le tutoriel ET transmet le tap au bouton visé dessous
- Télégraphes de boss réinitialisés entre les niveaux : un télégraphe en vol (~0,75 s de vie) survivait au portail — cercle fantôme dans le nouveau niveau et dégâts `boss.damage × 0,8` possibles dès le spawn (mode sans fin inclus) ; `loadLevel` remet `bossTelegraphs` à zéro
- Comportement des Escarmoucheurs indépendant du taux de rafraîchissement : `e.phase` (pivot d'esquive à 90°) était avancé dans `draw()` — la logique de combat variait entre 60 et 120 Hz et le défi quotidien à seed fixe n'était plus équitable entre appareils ; la phase avance dans `update()`, liée à `frameScale`
- PWA hors ligne : la navigation vers `privacy.html` (pré-cachée) sert cette page au lieu du shell du jeu
- Localisation anglaise complétée : « Vampirisme » (boutique), `aria-label` « Complétion à 100% atteinte », récompenses de maîtrise du sans-fil dynamiques (« 1500 Or + skin exclusif » et le suffixe des vagues), options du sélecteur de difficulté (« Adventure · ×1 » → « Normal · ×1 ») avec rétrotraductions
- Perfs mobile : chaque pièce d'or ne force plus une écriture immédiate de sauvegarde (sauvegarde débancée, flush pagehide conservé) et l'écran des missions n'est plus reconstruit jusqu'à 6× par élimination quand il n'est pas affiché

### Tests
- Nouvelle suite `test/v123-regressions.test.js` : synchro auto sans conflit après partie locale (et conflit conservé en cas de divergence réelle d'un autre appareil), envoi manuel sans conflit sur nuage écrit par cet appareil, inscription/liaison invité avec les bons champs, garde `TOKEN_REFRESHED`, chrono restauré par `resumeGame`, purge d'état de défi dans `startSelectedLevel`, purge IndexedDB des copies FutureRecovery, télégraphes réinitialisés, phase avancée dans `update()`, verrou inter-onglets, navigation hors ligne vers page pré-cachée, défilement de l'écran compte, transmission du tap du voile tutoriel au bouton visé, sauvegarde d'or débancée, rendu des missions conditionnel, traductions i18n nouvelles et cohérence de version
- `e2e/account-access.spec.js` : un tap direct sur COMPTE JOUEUR à travers le voile du tutoriel ouvre l'écran compte sur 4 viewports (mobile portrait, iPad portrait/paysage, desktop)

### Maintenance
- Cache du service worker renouvelé (v21) pour servir le shell de la V1.2.3

## V1.2.2 — Stability & Localization Update - 14 decembre 2026

### Corrections
- Reprise après une mort réparée : les PV à 0 pouvaient être persistés (retour au titre, boutique, flush en arrière-plan) et `startSelectedLevel` ne restaure jamais les PV — le joueur entrait dans le niveau avec 0 PV et subissait un GAME OVER immédiat à chaque lancement via la sélection de monde ; un niveau ne démarre plus avec 0 PV (remontés au maximum)
- Synchronisation automatique allégée réellement effective : la requête d'état cloud de `syncNow` oubliait la colonne `checksum` — la comparaison « sauvegarde déjà identique » ne se déclenchait jamais et chaque synchronisation réécrivait le cloud et gonflait l'historique malgré le correctif V1.2.1 ; la colonne est désormais lue (invisible en tests, qui mockaient la ligne complète)
- Chrono Speed-run : la reprise d'une pause ne remet plus le temps accumulé à zéro (`runTimerPausedDuration` conservé) — pause/reprise en boucle ne réinitialise plus le chronomètre
- Bloc « Bouclier absorbant » du Paladin : un coup entièrement bloqué ne casse plus la série d'éliminations consécutives (mission « Double festin ») et n'affiche plus de texte « -0 » ; la télégraphe de boss est alignée sur le même comportement
- PWA hors ligne réparée : la navigation vers `privacy.html` n'écrase plus le shell du jeu en cache (toute navigation était stockée sous la clé `index.html`), et une réponse d'erreur serveur n'est plus mise en cache ; l'écriture du cache est rattachée à `event.waitUntil` (rafraîchissement plus fiable, surtout mobile)
- Écran de chargement plus jamais figé : si l'initialisation du moteur échoue (auto-tests, sauvegarde corrompue, stockage inaccessible), `initializeGameRuntime` signale l'erreur au lieu de rejeter silencieusement, `dungeons:engine-ready` est toujours émis et des filets à 15 s forcent les jalons manquants
- Chargement de slot réparé : un slot valide enregistré avant la première partie (donc sans progression démarrée, `hasSavedProgress` à false) était refusé (« Impossible de charger ce slot ») car `loadFromSlot` traitait l'état retourné par `loadGameSave` comme un échec ; la validité étant déjà vérifiée, le slot se charge désormais correctement (la sémantique de `loadGameSave` est conservée pour l'arbitrage des copies au démarrage)
- Localisation anglaise complétée : les 8 doublons conflictuels du dictionnaire supprimés (dont `Adventure → Normal`, `Difficult → Hard` et `ACHETÉ → OWNED` qui étaient neutralisés silencieusement) et 6 chaînes joueur traduites — la modale d'erreur (« ⚠ Erreur », « Détails techniques », « COPIER L'ERREUR »), « BLOQUÉ » (parade du Paladin), l'erreur de chargement de slot et la notification de migration
- Suppression de compte complète : les copies de récupération (`dungeonsSaveRecovery*`, `dungeonsSave*FutureRecovery-*`), qui contiennent la progression complète, sont désormais purgées avec les slots, conformément à la politique de confidentialité

### Tests
- Nouvelle suite `test/v122-regressions.test.js` : reprise sans PV après mort, colonne `checksum` lue par `syncNow`, chrono Speed-run conservé à la reprise, bloc Paladin sans casse de série, succès de chargement d'un slot `hasSavedProgress: false`, absence de doublon conflictuel dans le dictionnaire i18n, présence des 6 traductions nouvelles, purge des copies de récupération à la suppression de compte et couverture hors ligne du service worker (navigation sans écrasement du shell)

### Maintenance
- Cache du service worker renouvelé (v19) pour servir le shell de la V1.2.2

## V1.2.1 — Security & Save Reliability Update - 12 decembre 2026

### Corrections
- Mot de passe supprimé du stockage persistant : la liaison d'un compte invité n'enregistre plus que l'adresse e-mail dans `dungeons_guest_link_pending` (le mot de passe y était conservé en clair) ; la liaison reste finalisée à la connexion suivante, et les entrées écrites par la V1.2.0 sont assainies au démarrage (mot de passe retiré, e-mail conservé, progression intacte)
- Envoi de sauvegarde cloud sécurisé : `cloudUploadSave` distingue désormais une sauvegarde cloud inexistante d'une erreur réseau, de permission ou de serveur ; l'envoi est interrompu avec un message compréhensible si l'état cloud ne peut pas être vérifié, et la progression locale est toujours conservée
- Une sauvegarde cloud plus récente (ou invérifiable, par exemple écrite sans checksum) n'est plus écrasée par un envoi manuel : l'écran de conflit est proposé et la résolution reste entre les mains du joueur
- Chargement cloud réparé : `cloudDownloadSave` réassignait une constante pour migrer une sauvegarde v12 et échouait systématiquement (`TypeError: Assignment to constant variable`) ; le téléchargement d'une sauvegarde cloud fonctionne de nouveau
- Vérification de conflit réparée : `cloudUploadSave` appelait `window.CloudSync.filterVolatile`, qui n'était pas exportée — la comparaison avant envoi plantait dès qu'une ligne cloud avec checksum existait ; la fonction est désormais exposée
- Erreurs de lecture cloud propagées également dans la résolution de conflit et la liaison invité : un échec réseau ne supprime plus le mode invité ni la liaison en attente, et les deux sauvegardes restent intactes
- Les sauvegardes envoyées (liaison invité, résolution de conflit) portent désormais checksum, version de sauvegarde et identifiant d'appareil, afin que les envois suivants puissent vérifier l'état distant
- Suppression de compte complète : les trois slots de sauvegarde locale (`dungeonsSaveSlot0-2`) sont désormais purgés du stockage local et de la copie IndexedDB, conformément à la politique de confidentialité (seule la sauvegarde principale l'était)
- Les identifiants mémorisés pour la vérification d'e-mail sont abandonnés après une connexion manuelle ou une déconnexion : ils ne peuvent plus être rejoués sur un autre compte via « J'ai vérifié mon e-mail »
- Synchronisation automatique allégée : une sauvegarde cloud déjà identique n'est plus réécrite ni ajoutée à l'historique à chaque synchronisation (la table d'historique ne grossit plus sans borne)

### Tests
- Nouvelle suite `test/security-v121.test.js` : aucun mot de passe persisté (inscription, connexion, liaison invité, assainissement des données V1.2.0), les six scénarios d'envoi cloud (lecture réussie, absence de sauvegarde, erreur réseau, erreur de permission, erreur serveur, sauvegarde distante plus récente), la migration d'une sauvegarde cloud v12, l'export `filterVolatile`, la purge des slots à la suppression de compte, le saut des synchronisations identiques, l'oubli des identifiants de vérification obsolètes et la présence d'une traduction anglaise pour chaque message cloud

### Maintenance
- Cache du service worker renouvelé (v18) pour servir le shell de la V1.2.1

## V1.2.0 — 9 décembre 2026

### Correctifs
- Nouveau bouton « Renvoyer l'e-mail de vérification » sur l'écran de vérification : en cas de non-réception de l'e-mail (limiteur de 2 e-mails/heure du service intégré Supabase), le joueur peut relancer l'envoi ; l'adresse est retrouvée depuis les identifiants mémorisés à l'inscription, la session existante ou le champ e-mail de l'écran de connexion, et les échecs de renvoi (limiteur, service saturé) affichent un message compréhensible
- Bouton « J'ai vérifié mon e-mail » corrigé : il se basait sur une session de connexion que l'utilisateur n'a pas encore à ce stade et répondait toujours « e-mail non vérifié » ; les identifiants saisis à l'inscription sont mémorisés et une tentative de connexion est relancée, connectant directement l'utilisateur une fois l'e-mail confirmé
- Échecs d'envoi d'e-mail (vérification, réinitialisation) signalés avec un message explicite côté joueur : l'erreur SMTP de Supabase n'affiche plus un message brut et indique que le service d'e-mails est saturé ou non configuré ; les autres erreurs d'authentification (identifiants incorrects, e-mail non vérifié, compte déjà existant, inscriptions fermées) sont également traduites en messages compréhensibles
- Interface de l'écran « Compte Joueur » affinée : champs e-mail et mot de passe stylés aux couleurs du jeu avec libellés au-dessus, action principale pleine largeur, boutons secondaires (créer un compte / mot de passe oublié) côte à côte, écrans de vérification et de mise à jour du mot de passe en pleine largeur, ordre des actions du hub aligné sur l'usage (connexion avant création)
- Audit de publication : les 45 messages d'état et d'erreur du système compte/synchronisation (connexion, invité, conflits, suppression, vérification d'e-mail) sont désormais traduits en anglais — seuls les libellés des écrans l'étaient
- Complétion du jeu débloquée à 100 % : les bonus d'améliorations de la boutique étant partagés entre les builds, la maîtrise des statistiques était créditée build par build et restait inaccessible (blocage à 96,8 % sur ordinateur ou 90,3 % sur mobile malgré toutes les statistiques maxées) ; une statistique poussée au plafond sur un seul build crédite désormais la maîtrise pour les quatre builds, avec test de non-régression en mémoire et après rechargement de la sauvegarde
- Mise à niveau idempotente du schéma Supabase V1.1.6 vers les colonnes requises par la synchronisation V1.2.0, sans supprimer les sauvegardes existantes
- Erreurs Supabase de sauvegarde et d’historique désormais propagées au lieu d’afficher un succès erroné
- Synchronisations automatiques mises en file localement hors ligne et reprises à la reconnexion, avec conservation des opérations après échecs répétés
- Mot de passe minimum de 8 caractères validé pour l’inscription et la liaison d’un compte invité
- Nouveaux écrans de compte traduits en anglais ; politique de confidentialité mise à jour pour refléter la synchronisation, la suppression de compte et les données conservées

### Nouvelles fonctionnalités
- Écran « Compte Joueur » dédié : création de compte, connexion, mot de passe oublié, mode invité et suppression de compte regroupés hors des Options ; bouton d'accès placé en haut de l'encadré Web Edition du menu titre ; interface retravaillée (actions principales côte à côte, boutons secondaires distincts, zone sensible encadrée pour la suppression de compte, statut cloud mis en évidence, grille une colonne sur mobile)
- Authentification Supabase complète : inscription avec vérification e-mail, connexion, réinitialisation et mise à jour du mot de passe
- Mode invité et liaison d'une progression locale à un compte e-mail
- Synchronisation cloud multi-appareils des sauvegardes (détection de conflits, fusion ou choix explicite, file de reprise hors ligne)
- Migration automatique des sauvegardes V1.1.6 (format v12) vers le format V1.2.0 (v13), sans perte de progression

### Maintenance
- Politique de confidentialité actualisée (service cloud actif, gestion du compte depuis l'écran « Compte Joueur », suppression des données locales lors de la suppression du compte) ; cache du service worker renouvelé (v16) pour servir le shell à jour
- Cache du service worker renouvelé (v12) pour servir le shell de la V1.2.0, incluant `js/cloud-sync.js`
- Cache du service worker renouvelé (v17) après l'ajout du bouton de renvoi de l'e-mail de vérification

## V1.1.6 — 8 décembre 2026

### Corrections
- Maîtrise des statistiques réconciliée pour chaque build au chargement, même si la sauvegarde possède déjà un suivi partiel
- Les maîtrises déduites des améliorations persistées ne sont attribuées que si les plafonds propres au build sont effectivement atteints ; les données existantes sont conservées et la progression corrigée est sauvegardée

### Maintenance
- Cache du service worker renouvelé pour servir le shell de la V1.1.6

## V1.1.5 — 8 décembre 2026

### Corrections
- Ennemis générés uniquement dans une zone navigable depuis le joueur ; les positions de secours sont elles aussi vérifiées avec le calcul de navigation réel
- Test des murets rendu reproductible avec trois seeds sur les 21 niveaux

### Maintenance
- Dépendance `@playwright/test` mise à jour en `^1.65.2`
- Cache du service worker renouvelé pour servir le shell de la V1.1.5

## V1.1.4 — 5 décembre 2026

### Corrections
- Maîtrise des PV, de la vitesse, de la défense et de l’attaque désormais suivie pour chaque build, y compris les statistiques déjà au maximum lors d’un changement de build ou du chargement d’une sauvegarde
- Sauvegardes antérieures au suivi par build réconciliées depuis leurs bonus d’amélioration persistés, sans attribuer les statistiques qui ne sont pas au maximum
- Arbitrage des sauvegardes concurrentes affiné avec une séquence haute résolution ; en cas d’égalité exacte, la sauvegarde déjà persistée est conservée
- Rechargement PWA corrigé après la première prise de contrôle du service worker sur une page déjà ouverte
- Complétion de campagne vérifiée sur le vrai parcours de victoire, avec persistance après rechargement
- Catégorie des statistiques maxées vérifiée : les quatre builds entièrement maîtrisés contribuent 13 % à la complétion (3,25 % par build)

### Maintenance
- Cache du service worker renouvelé pour servir le shell de la V1.1.4 et retirer les anciens caches Dungeons
- Tests de non-régression couvrant les achats et rechargements des quatre builds, la migration des anciennes sauvegardes, les écritures concurrentes à timestamp égal, les mises à jour successives du service worker et la cohérence de version

## V1.1.3 — 4 décembre 2026


### Corrections
- Rechargement automatique fiabilisé lors d’une mise à jour du service worker, sans marqueur persistant qui bloque les mises à jour suivantes
- Nettoyage du cache isolé aux anciens caches `dungeons-shell-*` de Dungeons
- Zoom navigateur restauré pour l’accessibilité ; les gestes de zoom accidentel restent bloqués uniquement pendant la partie
- Enregistrement manuel de la partie indépendant de l’écriture séparée des réglages ; message d’erreur précisant les causes possibles (stockage inaccessible ou saturé)
- Copie de secours automatique dans IndexedDB et restauration au démarrage lorsque localStorage est inaccessible ; une sauvegarde de schéma plus récent n’est jamais remplacée par une version antérieure
- Flush de sauvegarde lancé dès que l’onglet passe en arrière-plan ou se ferme : écriture locale immédiate si disponible et attente de confirmation IndexedDB lorsque le navigateur laisse terminer la transaction
- Sauvegardes de slots, imports JSON et chargements cloud persistés via localStorage et IndexedDB, avec lecture des slots depuis IndexedDB lorsque localStorage est bloqué
- Écritures concurrentes entre onglets arbitrées par transaction IndexedDB ; une sauvegarde plus ancienne ne remplace pas une progression plus récente
- Une sauvegarde de schéma futur plus ancienne est conservée comme copie de récupération sans empêcher le chargement et l’enregistrement d’une sauvegarde valide plus récente
- Connexion IndexedDB rouverte après fermeture ou changement de version au lieu de réutiliser une référence fermée
- Avertissement visible lorsque la sauvegarde principale réussit mais que la copie de secours IndexedDB ne peut pas être actualisée
- Export JSON mobile utilisant la feuille de partage native lorsqu’elle est disponible ; sinon, l’URL Blob reste valide assez longtemps pour le téléchargement
- Complétion des builds et des difficultés désormais enregistrée à chaque victoire de campagne, même après la défaite de tous les boss dans une précédente partie
- Maîtrise des statistiques suivie séparément pour chaque build (PV, vitesse, défense et attaque) ; les statistiques déjà au maximum sont attribuées au build actif lors d’un changement de build ou du chargement d’une sauvegarde, et cette catégorie représente 13 % de la complétion
- Progression 100 % vérifiée avec une sauvegarde entièrement complétée en affichage bureau et mobile
- Murets intérieurs ajoutés de façon déterministe à chaque niveau pour renforcer l’ambiance de donjon et de labyrinthe, sans ajouter de monstres ; placement contrôlé pour préserver les chemins accessibles, les salles secrètes et les spawns
- Tests e2e couvrant les 21 niveaux, le nombre de monstres inchangé, la navigation et les collisions des murets avec le joueur et les ennemis
- Réinitialisation synchronisée avec la copie IndexedDB : les sauvegardes différées sont annulées et l’ancienne progression ne peut pas réapparaître
- Version mise à jour dans l’interface et les métadonnées ; tests de non-régression ajoutés pour les mises à jour successives, l’isolation des caches, le zoom et les leviers tactiles

## V1.1.2 — 25 novembre 2026

### Ajout
- Panneau « Progression & Défis » : ligne « Leviers activés · X / 10 » dans les Statistiques avancées (leviers de campagne activés sur l'objectif de 10, plafonné à 10) ; localisée FR/EN
- Panneau « Progression & Défis » : stat « Leviers X / 10 » en tête du panneau (zone statistiques), visible immédiatement sans défiler sur mobile
- Compteur de leviers fiabilisé : suivi par clé unique `w{monde}-l{niveau}` persistée dans la sauvegarde — le compteur se reconstruit automatiquement depuis ces clés s'il est perdu (`max(compteur, clés)`), est sauvegardé immédiatement à chaque activation (plus aucune fenêtre de perte en cas de mort/quit/crash), et rejouer un niveau à levier ne le gonfle plus (comptage de leviers uniques)
- Sauvegarde du levier désormais immédiate (`saveGame(true)`, sans le debounce de 400 ms) à l'activation — sur mobile, quitter/verrouiller l'écran pendant la fenêtre du debounce perdait le levier qui venait d'être activé (compteur 0/10 au relancement alors que la notification s'était affichée)
- Affichage auto-réparé du compteur de leviers : le panneau « Progression & Défis » prend le max entre le compteur en mémoire et celui persisté dans la sauvegarde (`dungeonsSave`) — même si l'état en mémoire est perdu, l'affichage reflète la sauvegarde
- Buffer de tap sur les contrôles tactiles (joystick, boutons d'action) : sur mobile, un tap très court peut durer moins d'une frame et être raté par la boucle de jeu — tout appui est désormais maintenu au minimum 100 ms (release différé avec annulation au ré-appui), l'activation des leviers via le bouton AGIR devient fiable sur iPhone

### Correction
- Le compteur de leviers s’affiche et se restaure correctement sur iPhone après rechargement ; les assets sont servis réseau d’abord avec le cache comme secours hors ligne
- Serveur de test local : `python3 -m http.server` n'envoyait aucun en-tête `Cache-Control` — Safari iPhone pouvait servir des scripts périmés depuis son cache heuristique (d'où « ligne leviers toujours absente » en test local malgré le code à jour). `Serveur-Test-Iphone.command` remplace le serveur par un équivalent avec `Cache-Control: no-cache, no-store, must-revalidate` ; si une ancienne version persiste, fermer l'onglet Safari puis rouvrir l'URL
- Gestes de zoom accidentel (pincement, double-tap et gestes iOS) bloqués pendant la partie, avec commandes tactiles fiabilisées
- Écran noir au lancement (iPhone, macOS, Windows) : balise `</div>` manquante dans `#victory-screen` — l'HUD, le canvas, le tutoriel et les contrôles tactiles étaient imbriqués dans cet écran masqué (`display: none`) et restaient à 0×0 ; aucun CSS ne pouvait corriger les dimensions
- Libellé « · MAX » des PV désormais réservé au plafond de 300 PV atteint (menu et HUD en jeu) — « 120 / 120 » en début de partie n'affiche plus MAX ; aligné sur la sémantique vitesse/défense/dégâts
- CSS : accolade `}` excédentaire après `@media (max-width: 420px)` supprimée (résidu inerte mais source de confusion)
- M1: Timer Speed-run basé sur `performance.now()` (temps mural) au lieu de comptage de frames — fiable même en cas de lag ou onglet en arrière-plan
- M2: `saveWritesAuthorized` autorisé dès que le stockage local fonctionne (test écriture/lecture), plus bloqué si une sauvegarde existe déjà
- CSP: Politique Content-Security-Policy ajoutée ; les scripts inline restent autorisés par l’architecture actuelle
- N6: Fallback 3s sur le jalon `screen-painted` (écran de chargement) pour éviter blocage si rAF ne tire pas (onglet arrière-plan)
- `buyDamageUpgrade` (alias inutilisé de `buyAttackUpgrade`) supprimé
- Plancher défense 0.1 appliqué dans `applyBuildStats()` (cohérence avec vitesse 0.1)
- Date défi quotidien : utilise fuseau horaire local (`getLocalDateString()`) au lieu d'UTC (`toISOString()`)

### Divers
- Tests e2e : 14/14 passants ; couverture de la campagne, des défis, des sauvegardes, de la boutique et de la localisation
- README FR/EN mis à jour avec le 4e archétype (Paladin) et le suivi détaillé de complétion
- 100 % de complétion audité et atteignable : poids = 100 exactement, 10 leviers générés par campagne (= cible), mission « Fini les missions secondaires ! » auto-complétée à 29/29 autres missions
- Lanceur `Serveur-Test-Iphone.command` ajouté à la racine pour les tests locaux sur iPhone

## V1.1.1 — 21 novembre 2026

### Correction
- Paladin "Bouclier absorbant" implémenté : 25% chance de bloquer un coup entrant (sonnerie + texte "BLOQUÉ")
- AudioContext resume : `playUiTone`, `startAmbientMusic`, `playCue` maintenant async avec `await audioContext.resume()`
- `validateImportedSave` assoupli : `buildModifiers` et `shopUpgrades` optionnels (null/undefined acceptés pour vieilles sauvegardes)
- Séparation vector optimisé : spatial hash grid (80px cells) O(n²) → O(n)
- `runtimeError` remis à null sur `loadLevel()` succès
- Typos FR : "déjà" (était "deja"), "Récupère" (était "Récupérez"), "Obtient" (était "Obtenez"), "Subit" (était "Subissez")
- HTML : suppression `</div>` orphelin, wrapper cloud-save-section, verbes boutique harmonisés (3e personne)

## V1.1.0 — 20 novembre 2026

### Ajout
- Plafond de vitesse du joueur (8 maximum)
- Section « Complétion du jeu » visible dans le menu titre
- Nouveau build : Paladin (bouclier absorbant + soin par parade réussie)
- Nouvel artefact boutique : Vampirisme (soins sur coup critique)
- Badge visuel « Collectionneur complet » quand les 19 produits de la boutique sont achetés
- Interface FR/EN

### Correction
- PV de départ fixés à 120 (étaient 100, le build Vanguard appliquait un multiplicateur ×1,2)
- Plancher de 120 PV appliqué aussi à la sélection de build : Duelist et Ranger restaient à 114 PV, et les PV changeaient au rechargement
- Bornes de validation des modificateurs de build dérivées de `BUILD_DEFINITIONS` : les sauvegardes Paladin (`dashSpeed` 0,9) étaient rejetées au rechargement
- Sous-titre de victoire scindé pour être traduit, et boutons « PARTAGER LE RÉSULTAT » localisés
- Textes canvas « +N PV » et « PARADE » localisés en FR/EN
- Défense de départ fixée à 10 % pour tous les builds (le bonus défense spécifique de Vanguard est restauré)
- Bouton « ACHETÉ » qui s'affiche après l'achat d'un artefact permanent dans la boutique
- Vitesse d'achat : `player.speed += 0.3` rétabli avant `applyBuildStats()` pour atteindre le plafond de 8.0
- Artefacts bloqués : filtre des capacités au chargement incluait désormais 'vampirism'
- Boutons de la boutique traduits (window.t : ACHETER, ACHETÉ / OWNED ✓, ÉQUIPÉ ✓, MAX)
- Notifications traduites automatiquement au changement de langue (écouteur dungeons:language-changed)
- Tous les showNotification() enveloppés avec window.t() pour le support FR/EN complet
- Traduction des messages de progression, sauvetage, Boss-Rush, Mode Sans Fin, sauvegarde cloud, slots
- Sauvegarde : `saveWritesAuthorized` correctement déclaré et remis à `true` dans `loadGameSave()` quand il n'y a pas de fichier de sauvegarde. Les achats étaient perdus au rechargement sans cela.
- Bouton boutique : affiche "ACHETÉ" / "OWNED" quand l'artefact est déjà possédé (y compris via un choix de progression en niveau), pas seulement quand acheté en boutique.
- Notification « ACHETÉ » lors de l'achat d'un artefact ou d'un skin (au lieu du message d'activation personnalisé).
- Bouton vitesse : affiche "MAX" quand la vitesse atteint le plafond de 8.0
- Collectionneur : `markPurchasedProduct()` appelé aussi quand un artefact est obtenu via un choix de progression en niveau (Precision, Flamme ardente, Relique de givre, Égide protectrice, Relique sanguinaire, Idole dorée, Cœur de pierre). La mission « Le collectionneur » peut maintenant atteindre 19/19 produits.
- Tous les messages de jeu traduits (builds, ennemis, difficultés, choix de progression, récompenses de missions, maîtrise du sans-fin)

### Responsive & Mobile (V1.1.1)
- Viewport meta : `interactive-widget=resizes-content` ajouté (clavier mobile ne recouvre plus le contenu)
- CSS custom properties : breakpoints (`--bp-xs` à `--bp-xxl`) et `--touch-target` (44px) définis
- Boutons : `-webkit-tap-highlight-color: transparent`, `touch-action: manipulation`, `min-height: 44px` (WCAG)
- Contrôles tactiles : dimensionnement fluide avec `clamp()` au lieu de tailles fixes par breakpoint
- Joystick : `clamp(100px, 18vw, 140px)`, boutons action : `clamp(44px, 8vw, 54px)`
- Paysage mobile : media query dédiée pour canvas et contrôles tactiles en paysage
- Suppression des overrides redondants de taille de touche dans les media queries
- Body : `overflow-x: hidden`, `overscroll-behavior: none`, `-webkit-overflow-scrolling: touch`
- Boutons overlay : `min-height: 44px`, `touch-action: manipulation` déjà présents
- Menu titre paysage : grille en colonne unique, zones grid pour menu / progression / stats / complétion, boutons avec retour à la ligne automatique
- Panneau « Progression et Défis » : positionné dans la grid du menu titre, largeur max 100% sur mobile
- Encadré « Complétion du jeu » : positionné dans la grid du menu titre, entre stats et mentions légales
- Stats joueur : `overflow-wrap: anywhere`, `white-space: normal` sur les boutons et divs de stats pour éviter le tronçage des nombres (PV, attaque, défense, vitesse, or) sur mobile
- `min-width: 0` sur tous les items de grid du menu titre pour prévenir le débordement
- Sauvegarde : `player.maxHp` forcé à `BASE_PLAYER_HP` (120) minimum au chargement, même sur anciennes sauvegardes v12 — Vanguard donne bien 120 PV sur tous les appareils
- Sauvegarde : `player.defense` forcé à 0.1 minimum au chargement — cohérence entre PC et mobile

### Divers
- Passage de la version 1.1.0 à 1.1.1
- Test unitaire shop audit mis à jour (18 → 19 produits)
- Test e2e `build-stats.spec.js` : plancher de PV et stabilité des 4 builds en session et après rechargement
- Workflow Pages : artefact limité à `dist/` (index, privacy, manifeste, service worker, scripts, icônes, logo) au lieu du dépôt complet

## V1.0.0 — 11 novembre 2026

- Version initiale
- Campagne : 3 mondes, 21 niveaux, 3 boss
- 7 salles secrètes
- 3 builds : Vanguard, Duelist, Ranger
- 30 missions secondaires avec récompenses
- Modes : New Game+, Mode Sans Fin, Boss-Rush, Défi Quotidien seedé
- Boutique : skins, améliorations de caractéristiques, artefacts permanents
- Sauvegarde locale + cloud Supabase optionnel (désactivé par défaut)
- PWA, contrôles tactiles, accessibilité
