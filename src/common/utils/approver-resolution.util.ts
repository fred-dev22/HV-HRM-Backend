import { PrismaService } from '../../prisma/prisma.service';

// Regle unique de resolution des validateurs, partagee par les conges, les
// missions et les notes de frais (retour client du 04/11 : l'interimaire doit
// pouvoir valider a tout moment, pas seulement pendant un conge approuve du
// titulaire).
//
// Quand un validateur a un interimaire, celui-ci recoit la demande en meme temps
// que le titulaire, a tout moment. L'un ou l'autre peut decider : la decision
// enregistre qui a agi et la demande sort de la liste de l'autre.

export interface ApproverSpec {
  EmployeeId: string;
  InterimEmployeeId: string | null;
}

export interface ResolvedApprovers {
  // Destinataire principal : porte le lien de validation par email et
  // ApprovalDecision.ValidatedByEmployeeId a la creation de l'etape.
  primary: string;
  // Tous ceux qui peuvent decider (primary en premier).
  all: string[];
}

export function resolveApprovers(spec: ApproverSpec): ResolvedApprovers {
  const interim = spec.InterimEmployeeId;
  if (!interim || interim === spec.EmployeeId) return { primary: spec.EmployeeId, all: [spec.EmployeeId] };
  return { primary: spec.EmployeeId, all: [spec.EmployeeId, interim] };
}

// Premier niveau dont le validateur principal n'est pas le demandeur : un
// validateur ne doit jamais rester bloque en attente de sa propre validation.
// Le demandeur est exclu des co-validateurs. undefined si tous les niveaux
// restants resolvent au demandeur (approbation automatique).
export function findApplicableStep<T extends ApproverSpec & { StepOrder: number }>(
  sortedMembers: T[],
  requesterEmployeeId: string,
): { member: T; approverId: string; coApproverIds: string[] } | undefined {
  for (const member of sortedMembers) {
    const { primary, all } = resolveApprovers(member);
    if (primary === requesterEmployeeId) continue;
    return { member, approverId: primary, coApproverIds: all.filter((id) => id !== primary && id !== requesterEmployeeId) };
  }
  return undefined;
}

export function canDecide(resolved: ResolvedApprovers, employeeId: string): boolean {
  return resolved.all.includes(employeeId);
}

// Validateur direct (Employee.DirectValidatorId) : son interimaire est porte par
// sa propre fiche employe (ValidatorInterimId).
export async function directValidatorSpec(
  prisma: Pick<PrismaService, 'employee'>,
  validatorId: string,
): Promise<ApproverSpec> {
  const v = await prisma.employee.findUnique({ where: { Id: validatorId }, select: { ValidatorInterimId: true } });
  return { EmployeeId: validatorId, InterimEmployeeId: v?.ValidatorInterimId ?? null };
}

// Chaine de validation portee par la fiche d'un employe (mode "Validateur direct") :
// N+1 = Employee.DirectValidatorId, puis N+2 a N+4 = EmployeeValidatorLevel. Sans
// N+1 il n'y a pas de chaine (les niveaux orphelins sont ignores), et la chaine
// s'arrete au premier trou.
export function buildValidatorChain(
  directValidatorId: string | null,
  levels: Array<{ StepOrder: number; ValidatorEmployeeId: string }>,
): string[] {
  if (!directValidatorId) return [];
  const chain = [directValidatorId];
  for (const level of levels.slice().sort((a, b) => a.StepOrder - b.StepOrder)) {
    if (level.StepOrder !== chain.length + 1) break;
    chain.push(level.ValidatorEmployeeId);
  }
  return chain;
}

