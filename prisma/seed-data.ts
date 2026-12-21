// Donnees d'amorcage partagees entre seed.ts (execution via Prisma, en dev)
// et export-seed-sql.ts (generation du script SQL livre aux clients dont on
// n'administre pas le serveur — voir deploy/README.md). Source unique : sans
// ce module, le catalogue aurait fini par diverger entre ce qui tourne chez
// nous et ce qu'on envoie chez eux, sans que rien ne le signale.

import { seedBrand } from './brand-seed';

// Compte administrateur initial : valeurs lues de l'environnement (voir
// brand-seed.ts), jamais ecrites en dur pour un client.
const BRAND_SEED = seedBrand();
export const ADMIN_EMAIL = BRAND_SEED.adminEmail;
export const ADMIN_PASSWORD = BRAND_SEED.adminPassword;
export const ADMIN_EMPLOYEE_NUMBER = BRAND_SEED.adminEmployeeNumber;
export const ADMIN_FIRST_NAME = BRAND_SEED.adminFirstName;
export const ADMIN_LAST_NAME = BRAND_SEED.adminLastName;
export const ADMIN_FULL_NAME = BRAND_SEED.adminFullName;

// Catalogue fixe des permissions — jamais modifiable depuis l'UI, seule
// l'association Categorie <-> Permission l'est (ecran Configuration > Catégories).
export const PERMISSIONS: { Code: string; Label: string; Module: string }[] = [
  { Code: 'CONGE_VOIR_EQUIPE', Label: "Voir les demandes de congé de son équipe", Module: 'Congés' },
  { Code: 'CONGE_VOIR_TOUT', Label: 'Voir toutes les demandes de congé', Module: 'Congés' },
  { Code: 'CONGE_VALIDER', Label: 'Valider / rejeter une demande de congé', Module: 'Congés' },
  { Code: 'CONGE_SUPPRIMER', Label: 'Supprimer définitivement une demande de congé', Module: 'Congés' },
  { Code: 'CONGE_CREER_POUR_AUTRE', Label: 'Créer une demande de congé pour un autre employé', Module: 'Congés' },
  { Code: 'CONGE_MODIFIER_VALIDE', Label: 'Modifier ou annuler un congé déjà validé', Module: 'Congés' },

  { Code: 'MISSION_VOIR_EQUIPE', Label: "Voir les ordres de mission de son équipe", Module: 'Missions' },
  { Code: 'MISSION_VOIR_TOUT', Label: 'Voir tous les ordres de mission', Module: 'Missions' },
  { Code: 'MISSION_VALIDER', Label: 'Valider / rejeter un ordre de mission', Module: 'Missions' },
  { Code: 'MISSION_SUPPRIMER', Label: 'Supprimer définitivement un ordre de mission', Module: 'Missions' },
  { Code: 'MISSION_CREER_POUR_AUTRE', Label: 'Créer un ordre de mission pour un autre employé', Module: 'Missions' },

  { Code: 'FRAIS_VOIR_EQUIPE', Label: "Voir les notes de frais de son équipe", Module: 'Notes de frais' },
  { Code: 'FRAIS_VOIR_TOUT', Label: 'Voir toutes les notes de frais', Module: 'Notes de frais' },
  { Code: 'FRAIS_VALIDER', Label: 'Valider / rejeter une note de frais', Module: 'Notes de frais' },
  { Code: 'FRAIS_SUPPRIMER', Label: 'Supprimer définitivement une note de frais', Module: 'Notes de frais' },
  { Code: 'FRAIS_CREER_POUR_AUTRE', Label: 'Créer une note de frais pour un autre employé', Module: 'Notes de frais' },

  { Code: 'EMPLOYE_VOIR_EQUIPE', Label: 'Voir la fiche des employés de son équipe', Module: 'Employés' },
  { Code: 'EMPLOYE_VOIR_TOUT', Label: 'Voir la fiche de tous les employés', Module: 'Employés' },
  { Code: 'EMPLOYE_CREER', Label: 'Créer un employé', Module: 'Employés' },
  { Code: 'EMPLOYE_MODIFIER', Label: 'Modifier un employé', Module: 'Employés' },
  { Code: 'EMPLOYE_DESACTIVER', Label: 'Désactiver un employé', Module: 'Employés' },
  { Code: 'EMPLOYE_SUPPRIMER', Label: 'Supprimer définitivement un employé', Module: 'Employés' },
  { Code: 'EMPLOYE_COMPTE_CREER', Label: "Créer un compte d'accès système pour un employé", Module: 'Employés' },
  { Code: 'EMPLOYE_PERMISSION_GERER', Label: 'Gérer les permissions individuelles des employés', Module: 'Employés' },

  { Code: 'ENTITE_VOIR', Label: "Voir la structure organisationnelle", Module: 'Entités' },
  { Code: 'ENTITE_CREER', Label: 'Créer une entité', Module: 'Entités' },
  { Code: 'ENTITE_MODIFIER', Label: 'Modifier une entité', Module: 'Entités' },
  { Code: 'ENTITE_SOUMETTRE', Label: 'Soumettre une entité pour approbation', Module: 'Entités' },
  { Code: 'ENTITE_APPROUVER', Label: 'Approuver / rejeter une entité', Module: 'Entités' },
  { Code: 'ENTITE_DESACTIVER', Label: 'Désactiver une entité', Module: 'Entités' },
  { Code: 'ENTITE_SUPPRIMER', Label: 'Supprimer définitivement une entité', Module: 'Entités' },

  { Code: 'CATEGORIE_GERER', Label: 'Gérer les catégories et leurs permissions', Module: 'Administration' },

  { Code: 'CONFIG_PREFERENCES', Label: "Configurer les préférences de l'entreprise (devise, langue, nombres)", Module: 'Configuration' },
  { Code: 'CONFIG_CALENDRIER', Label: 'Configurer le calendrier', Module: 'Configuration' },
  { Code: 'CONFIG_JOURS_FERIES', Label: 'Configurer les jours fériés', Module: 'Configuration' },
  { Code: 'CONFIG_TYPES_CONGE', Label: 'Configurer les types de congé', Module: 'Configuration' },
  { Code: 'CONFIG_CATEGORIES_EMPLOYE', Label: 'Configurer les catégories employé', Module: 'Configuration' },
  { Code: 'CONFIG_FRAIS_MISSION', Label: 'Configurer les types et configs de frais / mission', Module: 'Configuration' },
  { Code: 'CONFIG_METIERS_POSTES', Label: 'Configurer les métiers et postes', Module: 'Configuration' },

  { Code: 'RAPPORT_VOIR', Label: 'Voir les rapports', Module: 'Rapports' },
  { Code: 'RAPPORT_EXPORTER', Label: 'Exporter les rapports', Module: 'Rapports' },

  // Module Recrutement — volontairement minimal (retour client du 05/09 :
  // "je vois juste deux permission... et la permission recrutement qui permet
  // de tout faire la-bas"). Une seule permission ouvre tout le module ; qui
  // voit le menu peut tout y faire (pas de circuit "approuver / refuser une
  // offre"). Les deux autres concernent uniquement l'expression de besoin,
  // exposee cote espace Administration pour que les managers/departements
  // puissent demander un poste sans acces au module.
  { Code: 'RECRUTEMENT_ACCES', Label: 'Accéder au module Recrutement (tout faire)', Module: 'Recrutement' },
  { Code: 'RECRUTEMENT_BESOIN_VOIR', Label: 'Voir les expressions de besoin en recrutement', Module: 'Administration' },
  { Code: 'RECRUTEMENT_BESOIN_EXPRIMER', Label: 'Exprimer un besoin en recrutement', Module: 'Administration' },

  // Module Formation : meme principe que le Recrutement, une seule permission
  // ouvre tout le module (catalogue, sessions, inscriptions, evaluations,
  // prestataires, budget).
  { Code: 'FORMATION_ACCES', Label: 'Accéder au module Formation (tout faire)', Module: 'Formation' },

  // Module Competences et carrieres : meme principe, une seule permission.
  { Code: 'COMPETENCE_ACCES', Label: 'Accéder au module Compétences et carrières (tout faire)', Module: 'Compétences' },
  { Code: 'COMPETENCE_VALIDER', Label: 'Valider le référentiel de compétences', Module: 'Compétences' },

  // Module Temps de travail (pointage, saisies de temps, heures supplementaires).
  // Meme principe que Recrutement : TEMPS_ACCES ouvre toute l'administration du
  // module (import pointeuse, reglages, calcul, export Sage). TEMPS_SAISIR est
  // l'espace employe (mes saisies, ma feuille de temps) ; TEMPS_VALIDER permet
  // de traiter les saisies de son equipe (circuit de validation du HRM).
  { Code: 'TEMPS_ACCES', Label: 'Accéder au module Temps de travail (tout faire)', Module: 'Temps de travail' },
  { Code: 'TEMPS_SAISIR', Label: 'Saisir ses temps (missions, réunions, panier, permanence)', Module: 'Administration' },
  { Code: 'TEMPS_VALIDER', Label: 'Valider les saisies de temps de son équipe', Module: 'Administration' },
];

