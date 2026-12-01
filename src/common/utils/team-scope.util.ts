import { Prisma } from '../../../prisma/generated/client';
import { PrismaService } from '../../prisma/prisma.service';

// Regle unique de "mon equipe" pour un manager : l'ecran Membres, le planning de
// l'equipe et le module Temps s'appuient sur elle, pour que celui qui valide les
// conges d'une personne voie aussi son planning et son temps de travail.
//
// Fait partie de l'equipe d'un manager :
//  - les employes de l'entite qu'il dirige (Manager de l'entite) ;
//  - ceux dont il valide les conges : membre du pool d'approbation de leur entite
//    (un pool de conges d'une entite en mode "Validateur direct" est ignore) ;
//  - ceux dont il est le validateur direct (N+1, Employee.DirectValidatorId) ;
//  - ceux dont il est un validateur de niveau N+2 a N+4 (EmployeeValidatorLevel).
export interface CollaboratorScope {
  // Entites dirigees et entites dont il est membre d'un pool : sert a dire pourquoi
  // chacun figure dans la liste (ecran Membres).
  managedIds: string[];
  poolIds: string[];
  // Filtre Prisma a poser dans `where.OR` d'une recherche d'employes.
  or: Prisma.EmployeeWhereInput[];
}

export async function collaboratorScope(
  prisma: Pick<PrismaService, 'organizationUnit' | 'approvalPool'>,
  managerEmployeeId: string,
): Promise<CollaboratorScope> {
  const managed = await prisma.organizationUnit.findMany({
    where: { ManagerId: managerEmployeeId, IsDeleted: false },
    select: { Id: true },
  });
  const managedIds = managed.map((u) => u.Id);

  const pools = await prisma.approvalPool.findMany({
    where: {
      IsActive: true,
      members: { some: { EmployeeId: managerEmployeeId } },
      NOT: { ObjectType: 'Leave', organizationUnit: { LeaveApprovalMode: 'DirectValidator' } },
    },
    select: { OrganizationUnitId: true },
  });
  const poolIds = [...new Set(pools.map((p) => p.OrganizationUnitId))];

  return {
    managedIds,
    poolIds,
    or: [
      ...(managedIds.length > 0 ? [{ OrganizationUnitId: { in: managedIds } }] : []),
      ...(poolIds.length > 0 ? [{ OrganizationUnitId: { in: poolIds } }] : []),
      { DirectValidatorId: managerEmployeeId },
      { validatorLevels: { some: { ValidatorEmployeeId: managerEmployeeId } } },
    ],
  };
}
