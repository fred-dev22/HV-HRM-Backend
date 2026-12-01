import { collaboratorScope } from './team-scope.util';
import { PlanningService } from '../../modules/planning/planning.service';
import { TimeCalculationService } from '../../modules/time/calculation/time-calculation.service';

// "Mon equipe" d'un manager : une seule regle pour l'ecran Membres, le planning de
// l'equipe et le module Temps (entite dirigee, pool de conges, validateur direct N+1,
// niveaux N+2 a N+4 de la chaine).
describe('collaboratorScope', () => {
  function build(managed: string[], pools: string[]) {
    return {
      organizationUnit: { findMany: jest.fn().mockResolvedValue(managed.map((Id) => ({ Id }))) },
      approvalPool: { findMany: jest.fn().mockResolvedValue(pools.map((OrganizationUnitId) => ({ OrganizationUnitId }))) },
    };
  }

  it('entite dirigee, pool, validateur direct et niveaux de chaine', async () => {
    const { or, managedIds, poolIds } = await collaboratorScope(build(['A'], ['B', 'B', 'C']) as never, 'mgr');
    expect(managedIds).toEqual(['A']);
    expect(poolIds).toEqual(['B', 'C']);
    expect(or).toEqual([
      { OrganizationUnitId: { in: ['A'] } },
      { OrganizationUnitId: { in: ['B', 'C'] } },
      { DirectValidatorId: 'mgr' },
      { validatorLevels: { some: { ValidatorEmployeeId: 'mgr' } } },
    ]);
  });

  it('un manager sans entite ni pool garde les employes qu\'il valide', async () => {
    const { or } = await collaboratorScope(build([], []) as never, 'mgr');
    expect(or).toEqual([
      { DirectValidatorId: 'mgr' },
      { validatorLevels: { some: { ValidatorEmployeeId: 'mgr' } } },
    ]);
  });

  it('un pool de conges d\'une entite en validation directe est ignore', async () => {
    const prisma = build([], []);
    await collaboratorScope(prisma as never, 'mgr');
    expect(prisma.approvalPool.findMany.mock.calls[0][0].where.NOT).toEqual({
      ObjectType: 'Leave',
      organizationUnit: { LeaveApprovalMode: 'DirectValidator' },
    });
  });
});

describe('equipe du planning et du temps', () => {
  it('planning de l\'equipe : ajoute les employes dont on est validateur direct ou de niveau N+2 a N+4', async () => {
    const prisma = {
      organizationUnit: { findMany: jest.fn().mockResolvedValue([]) },
      approvalPool: { findMany: jest.fn().mockResolvedValue([]) },
      employee: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new PlanningService(prisma as never, {} as never);
    await (service as any).loadEmployees('team', 'mgr');
    expect(prisma.employee.findMany.mock.calls[0][0].where.OR).toEqual([
      { OrganizationUnitId: { in: [] } },
      { Id: 'mgr' },
      { DirectValidatorId: 'mgr' },
      { validatorLevels: { some: { ValidatorEmployeeId: 'mgr' } } },
    ]);
  });

  it('temps : equipe = meme regle que l\'ecran Membres, sans le manager lui-meme', async () => {
    const prisma = {
      organizationUnit: { findMany: jest.fn().mockResolvedValue([{ Id: 'A' }]) },
      approvalPool: { findMany: jest.fn().mockResolvedValue([]) },
      employee: { findMany: jest.fn().mockResolvedValue([{ Id: 'e1' }, { Id: 'e2' }]) },
    };
    const service = new TimeCalculationService(prisma as never, {} as never);
    expect(await service.teamEmployeeIds('mgr')).toEqual(['e1', 'e2']);
    const where = prisma.employee.findMany.mock.calls[0][0].where;
    expect(where.Id).toEqual({ not: 'mgr' });
    expect(where.IsDeleted).toBe(false);
    expect(where.IsSystem).toBe(false);
    expect(where.OR).toEqual([
      { OrganizationUnitId: { in: ['A'] } },
      { DirectValidatorId: 'mgr' },
      { validatorLevels: { some: { ValidatorEmployeeId: 'mgr' } } },
    ]);
  });
});