export const VALIDATEUR_PERMISSIONS = [
  'CONGE_VOIR_EQUIPE', 'CONGE_VALIDER',
  'MISSION_VOIR_EQUIPE', 'MISSION_VALIDER',
  'FRAIS_VOIR_EQUIPE', 'FRAIS_VALIDER',
  'EMPLOYE_VOIR_EQUIPE',
  // Un manager peut exprimer un besoin en recrutement pour son equipe et
  // suivre ses demandes (espace Administration) — mais pas acceder au module.
  'RECRUTEMENT_BESOIN_VOIR', 'RECRUTEMENT_BESOIN_EXPRIMER',
  // Saisir ses temps et valider ceux de son equipe (module Temps de travail).
  'TEMPS_SAISIR', 'TEMPS_VALIDER',
];

export const ADMIN_RH_PERMISSIONS = [
  ...VALIDATEUR_PERMISSIONS,
  'CONGE_VOIR_TOUT', 'MISSION_VOIR_TOUT', 'FRAIS_VOIR_TOUT',
  // Creer une demande au nom d'un autre employe : RH et DRH uniquement.
  'CONGE_CREER_POUR_AUTRE', 'MISSION_CREER_POUR_AUTRE', 'FRAIS_CREER_POUR_AUTRE',
  // Modifier ou annuler un conge deja valide (GDP, 11/12) : RH et DRH uniquement.
  'CONGE_MODIFIER_VALIDE',
  'EMPLOYE_VOIR_TOUT', 'EMPLOYE_CREER', 'EMPLOYE_MODIFIER', 'EMPLOYE_DESACTIVER', 'EMPLOYE_COMPTE_CREER',
  'ENTITE_VOIR', 'ENTITE_CREER', 'ENTITE_MODIFIER', 'ENTITE_SOUMETTRE',
  'CONFIG_PREFERENCES', 'CONFIG_CALENDRIER', 'CONFIG_JOURS_FERIES', 'CONFIG_TYPES_CONGE', 'CONFIG_CATEGORIES_EMPLOYE', 'CONFIG_FRAIS_MISSION', 'CONFIG_METIERS_POSTES',
  'RAPPORT_VOIR', 'RAPPORT_EXPORTER',
  // Le RH mene le recrutement de bout en bout.
  'RECRUTEMENT_ACCES',
  // Et la formation (catalogue, sessions, inscriptions, budget).
  'FORMATION_ACCES',
  // Et le referentiel de competences.
  'COMPETENCE_ACCES',
  // Et le temps de travail (import pointeuse, reglages, calcul, export Sage).
  'TEMPS_ACCES',
];

