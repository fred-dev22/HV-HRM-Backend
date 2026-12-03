import { Prisma } from '../../../prisma/generated/client';
import { AppRole, getAppRole } from '../../common/modules/app-role';

// Les deux deploiements (application principale et application Temps de travail) partagent la
// table Notification : chacun ne montre, ne compte et ne marque comme lues QUE ses propres
// notifications. Sinon la cloche de l'une afficherait celles de l'autre, et "tout marquer comme lu"
// ici effacerait les alertes de l'autre.
//
// Une notification du temps de travail porte le type 'time'. Celles creees avant ce type etaient de
// type 'system' : on les reconnait a leur lien (ecrans du temps de travail).
const TIME_LINK_PREFIXES = ['/hr/time', '/employee/time', '/my-space/time'];

const timeLinks: Prisma.NotificationWhereInput[] = TIME_LINK_PREFIXES.map((p) => ({ Href: { startsWith: p } }));

const timeNotification: Prisma.NotificationWhereInput = { OR: [{ Type: 'time' }, ...timeLinks] };

// Le contraire, ecrit a la main : en SQL, NOT (Href LIKE '/hr/time%') vaut NULL quand Href est nul, et la
// ligne serait ecartee. Or beaucoup de notifications n'ont pas de lien : elles doivent rester visibles.
const notTimeNotification: Prisma.NotificationWhereInput = {
  AND: [{ Type: { not: 'time' } }, { OR: [{ Href: null }, { NOT: { OR: timeLinks } }] }],
};

/**
 * Filtre a ajouter a toute lecture ou mise a jour des notifications d'une personne.
 *  - full : tout (une seule application)
 *  - core : tout sauf le temps de travail
 *  - ta   : le temps de travail seulement
 */
export function notificationScope(role: AppRole = getAppRole()): Prisma.NotificationWhereInput {
  if (role === 'core') return notTimeNotification;
  if (role === 'ta') return timeNotification;
  return {};
}
