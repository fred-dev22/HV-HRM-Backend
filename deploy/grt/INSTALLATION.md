# Installation de Congélo

Fichier genere par `scripts/new-client.mjs` le 2026-11-07. Version livree : 1.0.0.

| Reglage | Valeur |
| --- | --- |
| Nom affiche | Congélo (court : Congélo) |
| Couleur principale | #006b3c |
| Logo | fourni (brand/) |
| Modules actifs | time |
| Adresse publique | <adresse publique de l'application> |
| Compte administrateur | admin@galana.mg |

## 1. Ce que le client doit preparer

1. Une base SQL Server **vide**, et un login SQL `db_owner` sur cette base.
2. Node.js 20 ou plus sur le serveur, et un mode d'hebergement (IIS + iisnode, ou service Windows derriere un reverse proxy).
3. Une adresse publique avec certificat HTTPS, qui sert le frontend et transmet `/api` au backend.
4. Pour les emails : une boite d'envoi Microsoft 365 (application Microsoft Entra avec la permission `Mail.Send`) OU un serveur SMTP du nom de domaine du client. Ils se saisissent dans l'application (engrenage de la barre noire > Messagerie), pas dans le `.env`. Pour les pieces jointes : un dossier du serveur, hors du dossier de l'application et sauvegarde, OU un site SharePoint (permission `Sites.ReadWrite.All`).

## 2. Base de donnees

Sur la base vide, dans cet ordre (chaque script est transactionnel) :

1. `v1.0.0/01-schema.sql`
2. `v1.0.0/02-seed.sql`
3. `v1.0.0/03-migration.sql` (script unique : messagerie, regime de conge annuel, interimaire du validateur direct, calcul des heures sup a la semaine, stockage des fichiers, regles du temps de travail, origine des saisies, validation hebdomadaire, sites, alerte heures supplementaires, calendriers par employe, chaine de validateurs de conge ; rejouable, il remet les reglages du temps a leur valeur de livraison)

Le compte administrateur est cree avec le mot de passe de `ADMIN-CREDENTIALS.txt`, a changer obligatoirement a la premiere connexion.

## 3. Backend

1. Sur un poste de build Windows (une seule fois, le meme paquet sert tous les clients) : `npm run build:iis` produit `dist/standalone/`.
2. Copier `dist/standalone/` sur le serveur.
3. Copier `deploy/grt/.env.generated` sur le serveur sous le nom `.env`, dans le repertoire de travail du processus, et le dossier `deploy/grt/brand/` (client.json + logo) a cote.
4. Renseigner dans `.env` : `DATABASE_URL`. L'envoi des emails et le stockage des fichiers ne se configurent PAS ici (voir la section 5).
5. Demarrer le backend (apres la base de donnees).

## 4. Frontend

