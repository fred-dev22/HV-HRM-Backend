import { BadRequestException } from '@nestjs/common';
import { CompetencyService } from './competency.service';

// Prisma est simule : on verifie les regles du service, pas la base.
function setup(existing: { Id: string; Code: string; Name: string }[] = []) {
  const prisma = {
    competency: {
      findUnique: jest.fn(({ where }) => existing.find((c) => c.Code === where.Code || c.Id === where.Id) ?? null),
      findMany: jest.fn(() => existing),
      create: jest.fn(({ data }) => ({ Id: 'new', Status: 'active', ...data, levels: data.levels.create })),
    },
  };
  const notifications = { broadcastData: jest.fn() };
  const service = new CompetencyService(prisma as never, notifications as never);
  return { service, prisma, notifications };
}

describe('referentiel de competences', () => {
  const base = { name: ' Comptabilité ', category: 'Technique' };

  it('attribue le code suivant et les quatre niveaux par defaut', async () => {
    const { service, notifications } = setup([{ Id: 'a', Code: 'COM007', Name: 'x' }, { Id: 'b', Code: 'COMPTA', Name: 'y' }]);
    const row = await service.create(base, 'me');
    expect(row.code).toBe('COM008');
    expect(row.name).toBe('Comptabilité');
    expect(row.levels.map((l) => [l.rank, l.label])).toEqual([[1, 'Débutant'], [2, 'Intermédiaire'], [3, 'Avancé'], [4, 'Expert']]);
    expect(notifications.broadcastData).toHaveBeenCalledWith('competency');
  });

  it('refuse un code deja pris, quelle que soit la casse saisie', async () => {
    const { service, prisma } = setup([{ Id: 'a', Code: 'ANG', Name: 'Anglais' }]);
    await expect(service.create({ ...base, code: 'ang' }, 'me')).rejects.toThrow(BadRequestException);
    expect(prisma.competency.create).not.toHaveBeenCalled();
  });

  it('refuse deux niveaux de meme libelle', async () => {
    const { service } = setup();
    await expect(service.create({ ...base, levels: [{ label: 'Bon' }, { label: 'bon ' }] }, 'me')).rejects.toThrow('saisi deux fois');
  });
});
