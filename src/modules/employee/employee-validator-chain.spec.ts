import { BadRequestException } from '@nestjs/common';
import { EmployeeService } from './employee.service';

// Chaine de validation de conge portee par la fiche (reunion du 01/12/2026) :
// N+1 dans DirectValidatorId, N+2 a N+4 dans EmployeeValidatorLevel.
describe('EmployeeService : chaine de validateurs', () => {
  const validator = { IsDeleted: false, user: { IsActive: true, userPermissions: [{ permission: { Code: 'CONGE_VALIDER' } }] } };

  function build(validatorOf: (id: string) => unknown = () => validator) {
    const tx = {
      employeeValidatorLevel: { deleteMany: jest.fn(), createMany: jest.fn() },
      employee: { update: jest.fn() },
    };
    const prisma = {
      employee: {
        findUnique: jest.fn(async ({ where }: { where: { Id: string } }) => ({ Id: where.Id, ...(validatorOf(where.Id) as object) })),
      },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const realtime = { broadcastCompany: jest.fn() };
    const service = new EmployeeService(prisma as never, {} as never, realtime as never);
    jest.spyOn(service, 'getValidatorChain').mockResolvedValue({ ValidatorIds: [], Names: {} });
    return { service, tx, realtime };
  }

  it('enregistre N+1 sur la fiche et N+2 a N+4 dans la table des niveaux', async () => {
    const { service, tx, realtime } = build();
    await service.setValidatorChain('emp', ['v1', 'v2', 'v3'], 'admin');
    expect(tx.employeeValidatorLevel.deleteMany).toHaveBeenCalledWith({ where: { EmployeeId: 'emp' } });
    expect(tx.employeeValidatorLevel.createMany).toHaveBeenCalledWith({
      data: [
        { EmployeeId: 'emp', StepOrder: 2, ValidatorEmployeeId: 'v2' },
        { EmployeeId: 'emp', StepOrder: 3, ValidatorEmployeeId: 'v3' },
      ],
    });
    expect(tx.employee.update).toHaveBeenCalledWith(expect.objectContaining({ where: { Id: 'emp' }, data: expect.objectContaining({ DirectValidatorId: 'v1' }) }));
    expect(realtime.broadcastCompany).toHaveBeenCalledWith('data:changed', { domain: 'employee' });
  });

  it('un seul validateur : aucun niveau supplementaire', async () => {
    const { service, tx } = build();
    await service.setValidatorChain('emp', ['v1'], 'admin');
    expect(tx.employeeValidatorLevel.createMany).not.toHaveBeenCalled();
    expect(tx.employee.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ DirectValidatorId: 'v1' }) }));
  });

  it('liste vide : retire tous les validateurs', async () => {
    const { service, tx } = build();
    await service.setValidatorChain('emp', [], 'admin');
    expect(tx.employeeValidatorLevel.deleteMany).toHaveBeenCalled();
    expect(tx.employee.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ DirectValidatorId: null }) }));
  });

  it('refuse la meme personne deux fois, sans rien ecrire', async () => {
    const { service, tx } = build();
    await expect(service.setValidatorChain('emp', ['v1', 'v2', 'v1'], 'admin')).rejects.toThrow(BadRequestException);
    expect(tx.employee.update).not.toHaveBeenCalled();
  });

  it('refuse un validateur sans la permission de validation des conges, sans rien ecrire', async () => {
    const { service, tx } = build((id) => (id === 'v2' ? { ...validator, user: { IsActive: true, userPermissions: [] } } : validator));
    await expect(service.setValidatorChain('emp', ['v1', 'v2'], 'admin')).rejects.toThrow(/CONGE_VALIDER/);
    expect(tx.employee.update).not.toHaveBeenCalled();
  });
});

describe('EmployeeService : noms des validateurs d\'une chaine', () => {
  it('chaines d\'une entite avec le nom de chaque validateur, compte systeme compris', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([
        { Id: 'e1', DirectValidatorId: 'sys', validatorLevels: [{ StepOrder: 2, ValidatorEmployeeId: 'v2' }] },
        { Id: 'e2', DirectValidatorId: 'v2', validatorLevels: [] },
      ])
      .mockResolvedValueOnce([
        { Id: 'sys', FullName: 'Admin Congélo' },
        { Id: 'v2', FullName: 'Tojo Andrianina' },
      ]);
    const service = new EmployeeService({ employee: { findMany } } as never, {} as never, {} as never);
    const res = await service.getValidatorChains('unit-1');
    expect(res.chains).toEqual({ e1: ['sys', 'v2'], e2: ['v2'] });
    expect(res.names).toEqual({ sys: 'Admin Congélo', v2: 'Tojo Andrianina' });
    // Les noms sont cherches sans le filtre IsSystem de la liste des employes.
    expect(findMany.mock.calls[1][0].where).toEqual({ Id: { in: ['sys', 'v2'] } });
    expect(findMany.mock.calls[0][0].where.OrganizationUnitId).toBe('unit-1');
  });
});

// Le compte systeme (administrateur d'amorcage) n'est jamais validateur.
describe('compte systeme et validateurs', () => {
  const real = { IsDeleted: false, IsSystem: false, user: { IsActive: true, userPermissions: [{ permission: { Code: 'CONGE_VALIDER' } }] } };
  const system = { ...real, IsSystem: true };

  it('refuse le compte systeme dans une chaine, sans rien ecrire', async () => {
    const tx = { employeeValidatorLevel: { deleteMany: jest.fn(), createMany: jest.fn() }, employee: { update: jest.fn() } };
    const prisma = {
      employee: { findUnique: jest.fn(async ({ where }: { where: { Id: string } }) => ({ Id: where.Id, ...(where.Id === 'sys' ? system : real) })) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const service = new EmployeeService(prisma as never, {} as never, { broadcastCompany: jest.fn() } as never);
    await expect(service.setValidatorChain('emp', ['v1', 'sys'], 'admin')).rejects.toThrow(/compte administrateur système/);
    expect(tx.employee.update).not.toHaveBeenCalled();
  });

  it('une chaine ancienne qui contient le compte systeme est coupee avant lui, sans le nommer', async () => {
    const service = new EmployeeService(
      {
        employee: {
          findUnique: jest.fn().mockResolvedValue({ IsDeleted: false, DirectValidatorId: 'v1', validatorLevels: [{ StepOrder: 2, ValidatorEmployeeId: 'sys' }, { StepOrder: 3, ValidatorEmployeeId: 'v3' }] }),
          findMany: jest.fn().mockResolvedValue([
            { Id: 'v1', FullName: 'Tojo', IsSystem: false },
            { Id: 'sys', FullName: 'Admin Congélo', IsSystem: true },
            { Id: 'v3', FullName: 'Autre', IsSystem: false },
          ]),
        },
      } as never,
      {} as never,
      {} as never,
    );
    expect(await service.getValidatorChain('emp')).toEqual({ ValidatorIds: ['v1'], Names: { v1: 'Tojo' } });
  });

  it('un employe dont le seul validateur est le compte systeme n\'a plus de chaine', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([{ Id: 'e1', DirectValidatorId: 'sys', validatorLevels: [] }])
      .mockResolvedValueOnce([{ Id: 'sys', FullName: 'Admin Congélo', IsSystem: true }]);
    const service = new EmployeeService({ employee: { findMany } } as never, {} as never, {} as never);
    expect(await service.getValidatorChains()).toEqual({ chains: { e1: [] }, names: {} });
  });
});
