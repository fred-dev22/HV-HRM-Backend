import { CampaignService } from './campaign.service';
import { EvaluationService } from './evaluation.service';

// Prisma est simule : on verifie qui peut remplir, transmettre et confirmer.
function setup(options: { status?: string; manages?: boolean; campaignStatus?: string } = {}) {
  const line = (id: string) => ({ Id: id, competency: { Name: id, levels: [{ Rank: 1 }, { Rank: 2 }] } });
  const row = {
    Id: 'e1',
    EmployeeId: 'emp',
    Status: options.status ?? 'todo',
    campaign: { Status: options.campaignStatus ?? 'open' },
    employee: { FirstName: 'A', LastName: 'B' },
    lines: [line('l1'), line('l2')],
  };
  const prisma: any = {
    competencyEvaluation: { findUnique: jest.fn(() => row), update: jest.fn() },
    competencyEvaluationLine: { update: jest.fn() },
    employee: { findUnique: jest.fn(() => ({ DirectValidatorId: 'boss' })) },
    $transaction: jest.fn(),
  };
  const notifications = { broadcastData: jest.fn(), create: jest.fn(), notifyEmployeesWithPermission: jest.fn() };
  const profiles = { manages: jest.fn(() => options.manages ?? false) };
  const service = new EvaluationService(prisma, profiles as never, {} as never, notifications as never);
  return { service, prisma, notifications };
}

const all = [{ id: 'l1', level: 1 }, { id: 'l2', level: 2 }];
const none = new Set<string>();

describe('evaluation des competences', () => {
  it('garde un brouillon incomplet mais exige tous les niveaux pour transmettre', async () => {
    const draft = setup();
    await draft.service.saveSelf('e1', 'emp', { lines: [{ id: 'l1', level: 1 }] });
    expect(draft.prisma.competencyEvaluation.update.mock.calls[0][0].data.Status).toBe('draft');
    await expect(setup().service.saveSelf('e1', 'emp', { lines: [{ id: 'l1', level: 1 }], submit: true })).rejects.toThrow(
      'chaque compétence',
    );
  });

  it('transmet au validateur direct', async () => {
    const { service, notifications } = setup();
    await service.saveSelf('e1', 'emp', { lines: all, submit: true });
    expect(notifications.create).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'boss' }));
  });

  it('refuse une saisie par un autre, apres transmission ou apres cloture', async () => {
    await expect(setup().service.saveSelf('e1', 'other', { lines: all })).rejects.toThrow('propre évaluation');
    await expect(setup({ status: 'submitted' }).service.saveSelf('e1', 'emp', { lines: all })).rejects.toThrow('déjà transmise');
    await expect(setup({ campaignStatus: 'closed' }).service.saveSelf('e1', 'emp', { lines: all })).rejects.toThrow('clôturée');
  });

  it('reserve la confirmation au manager ou a la RH, jamais a soi-meme', async () => {
    const submitted = { status: 'submitted' };
    const hr = new Set(['COMPETENCE_ACCES']);
    await expect(setup(submitted).service.confirm('e1', 'emp', hr, { lines: all })).rejects.toThrow('propre évaluation');
    await expect(setup(submitted).service.confirm('e1', 'x', none, { lines: all })).rejects.toThrow('manager');
    await expect(setup({ ...submitted, manages: true }).service.confirm('e1', 'boss', none, { lines: all })).resolves.toEqual({ id: 'e1' });
    await expect(setup({ manages: true }).service.confirm('e1', 'boss', none, { lines: all })).rejects.toThrow('n’attend pas');
  });

  it('refuse une campagne sans population, sans competence ou aux dates inversees', async () => {
    const campaigns = new CampaignService({} as never, {} as never, {} as never, {} as never);
    const base = {
      name: 'A',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      scopeType: 'all' as const,
      scopeIds: [],
      extraCompetencyIds: [],
      usePositionRequirements: true,
    };
    await expect(campaigns.create({ ...base, scopeType: 'units' }, 'me')).rejects.toThrow('population');
    await expect(campaigns.create({ ...base, usePositionRequirements: false }, 'me')).rejects.toThrow('aucune compétence');
    await expect(campaigns.create({ ...base, endDate: '2026-12-01' }, 'me')).rejects.toThrow('précède');
  });
});
