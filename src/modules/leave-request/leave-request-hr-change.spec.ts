import { BadRequestException } from '@nestjs/common';
import { LeaveRequestService } from './leave-request.service';

// Modification et annulation par les RH d'un conge deja valide (GDP, 11/12).
describe('LeaveRequestService : conge valide, action des RH', () => {
  const ID = 'l1';
  const EMP = 'e1';
  const RH = 'rh1';

  function build(over: Record<string, unknown> = {}) {
    const history = { create: jest.fn().mockResolvedValue({ Id: 'h1' }), delete: jest.fn() };
    const tx = {
      leaveRequest: { update: jest.fn().mockImplementation(async ({ data }) => ({ ...base(), ...data })) },
      leaveRequestHistory: history,
    };
    const changeRequests = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }) => ({ Id: 'r1', Status: 'Pending', ...data })),
      update: jest.fn(),
    };
    const prisma = {
      leaveChangeRequest: changeRequests,
      employee: { findUniqueOrThrow: jest.fn().mockResolvedValue({ OrganizationUnitId: 'u', EmployeeCategoryId: null, IsExpatriate: false }) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const adjustBalance = jest.fn();
    const getBalance = jest.fn().mockResolvedValue(10);
    const notifier = { notifyHrChange: jest.fn(), notifyHrChangeRequested: jest.fn() };
    const service = new LeaveRequestService(prisma as any, {} as any, { adjustBalance, getBalance } as any, notifier as any, {} as any);
    const lr = { ...base(), ...over };
    jest.spyOn(service as any, 'findOneRaw').mockResolvedValue(lr);
    jest.spyOn(service as any, 'toContext').mockResolvedValue({});
    return { service, tx, adjustBalance, notifier, history, prisma, changeRequests };
  }

  function base() {
    return {
      Id: ID, EmployeeId: EMP, LeaveTypeId: 't1', Status: 'Approved', DaysCount: 4,
      StartDate: new Date('2026-12-01'), StartPeriod: 'full', EndDate: new Date('2026-12-04'), EndPeriod: 'full',
      Reason: null, InterimEmployeeId: null, ApprovalPoolId: null, CurrentApprovalStep: null, RejectionReason: null,
      ModifiedBy: null, ModifiedAt: null,
      leaveType: { CountWeekendAfterFriday: true, CountCalendarDays: false, DaysPerYear: 20, BlockIfInsufficientBalance: true },
    };
  }

  beforeAll(() => { jest.useFakeTimers().setSystemTime(new Date(2026, 11, 3, 10)); });
  afterAll(() => { jest.useRealTimers(); });

  it('refuse un congé qui n\'est ni validé ni consommé', async () => {
    const { service } = build({ Status: 'InApprovalN1' });
    await expect(service.hrCancel(ID, { Motif: 'erreur' }, RH)).rejects.toThrow(BadRequestException);
  });

  it('exige un motif', async () => {
    const { service } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(2);
    await expect(service.hrCancel(ID, { Motif: ' ' }, RH)).rejects.toThrow('motif');
  });

  it('annulation en cours : les jours pris restent consommés, seul le reste est rendu', async () => {
    const { service, adjustBalance, history, tx } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(2); // 1er et 2 décembre pris
    const out: any = await service.hrCancel(ID, { Motif: 'retour anticipé' }, RH);
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ DaysCount: 2, Status: 'Consumed', EndPeriod: 'full', EndDate: new Date('2026-12-02') }),
    }));
    expect(adjustBalance).toHaveBeenCalledWith(EMP, 't1', 2, 'Acquisition', RH, ID, tx);
    expect(history.create).toHaveBeenCalledWith({ data: expect.objectContaining({ Action: 'Shortened', DaysRestored: 2, Reason: 'retour anticipé' }) });
    expect(out.DaysCount).toBe(2);
  });

  it('annulation à partir d\'une date future : le congé raccourci reste validé', async () => {
    const { service, tx } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(3);
    await service.hrCancel(ID, { Motif: 'dernier jour annulé', EffectiveFrom: '2026-12-04' }, RH);
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ Status: 'Approved', DaysCount: 3, EndDate: new Date('2026-12-03') }),
    }));
  });

  it('annulation avant le début : tout est rendu', async () => {
    const { service, adjustBalance } = build({ StartDate: new Date('2026-12-10'), EndDate: new Date('2026-12-11'), DaysCount: 2 });
    const out: any = await service.hrCancel(ID, { Motif: 'plus nécessaire' }, RH);
    expect(adjustBalance).toHaveBeenCalledWith(EMP, 't1', 2, 'Acquisition', RH, ID, expect.anything());
    expect(out.Status).toBe('Cancelled');
  });

  it('prévisualisation : calcule l\'effet sur le solde sans rien modifier', async () => {
    const { service, adjustBalance, prisma } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(2);
    const out: any = await service.hrCancel(ID, { Preview: true }, RH);
    expect(out).toEqual(expect.objectContaining({ action: 'Shortened', keptDays: 2, restoredDays: 2, balanceBefore: 10, balanceAfter: 12, newEndDate: '2026-12-02' }));
    expect(adjustBalance).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('modification des seuls commentaire ou intérimaire : directe, sans revalidation ni solde', async () => {
    const { service, adjustBalance, history } = build();
    await service.hrModify(ID, { Motif: 'précision', Reason: 'Mariage' }, RH);
    expect(adjustBalance).not.toHaveBeenCalled();
    expect(history.create).toHaveBeenCalledWith({ data: expect.objectContaining({ Action: 'Modified' }) });
  });

  it('modification des dates : prévisualise la revalidation et le solde après approbation', async () => {
    const { service } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(3);
    jest.spyOn(service as any, 'assertNoOverlap').mockResolvedValue(undefined);
    const out: any = await service.hrModify(ID, { EndDate: '2026-12-03', Preview: true }, RH);
    expect(out).toEqual(expect.objectContaining({ needsRevalidation: true, oldDays: 4, newDays: 3, balanceBefore: 10, balanceAfter: 14, balanceAfterApproval: 11 }));
  });

  it('modification des dates : rend l\'ancien débit et repart en validation', async () => {
    const { service, adjustBalance, history } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(3);
    jest.spyOn(service as any, 'assertNoOverlap').mockResolvedValue(undefined);
    const route = jest.spyOn(service as any, 'routeToApproval').mockResolvedValue({ Status: 'InApprovalN1' });
    await service.hrModify(ID, { EndDate: '2026-12-03', Motif: 'correction' }, RH);
    expect(adjustBalance).toHaveBeenCalledWith(EMP, 't1', 4, 'Acquisition', RH, ID, expect.anything());
    expect(history.create).toHaveBeenCalledWith({ data: expect.objectContaining({ Action: 'Revalidation', DaysRestored: 4 }) });
    expect(route).toHaveBeenCalled();
  });

  it('si aucun valideur n\'est trouvé, la modification est défaite et le solde redébité', async () => {
    const { service, adjustBalance, history } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(3);
    jest.spyOn(service as any, 'assertNoOverlap').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'routeToApproval').mockRejectedValue(new Error('Aucun validateur'));
    await expect(service.hrModify(ID, { EndDate: '2026-12-03', Motif: 'correction' }, RH)).rejects.toThrow('Aucun validateur');
    expect(adjustBalance).toHaveBeenLastCalledWith(EMP, 't1', 4, 'Consumption', RH, ID, expect.anything());
    expect(history.delete).toHaveBeenCalledWith({ where: { Id: 'h1' } });
  });

  it('refuse si le solde ne couvre pas la nouvelle durée', async () => {
    const { service } = build();
    jest.spyOn(service as any, 'daysBetween').mockResolvedValue(30);
    jest.spyOn(service as any, 'assertNoOverlap').mockResolvedValue(undefined);
    await expect(service.hrModify(ID, { EndDate: '2027-01-30', Motif: 'x y z' }, RH)).rejects.toThrow('Solde insuffisant');
  });

  // ── Lot 4 : demande de l'employé aux RH ─────────────────────────────────
  it('l\'employé demande aux RH : la demande est enregistrée et les RH sont prévenus', async () => {
    const { service, changeRequests, notifier } = build();
    const out: any = await service.requestChange(ID, { Kind: 'Cancel', Message: 'Je reviens plus tôt' }, EMP);
    expect(changeRequests.create).toHaveBeenCalledWith({
      data: { LeaveRequestId: ID, Kind: 'Cancel', Message: 'Je reviens plus tôt', RequestedBy: EMP },
    });
    expect(notifier.notifyHrChangeRequested).toHaveBeenCalledWith(expect.anything(), 'Cancel', 'Je reviens plus tôt');
    expect(out.Status).toBe('Pending');
  });

  it('refuse la demande d\'un autre employé que le bénéficiaire ou le créateur', async () => {
    const { service } = build({ CreatedBy: 'autre' });
    await expect(service.requestChange(ID, { Kind: 'Modify', Message: 'décaler' }, 'intrus')).rejects.toThrow('propres congés');
  });

  it('refuse une seconde demande tant que la première est en attente', async () => {
    const { service, changeRequests } = build();
    changeRequests.findFirst.mockResolvedValue({ Id: 'r0' });
    await expect(service.requestChange(ID, { Kind: 'Modify', Message: 'décaler' }, EMP)).rejects.toThrow('déjà en attente');
  });

  it('refuse la demande sur un congé encore en validation (il se modifie autrement)', async () => {
    const { service } = build({ Status: 'InApprovalN1' });
    await expect(service.requestChange(ID, { Kind: 'Modify', Message: 'décaler' }, EMP)).rejects.toThrow(BadRequestException);
  });

  it('l\'action des RH clôt la demande en attente', async () => {
    const { service, changeRequests } = build();
    await service.hrModify(ID, { Motif: 'précision', Reason: 'Mariage' }, RH);
    expect(changeRequests.updateMany).toHaveBeenCalledWith({
      where: { LeaveRequestId: ID, Status: 'Pending' },
      data: expect.objectContaining({ Status: 'Done', ResolvedBy: RH }),
    });
  });

  it('refuser une demande exige un motif et prévient l\'employé', async () => {
    const { service, changeRequests, notifier } = build();
    changeRequests.findFirst.mockResolvedValue({ Id: 'r1', LeaveRequestId: ID, Status: 'Pending', Kind: 'Cancel' });
    await expect(service.declineChangeRequest(ID, 'r1', { Note: '' }, RH)).rejects.toThrow('motif');
    await service.declineChangeRequest(ID, 'r1', { Note: 'Le congé est déjà consommé' }, RH);
    expect(changeRequests.update).toHaveBeenCalledWith({
      where: { Id: 'r1' },
      data: expect.objectContaining({ Status: 'Declined', ResolutionNote: 'Le congé est déjà consommé' }),
    });
    expect(notifier.notifyHrChange).toHaveBeenCalledWith(expect.anything(), 'Demande de modification refusée', expect.stringContaining('annulation'), RH);
  });
});