1. Une seule construction pour tous les clients : `VITE_API_URL=/api npm run build` (adresse relative : le frontend appelle l'API sur son propre domaine).
2. Servir `dist/` sur <adresse publique de l'application> et transmettre `/api` (et `/socket.io`) au backend.
3. La marque, les couleurs, le logo et les modules viennent du backend (`GET /api/config/public`) : **aucune reconstruction** pour changer de client ou de modules.

## 5. Verifier

```bash
node scripts/check-instance.mjs <adresse publique de l'application>
```

Le script affiche la marque et les modules lus sur l'instance, puis controle que chaque module coupe repond bien 404 et que chaque module actif repond 401 (route protegee). Puis, a la main :

1. Ouvrir <adresse publique de l'application> : le nom, le logo et la couleur sont ceux de Congélo.
2. Se connecter avec le compte administrateur et changer le mot de passe.
3. Ouvrir l'engrenage de la barre noire > Messagerie : choisir Microsoft Graph ou SMTP, enregistrer, puis envoyer un email de test (tant que ce n'est pas fait, aucun email ne part et une bande d'alerte s'affiche).
4. Regime de conge annuel (calendaire 32 j / ouvrables 26 j) : creer deux types de conge annuel, chacun avec le critere « Regime de congé annuel » (Calendaire uniquement / Ouvrables uniquement), puis renseigner le regime de chaque employe (fiche employe ou colonne « Régime de congé annuel » de l'import). Chaque employe recoit et voit alors le type de son regime.
5. Ouvrir l'engrenage de la barre noire > Stockage : choisir un dossier du serveur (le compte qui execute l'application doit pouvoir y ecrire) ou SharePoint, enregistrer, puis tester (tant que ce n'est pas fait, aucun fichier ne peut etre envoye).
6. Creer un employe avec un compte : l'email d'accueil doit arriver, au nom de Congélo.

## 6. Activer ou couper un module plus tard

Modifier la liste `modules` de `brand/client.json` (valeurs : missions_expenses, recruitment, training, deadlines, time, payroll, reports). Pas de redemarrage : le serveur relit le fichier des qu'il change, le frontend suit au prochain chargement, et les routes du module coupe repondent 404.

## 7. Changer la marque plus tard

Modifier `brand/client.json` (nom, couleurs, logo) et remplacer le fichier du logo. Meme principe : aucun redemarrage, aucune reconstruction du frontend. Le `.env` ne contient ni marque ni module.

## 8. Deux deploiements du meme code : application principale et Temps de travail

Le meme code (meme version, memes fichiers) peut etre installe **deux fois**, sur **la meme base de donnees**, avec un role different. Les deux installations utilisent les **memes identifiants de connexion** : le meme `DATABASE_URL` et le meme `JWT_SECRET` dans leur `.env`. Un compte cree d'un cote existe de l'autre, avec le meme mot de passe.

| Installation | Role (`APP_ROLE` dans le `.env`, ou `appRole` dans `brand/client.json`) | Ce qu'elle fait |
| --- | --- | --- |
| Application principale (Congelo) | `core` (valeur livree dans `brand/client.json`) | Conges, employes, structure, calendriers, droits. Le temps de travail est **cache** dans le menu et **ferme** : toute route `/api/time/...` repond 404, meme pour un appel direct a l'API. Les droits `TEMPS_*` restent proposes dans l'ecran des droits : c'est ici qu'on les donne. |
| Application Temps de travail | `ta` | Saisies de temps, validation, feuilles, export paie, configuration du pointage. Structure, employes, calendriers, jours feries et conges sont **visibles mais en lecture seule** : toute ecriture hors du temps de travail repond 403 avec le message "Cette application est en lecture seule pour cette donnee". Les taches des conges (acquisitions mensuelles) n'y tournent pas. |

Regles a respecter :

- Sur la branche `qa-temps-de-travail-grt`, le dossier `brand/` est deja celui du Temps de travail (nom, logo, couleurs, `"appRole": "ta"`) : il est embarque dans `dist/standalone/brand` par `npm run build:iis`. Le `.env` de cette installation ne contient donc que `DATABASE_URL`, `JWT_SECRET` et son port (ni `APP_ROLE` ni `BRAND_DIR`). `BRAND_DIR` et `deploy/grt/brand-ta` ne servent que pour installer le Temps de travail depuis le code de `qa-congelo-grt`.
- `APP_ROLE` du `.env` l'emporte sur `appRole` de `brand/client.json` ; sans l'un ni l'autre, l'application fait tout (role `full`, comme avant).
- Un seul des deux deploiements joue les migrations de la base (celui de l'application principale). Les migrations sont **additives** : on ajoute, on ne supprime ni ne renomme une colonne utilisee par l'autre application. Ordre de mise a jour : la base d'abord, puis les deux applications.
- Chaque installation a son propre port, son propre dossier et son propre site IIS. Une restauration de la base ramene les deux applications en arriere en meme temps.
- Verifier : sur l'application principale, `GET /api/config/public` renvoie `"appRole":"core"` et aucun module `time` ; sur l'application Temps de travail, `"appRole":"ta"` et le module `time`.

> Le mot de passe temporaire de l'administrateur a ete genere. Il est dans `ADMIN-CREDENTIALS.txt`, a communiquer par un canal sur puis a supprimer.