// Les niveaux de la chaine d'un employe, prets pour findApplicableStep : un niveau
// par validateur (StepOrder 1 a 4) avec l'interimaire porte par sa fiche.
export async function directValidatorChainSpecs(
  prisma: Pick<PrismaService, 'employee'>,
  employeeId: string,
): Promise<Array<ApproverSpec & { StepOrder: number }>> {
  const employee = await prisma.employee.findUnique({
    where: { Id: employeeId },
    select: {
      DirectValidatorId: true,
      validatorLevels: { select: { StepOrder: true, ValidatorEmployeeId: true } },
    },
  });
  const ids = buildValidatorChain(employee?.DirectValidatorId ?? null, employee?.validatorLevels ?? []);
  if (ids.length === 0) return [];
  const validators = await prisma.employee.findMany({
    where: { Id: { in: ids } },
    select: { Id: true, ValidatorInterimId: true, IsSystem: true },
  });
  const interimOf = new Map(validators.map((v) => [v.Id, v.ValidatorInterimId]));
  // Le compte systeme n'est jamais validateur (donnee ancienne) : la chaine s'arrete avant lui.
  const systemIds = new Set(validators.filter((v) => v.IsSystem).map((v) => v.Id));
  const firstSystem = ids.findIndex((id) => systemIds.has(id));
  return (firstSystem === -1 ? ids : ids.slice(0, firstSystem)).map((id, i) => ({
    StepOrder: i + 1,
    EmployeeId: id,
    InterimEmployeeId: interimOf.get(id) ?? null,
  }));
}

// Le validateur est-il en conge approuve a cette date ? Sert a decider si son
// interimaire doit etre prevenu (retour client du 12/11 : l'interimaire voit les
// demandes tout le temps, mais n'est notifie que si le titulaire est absent).
export async function isOnApprovedLeave(
  prisma: Pick<PrismaService, 'leaveRequest'>,
  employeeId: string,
  at: Date = new Date(),
): Promise<boolean> {
  const leave = await prisma.leaveRequest.findFirst({
    where: { EmployeeId: employeeId, Status: 'Approved', StartDate: { lte: at }, EndDate: { gte: at }, IsDeleted: false },
    select: { Id: true },
  });
  return !!leave;
}

export interface InterimMarker {
  Id: string;
  FullName: string;
}

// Inclusion des decisions pour retrouver le validateur prevu de chaque etape.
export const DECISION_PRIMARY_INCLUDE = {
  validatedByEmployee: { select: { Id: true, FullName: true } },
  approvalPoolMember: { select: { employee: { select: { Id: true, FullName: true } } } },
  directValidatorEmployee: { select: { Id: true, FullName: true } },
} as const;

type DecisionWithPrimary = {
  Decision: string;
  validatedByEmployee?: InterimMarker | null;
  approvalPoolMember?: { employee: InterimMarker } | null;
  directValidatorEmployee?: InterimMarker | null;
};

// Historique de validation : pour une etape decidee par quelqu'un d'autre que le
// validateur prevu, `OnBehalfOf` porte ce validateur prevu (la fiche indique alors
// "valide en tant qu'interimaire de X"). null sinon.
export function withOnBehalfOf<D extends DecisionWithPrimary>(decisions: D[]): Array<D & { OnBehalfOf: InterimMarker | null }> {
  return decisions.map((d) => {
    const primary = d.approvalPoolMember?.employee ?? d.directValidatorEmployee ?? null;
    const decided = d.Decision !== 'Pending' && d.Decision !== 'Cancelled';
    const actor = d.validatedByEmployee ?? null;
    const onBehalf = decided && primary && actor && primary.Id !== actor.Id ? primary : null;
    return { ...d, OnBehalfOf: onBehalf };
  });
}

// Liste "A valider" : marque les demandes que je vois en tant qu'interimaire
// (le validateur prevu de l'etape en cours n'est pas moi).
export async function markActingAsInterim<T extends { Id: string }>(
  prisma: Pick<PrismaService, 'approvalDecision'>,
  entityType: string,
  items: T[],
  me: string,
): Promise<Array<T & { ActingAsInterimOf: InterimMarker | null }>> {
  if (items.length === 0) return [];
  const pending = await prisma.approvalDecision.findMany({
    where: { EntityType: entityType, EntityId: { in: items.map((i) => i.Id) }, Decision: 'Pending' },
    select: { EntityId: true, ValidatedByEmployeeId: true, validatedByEmployee: { select: { Id: true, FullName: true } } },
  });
  const primaryOf = new Map(pending.map((d) => [d.EntityId, d.validatedByEmployee]));
  return items.map((i) => {
    const primary = primaryOf.get(i.Id);
    return { ...i, ActingAsInterimOf: primary && primary.Id !== me ? primary : null };
  });
}
