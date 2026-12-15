# Nommage et organisation des branches

Ce document explique comment les branches Git sont nommées et à quoi elles servent, pour les trois applications que nous développons.

## Le principe

Un seul code de base, plusieurs applications. Chaque application a sa propre branche de recette, dont le nom dit clairement de quelle application il s'agit. Une branche de recette n'est jamais appelée simplement `qa`.

| Type de branche | Forme du nom | Rôle |
|---|---|---|
| Recette d'une application | `qa-<application>` | Branche de référence de l'application : tout ce qui y est fusionné est testé et prêt à être livré |
| Développement d'un module | `dev-<module>` | Travail en cours sur un module précis, fusionné ensuite dans la branche de recette |
| Livraison | `main` | État livré au client (ancien modèle, conservé pour GDP) |
| Outils | `claude/...`, `worktree-...` | Branches temporaires des outils, à ignorer |

## Les applications

| Application | Branche de recette | Dépôts (projet Azure) |
|---|---|---|
| HRM générique (le produit, pour tous les clients) | `qa-hrm-generique` | `P247_HRM_HV_API` et `P247_HRM_HV_APP` (projet RND) |
| Congelo GRT (le générique avec la marque Congelo et le module Temps) | `qa-congelo-grt` | mêmes dépôts que le générique |
| Temps de travail GRT (même code que Congelo, rôle `ta`) | `qa-temps-de-travail-grt` | mêmes dépôts que le générique |
| Congelo GDP (première application, avant le générique) | `qa-congelo-gdp` | `P247_HRM_GDP_API` et `P247_HRM_GDP_APP` (projet GDP) |

Chaque dépôt existe en deux parties : l'API (backend) et l'APP (frontend). Les branches portent le même nom dans les deux.

## Qui hérite de qui

```
qa-hrm-generique            le produit, pour tous
   └── qa-congelo-grt       le produit + marque Congelo + module Temps
          └── qa-temps-de-travail-grt   même code, rôle d'instance "ta"

qa-congelo-gdp              application GDP, historique séparé du générique
```

- Un changement qui concerne **tout le monde** se fait dans la branche la plus haute (`qa-hrm-generique`), puis il est repris dans les branches filles.
- Un changement qui concerne **GRT seulement** va dans `qa-congelo-grt`.
- Un changement qui concerne **le temps de travail seulement** va dans `qa-temps-de-travail-grt`.
- Les congés, par exemple, ne sont pas portés sur `qa-temps-de-travail-grt` : cette application ne gère pas les congés.
- GDP a son propre historique. On n'y fusionne jamais le travail du générique ou de GRT : on reprend uniquement les commits voulus.

## Les branches de développement par module

| Branche | Module | Dépôt |
|---|---|---|
| `dev-admin-module` | Administration du personnel, branche déployée chez GDP | GDP |
| `dev-recrutement-module` | Recrutement | GDP et générique |
| `dev-time-module` | Pointage et temps de travail | générique |
| `dev-ad-auth` | Connexion Active Directory | GDP |

Règle : on ne pousse **jamais** sur `dev-admin-module` sans accord préalable, car le DevOps redéploie à partir de cette branche.

## Comment reprendre un changement d'une branche à l'autre

1. Développer et tester dans la branche concernée (la plus haute possible).
2. Reprendre les commits voulus dans la branche fille avec `git cherry-pick <commit>`.
3. Corriger les petits écarts (un fichier absent dans la branche fille, par exemple), vérifier que le typage et les tests passent.
4. Pousser sur GitHub puis sur Azure.

Un changement de base de données s'accompagne d'un script SQL rejouable, rangé dans le dossier `deploy` de l'application (`deploy/hv/v1.0.0`, `deploy/grt/v1.0.0`, `deploy/galana/v1.4.0`).

## Historique des renommages

- 03/12/2026 : `qa-grt` devient `qa-congelo-grt`.
- 15/12/2026 : `qa` devient `qa-hrm-generique` (générique) et `qa-congelo-gdp` (GDP).
