import { mergeRequirements, RequirementService } from './requirement.service';

// Prisma est simule : on verifie les regles des exigences, pas la base.
function setup(status = 'active') {
  const prisma: any = {
    job: { findUnique: jest.fn(() => ({ Title: 'Comptable' })) },
    position: { findUnique: jest.fn() },
    requirementSheet: { findFirst: jest.fn(() => null), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    competency: { findMany: jest.fn(() => [{ Id: 'c1', Name: 'Anglais', Status: status, levels: [{}, {}] }]) },
  };
  const service = new RequirementService(prisma, { broadcastData: jest.fn() } as never);
  return { service, prisma };
}

const body = { competencies: [{ competencyId: 'c1', level: 2 }], diplomas: [' Licence ', 'licence', ''], trainings: [], criteria: [] };

describe('exigences des metiers et postes', () => {
  it('enregistre le niveau attendu et nettoie les diplomes', async () => {
    const { service, prisma } = setup();
    await service.save('job', 'j1', body, 'me');
    const data = prisma.requirementSheet.create.mock.calls[0][0].data;
    expect(data.JobId).toBe('j1');
    expect(data.Diplomas).toBe('["Licence"]');
    expect(data.competencies.create).toEqual([{ CompetencyId: 'c1', Level: 2 }]);
  });

  it('refuse une competence non validee ou un niveau qui n existe pas', async () => {
    await expect(setup('draft').service.save('job', 'j1', body, 'me')).rejects.toThrow('n’est pas active');
    const tooHigh = { ...body, competencies: [{ competencyId: 'c1', level: 3 }] };
    await expect(setup().service.save('job', 'j1', tooHigh, 'me')).rejects.toThrow('2 niveau(x)');
  });

  it('un poste herite du metier et peut relever le niveau attendu', () => {
    const competency = (competencyId: string, name: string, level: number) =>
      ({ competencyId, name, level, code: name, status: 'active', levelLabel: '' });
    const job = { competencies: [competency('a', 'Anglais', 1), competency('b', 'Bureautique', 2)], diplomas: ['Bac'], trainings: [], criteria: [] };
    const position = { competencies: [competency('a', 'Anglais', 3)], diplomas: ['Licence'], trainings: [], criteria: [] };
    const merged = mergeRequirements(position, job);
    expect(merged.competencies.map((c) => [c.name, c.level])).toEqual([['Anglais', 3], ['Bureautique', 2]]);
    expect(merged.diplomas).toEqual(['Bac', 'Licence']);
  });
});
