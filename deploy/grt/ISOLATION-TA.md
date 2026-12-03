# Isolation du temps de travail (T&A) dans l'application qa-grt : ce qui a été fait, et le chemin du retour

Note du 02-03/12/2026. Objectif : l'application principale de GRT (branche `qa-grt`) ne montre plus le temps de travail et le refuse, pendant que le temps de travail tourne dans sa propre application (même code, même base). Le jour où on les réunit à nouveau, cette note dit exactement quoi défaire.

**Principe : rien n'a été supprimé, rien n'a changé en base.** Pas de migration, pas de table ni de colonne touchée, aucune donnée du temps de travail effacée. Tout est caché ou refusé par un réglage, le code du temps de travail est intact.

## 1. Le retour rapide (aucun code, une minute)

Remettre le rôle de l'instance à `full` : l'application refait tout, comme avant.

1. Dans `brand/client.json` (et dans `deploy/grt/brand/client.json`), mettre `"appRole": "full"` ou retirer la ligne `appRole`.
2. Ou, sans toucher au fichier : `APP_ROLE=full` dans le `.env` (la variable l'emporte sur le fichier).
3. Vérifier que `"modules"` de `brand/client.json` contient bien `"time"` (c'est le cas : il y est resté).
4. Pas de redémarrage pour le fichier (relu à chaque changement). Une variable `.env` demande un redémarrage.

Effet : le menu « Temps de travail » revient, les routes `/api/time/...` répondent de nouveau, le filtre des notifications ne s'applique plus, les droits `TEMPS_*` redeviennent normaux. L'application Temps de travail (rôle `ta`) n'est alors plus nécessaire : on l'arrête.

## 2. Ce qui cache et ferme le temps de travail (rôle `core`)

### Backend (`HRM-BACKEND-grt`)

| Fichier | Ce qui a été fait |
| --- | --- |
| `brand/client.json` et `deploy/grt/brand/client.json` | ajout de `"appRole": "core"` (c'est LA ligne qui cache le temps de travail) |
| `src/common/modules/app-role.ts` (nouveau) | lit le rôle : `APP_ROLE` du `.env`, sinon `appRole` du fichier, sinon `full` |
| `src/common/modules/modules.config.ts` | `getEnabledModules` : rôle `core` retire le module `time` (donc 404 sur toutes les routes `/api/time/...` par le garde `ModuleGuard` existant) ; rôle `ta` l'ajoute |
| `src/config/client-file.ts` | le champ `appRole` est reconnu dans `brand/client.json` |
| `src/modules/app-config/app-config.controller.ts` | `GET /api/config/public` renvoie aussi `appRole` (le frontend s'en sert) |
| `src/modules/rbac/permission.controller.ts` | en rôle `core`, les droits `TEMPS_*` restent proposés dans l'écran des droits (on les donne depuis l'application principale, même si le temps de travail y est caché) |
| `src/modules/notification/notification-scope.ts` (nouveau) et `notification.service.ts` | en rôle `core`, la cloche (liste, badge, tout marquer comme lu, marquer une) ignore les notifications du temps de travail ; elles sont reconnues par le type `time` ou par un lien `/hr/time`, `/employee/time`, `/my-space/time` |
| `src/modules/time/alerts/overtime-alert.service.ts`, `time/entries/time-entry.service.ts`, `time/morpho/morpho.service.ts` | les notifications créées par le temps de travail portent le type `time` (avant : `system`) |

Au retour : les notifications `time` déjà créées restent en base avec ce type. En rôle `full` elles s'affichent normalement avec l'icône « système » (le frontend ne connaît pas le type `time` et retombe sur « système »). Rien à corriger.

### Frontend (`HRM-grt`)

| Fichier | Ce qui a été fait |
| --- | --- |
| `src/config/features.ts` | lit `appRole` ; `applyEnabledModules(modules, features, appRole)` ; en `core` le module `time` n'est pas dans la liste du serveur, donc `TIME_MODULE_ENABLED` est faux : le menu et les écrans du temps de travail disparaissent (et le routeur redirige `/hr/time` vers le tableau de bord, comportement déjà existant) |
| `src/config/appConfig.ts` | passe `appRole` à `applyEnabledModules` |

Aucun autre fichier du frontend n'intervient pour cacher le temps de travail : le masquage repose sur `TIME_MODULE_ENABLED`, qui existait déjà. Au retour rapide (section 1), il redevient vrai tout seul.

## 3. Ce qui sert seulement à l'application Temps de travail (rôle `ta`)

À supprimer ou garder au retour : ces éléments ne s'activent que si le rôle est `ta`, ils n'ont aucun effet en `core` ni en `full`. On peut les laisser en place sans risque.

### Backend
- `src/common/modules/app-role.guard.ts` (nouveau) et son enregistrement dans `src/app.module.ts` (`AppRoleGuard`) : en rôle `ta`, refuse (403, code `APP_READ_ONLY`) toute écriture hors de `/auth`, `/time`, `/notifications`.
- `src/modules/leave-transaction/accrual-scheduler.service.ts` : en rôle `ta`, les acquisitions mensuelles de congés ne tournent pas (au démarrage et chaque nuit).
- Tests : `src/common/modules/app-role.spec.ts`, `src/modules/notification/notification-scope.spec.ts`.
- `deploy/grt/INSTALLATION.md` : section 8 « Deux déploiements du même code ».

### Frontend
- `src/config/features.ts` : `APP_READ_ONLY`, `IS_TA_APP`, `permissionAllowedHere` (retire en `ta` les droits de modification de la structure, des employés et des congés).
- `src/stores/auth.ts` : `hasPermission` et `hasAnyPermission` passent par `permissionAllowedHere`.
- `src/components/AppRoleBanner.vue` (nouveau) et `src/layouts/DashboardLayout.vue` : bandeau « lecture seule » en `ta`.
- `src/components/AppSidebar.vue`, `src/views/time/timeTabs.ts` (nouveau), `src/views/time/TimeWorkView.vue` : en `ta`, groupe « Temps de travail » dans le menu (un élément par écran, plus d'onglets) ; planning, soldes, demandes et classification masqués.
- `src/views/calendar/CalendarView.vue` : en `ta`, calendrier et jours fériés en lecture seule, onglet des types de congé masqué.
- `src/components/time/TimeWeekCard.vue` : en `ta`, pas de lien « Modifier les horaires ».
- `src/config/features.spec.ts` (nouveau).

- `src/config/client-file.ts` : variable `BRAND_DIR` (dossier de marque propre au déploiement) et `deploy/grt/brand-ta/client.json` : marque neutre « Temps de travail », sans logo ni thème Congélo, pour l'application Temps de travail. Au retour, retirer `BRAND_DIR` du `.env` de cette application (ou l'arrêter).

## 4. Si on veut aussi retirer le code (retour complet)

Facultatif, le retour rapide suffit. Dans cet ordre :
1. Remettre `brand/client.json` et `deploy/grt/brand/client.json` comme avant (retirer `appRole`).
2. Supprimer `app-role.ts`, `app-role.guard.ts`, `notification-scope.ts` et leurs tests, puis retirer leurs appels : `modules.config.ts`, `client-file.ts`, `app-config.controller.ts`, `permission.controller.ts`, `notification.service.ts` (retirer `notificationScope()` des 4 requêtes), `accrual-scheduler.service.ts`, `app.module.ts`.
3. Remettre `type: 'system'` dans les trois fichiers du temps de travail (facultatif).
4. Côté frontend, retirer `appRole`/`APP_READ_ONLY`/`permissionAllowedHere` de `features.ts`, `appConfig.ts`, `auth.ts`, puis le bandeau, les changements de `AppSidebar.vue`, `TimeWorkView.vue` (revenir à `TABS` locaux ou garder `timeTabs.ts`), `CalendarView.vue`, `TimeWeekCard.vue`.
5. Le plus simple pour 2 et 4 : `git revert` des commits correspondants une fois qu'ils existent.

## 5. Vérifications faites avant d'écrire cette note

- Test HTTP sur une copie de la base : en `core`, les routes `/api/time/...` répondent 404 ; en `ta`, les écritures hors temps de travail répondent 403.
- Notifications : chaque application ne voit que les siennes, « tout marquer comme lu » ne touche pas celles de l'autre.
- 662 tests backend et 80 tests frontend passaient avant le filtre des notifications ; les tests des modules notification, temps et configuration (344) passent après.
- Au moment de cette note, ces changements ne sont pas encore committés.
