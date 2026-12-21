# Module Paie : points d'ombre a trancher

Liste des zones floues, conflits avec l'existant et questions ouvertes sur la spec de la Paie (PAY-001 a PAY-012), a evoquer avec l'equipe et l'auteur de la spec. On ajoute un point a chaque fois qu'on en trouve un.

| # | Sujet | Reference spec | Statut |
|---|-------|----------------|--------|
| 1 | Convention collective et horaires de travail (double source avec le module Temps) | PAY-003.01, CA-032 | A trancher |

---

## 1. Convention collective et horaires de travail

Source : PAY-003.01 (page 11).

### Le constat

L'entete de la convention collective demande de saisir, en plus du type de paiement :

- Heure ou regime de travail
- Heure de debut
- Duree de pause
- Nombre d'heures par jour
- Grille des heures supplementaires

Or ces informations existent deja dans le systeme, dans le module Temps (Time and Attendance) :

- heures requises et heures travaillees par jour par employe
- heures supplementaires par code de paie
- sites de travail, temps de trajet et de changement
- corrections de journee et validation hebdomadaire des heures

La spec le dit elle-meme (CA-032 et le perimetre en debut de document) : la paie doit **recuperer** les heures validees dans Time and Attendance, pas les gerer.

### Le probleme

Si la convention stocke son propre regime de travail, on a deux sources de verite pour la meme information :

- une modification dans l'un ne se repercute pas dans l'autre
- la paie peut calculer sur des heures differentes de celles validees dans Temps
- les RH doivent saisir deux fois le meme horaire

### Proposition

1. La convention ne stocke pas l'horaire. Elle garde le **type de paiement** (Horaire ou Mensuel) et la **grille des heures supplementaires**.
2. Les champs regime, heure de debut, pause et heures par jour sont **lus depuis le module Temps**, en lecture seule, ou retires de la convention.
3. La paie consomme uniquement les heures **validees** par Temps, comme le demande CA-032.

### Questions

- Le regime de travail est-il porte par l'employe, par le site ou par la convention dans le module Temps ?
- Souhaite-t-on garder ces champs dans la convention uniquement comme valeurs par defaut, ou les retirer completement ?
- La grille des heures supplementaires de la convention doit-elle correspondre aux codes de paie deja definis dans Temps (`TimeAttendanceCode`) ?
- Pour un salarie mensuel, la paie a-t-elle besoin des heures de Temps, ou seulement des absences et des heures supplementaires ?

### Impact sur la maquette et les stories

La maquette (`HRM/src/views/payroll/PayrollAgreementsView.vue`) suit la spec a la lettre et affiche ces champs dans la convention. Selon la decision, ils seront remplaces par un bloc en lecture seule "Horaire herite du module Temps".

Story Azure concernee : 13653 (parametrage, rubriques, grilles, conventions), a preciser apres la decision.

### Decision

_A remplir apres le call._