export const DIRECTEUR_RH_PERMISSIONS = [
  ...ADMIN_RH_PERMISSIONS,
  'ENTITE_APPROUVER', 'ENTITE_DESACTIVER',
  'EMPLOYE_PERMISSION_GERER', 'CATEGORIE_GERER',
  // Approuve, retourne ou refuse le referentiel de competences soumis par la RH.
  'COMPETENCE_VALIDER',
  // Suppression definitive (Lot I) — reservee au palier le plus eleve : plus
  // severe qu'une desactivation, non reversible depuis l'app.
  'CONGE_SUPPRIMER', 'MISSION_SUPPRIMER', 'FRAIS_SUPPRIMER', 'EMPLOYE_SUPPRIMER', 'ENTITE_SUPPRIMER',
];

// Catalogue configurable des categories d'employe (voir decision du 29/07 :
// "role et categorie c'est la meme chose" — une seule table qui porte a la
// fois le taux de frais/perdiem (ExpenseConfig) ET le paquet de permissions
// copie au user cree pour un employe de cette categorie). Librement
// modifiable/ajoutable ensuite depuis l'ecran Configuration > Classification —
// ceci n'est qu'un point de depart : les 4 memes paliers que l'ancien systeme
// de roles mock cote front (employee/validator/hr_admin/hr_director, voir
// decision du 29/07).
export const CATEGORIES: { Code: string; Name: string; Permissions: string[] }[] = [
  // Un employe saisit ses temps (module Temps de travail) ; sans effet si le
  // module est coupe (la permission n'apparait alors pas dans l'ecran des droits).
  { Code: 'EMPLOYE', Name: 'Employé', Permissions: ['TEMPS_SAISIR'] },
  { Code: 'MANAGER', Name: 'Manager', Permissions: VALIDATEUR_PERMISSIONS },
  { Code: 'ADMIN-RH', Name: 'RH', Permissions: ADMIN_RH_PERMISSIONS },
  { Code: 'DIRECTEUR-RH', Name: 'Directeur RH', Permissions: DIRECTEUR_RH_PERMISSIONS },
];

