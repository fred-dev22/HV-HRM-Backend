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
    jest.spyOn(service, 'getValidatorChain').mockResolvedValue({ ValidatorIds: [] });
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
