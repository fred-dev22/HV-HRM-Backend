import { CompetencySubmissionService } from './competency-submission.service';
import { CompetencyService } from './competency.service';

// Prisma est simule : on verifie les regles de validation, pas la base.
function setup(options: { status?: string; drafts?: number; submittedBy?: string } = {}) {
  const submission = { Id: 's1', Status: 'pending', SubmittedBy: options.submittedBy ?? 'hr' };
  const prisma: any = {
    competencySubmission: {
      findFirst: jest.fn(() => null),
      findUnique: jest.fn(() => submission),
      create: jest.fn(() => submission),
      updateMany: jest.fn(() => ({ count: 1 })),
    },
    competency: {
      findUnique: jest.fn(() => ({ Id: 'c1', Status: options.status ?? 'draft' })),
      updateMany: jest.fn(() => ({ count: options.drafts ?? 2 })),
      update: jest.fn(),
      delete: jest.fn(),
    },
    requiredCompetency: { count: jest.fn(() => 0) },
    competencyEvaluationLine: { count: jest.fn(() => 0) },
    employeeAchievement: { count: jest.fn(() => 0) },
    employee: { findUnique: jest.fn(() => null), findMany: jest.fn(() => []) },
    $transaction: jest.fn((run: (tx: unknown) => unknown) => run(prisma)),
  };
  const notifications = { broadcastData: jest.fn(), create: jest.fn(), notifyEmployeesWithPermission: jest.fn() };
  const mail = { send: jest.fn() };
  return {
    prisma,
    submissions: new CompetencySubmissionService(prisma, notifications as never, mail as never),
    competencies: new CompetencyService(prisma, notifications as never),
  };
}

describe('validation du referentiel de competences', () => {
  it('refuse de soumettre quand un lot attend deja ou quand il n y a aucun brouillon', async () => {
    const waiting = setup();
    waiting.prisma.competencySubmission.findFirst.mockReturnValue({ Id: 's0' });
    await expect(waiting.submissions.submit('hr')).rejects.toThrow('attend déjà');
    await expect(setup({ drafts: 0 }).submissions.submit('hr')).rejects.toThrow('Aucun brouillon');
  });

  it('active les competences a l approbation, les remet en brouillon sinon', async () => {
    const ok = setup();
    await ok.submissions.decide('s1', { decision: 'approved' }, 'boss');
    expect(ok.prisma.competency.updateMany).toHaveBeenCalledWith({ where: { SubmissionId: 's1' }, data: { Status: 'active' } });

    const back = setup();
    await back.submissions.decide('s1', { decision: 'returned', reason: 'Revoir les niveaux' }, 'boss');
    expect(back.prisma.competency.updateMany).toHaveBeenCalledWith({ where: { SubmissionId: 's1' }, data: { Status: 'draft' } });
  });

  it('exige un motif pour retourner ou refuser', async () => {
    await expect(setup().submissions.decide('s1', { decision: 'refused', reason: '  ' }, 'boss')).rejects.toThrow('motif');
  });

  it('reserve l annulation a la personne qui a soumis', async () => {
    await expect(setup({ submittedBy: 'hr' }).submissions.cancel('s1', 'other')).rejects.toThrow('Seule la personne');
  });

  it('verrouille les competences en attente et celles deja approuvees', async () => {
    await expect(setup({ status: 'pending' }).competencies.update('c1', { name: 'x' }, 'hr', true)).rejects.toThrow('attend la validation');
    await expect(setup({ status: 'pending' }).competencies.remove('c1', true)).rejects.toThrow('attend la validation');
    await expect(setup({ status: 'active' }).competencies.update('c1', { name: 'x' }, 'hr')).rejects.toThrow('remettez-la en brouillon');
    await expect(setup({ status: 'active' }).competencies.remove('c1')).rejects.toThrow('obsolète');
    await expect(setup({ status: 'draft' }).competencies.update('c1', { status: 'active' }, 'hr', true)).rejects.toThrow('après validation');
  });
});