// Entite racine creee au bootstrap — le responsable n'est PAS force sur
// l'admin technique, il doit etre choisi deliberement depuis la fiche entite
// (le boss n'est pas forcement le compte qui a lance le seed).
export const ROOT_ORGANIZATION_UNIT = {
  Code: 'DG',
  Name: 'Direction Generale',
  Type: 'Direction',
  Status: 'Active',
};

// Type de frais systeme "Autre" — secours par defaut toujours disponible dans
// le dropdown "Categorie" d'une ligne de mission/note de frais, meme si la
// configuration a oublie un cas (decision du 12/08).
export const EXPENSE_TYPE_AUTRE = {
  Code: 'AUTRE',
  Name: 'Autre',
  Unit: 'PerItem',
};

// Donnees de reference du module Temps de travail, reprises du systeme Pointage
// (migrations SeedAttendanceCodes, AddSageTypeCodeToAttendanceType,
// CreatePayrollSettings, CreatePermanenceRates). Rejouees a chaque seed par
// upsert : on ne ressert jamais une valeur deja modifiee par le client.
export const TIME_ATTENDANCE_TYPES: { Name: string; Description?: string; SageTypeCode: number; Codes: string[] }[] = [
  {
    Name: 'Heures Supplémentaires',
    Description: "Il s'agit des heures travaillées en dehors des 40 heures hebdomadaires prévues",
    SageTypeCode: 255,
    Codes: ['HS01', 'HS02', 'HS03', 'HS04', 'HS09', 'HS10'],
  },
  { Name: 'Panier', Description: '8 heures de travail continu sur une journée constituent un panier', SageTypeCode: 0, Codes: ['30900'] },
  { Name: 'Permanence', SageTypeCode: 3, Codes: ['2210'] },
];

// Les reglages d'usine vivent dans src : le serveur en a besoin pour completer la base d'un client deja installe.
export { TIME_SETTINGS } from '../src/modules/time/settings/time-setting-defaults';

export const TIME_PERMANENCE_RATES: { DayType: string; Amount: number }[] = [
  { DayType: 'OUVRABLE', Amount: 5000 },
  { DayType: 'SAMEDI', Amount: 8000 },
  { DayType: 'DIMANCHE_FERIE', Amount: 9000 },
];
