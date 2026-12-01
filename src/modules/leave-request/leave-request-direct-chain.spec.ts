import { LeaveRequestService } from './leave-request.service';
import { buildValidatorChain } from '../../common/utils/approver-resolution.util';

// Chaine de validation portee par la fiche employe (mode "Validateur direct",
// reunion du 01/12/2026) : N+1 = DirectValidatorId, N+2 a N+4 = EmployeeValidatorLevel.
describe('buildValidatorChain', () => {
  it('N+1 puis les niveaux dans l ordre', () => {
    expect(
      buildValidatorChain('a', [
        { StepOrder: 3, ValidatorEmployeeId: 'c' },
        { StepOrder: 2, ValidatorEmployeeId: 'b' },
      ]),
    ).toEqual(['a', 'b', 'c']);
  });
  it('sans N+1 il n y a pas de chaine, meme avec des niveaux', () => {
    expect(buildValidatorChain(null, [{ StepOrder: 2, ValidatorEmployeeId: 'b' }])).toEqual([]);
  });
  it('s arrete au premier trou', () => {
    expect(buildValidatorChain('a', [{ StepOrder: 3, ValidatorEmployeeId: 'c' }])).toEqual(['a']);
  });
});

describe('LeaveRequestService : chaine de validateurs directs', () => {
  const REQ = 'req-1';
  const EMP = 'emp-1';

  // chain : validateurs N+1, N+2... de l'employe ; interim : { validateur: interimaire }.
  function build(chain: string[], interim: Record<string, string> = {}) {
    const levels = chain.slice(1).map((v, i) => ({ StepOrder: i + 2, ValidatorEmployeeId: v }));
    const tx = {
      leaveRequest: { update: jest.fn().mockResolvedValue({ Id: REQ }) },
      approvalDecision: { create: jest.fn(), update: jest.fn() },
    };
    const prisma = {
      employee: {
        findUnique: jest.fn().mockResolvedValue({ DirectValidatorId: chain[0] ?? null, validatorLevels: levels }),
        findMany: jest.fn().mockResolvedValue(chain.map((id) => ({ Id: id, ValidatorInterimId: interim[id] ?? null, IsSystem: id === 'sys' }))),
      },
      approvalDecision: { findFirst: jest.fn(), update: jest.fn() },
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const notifier = { notifySubmitted: jest.fn(), notifyProgressed: jest.fn(), notifyApproved: jest.fn() };
    const balance = { adjustBalance: jest.fn() };
    const service = new LeaveRequestService(prisma as any, {} as any, balance as any, notifier as any, {} as any);
    jest.spyOn(service as any, 'toContext').mockResolvedValue({});
    return { service, prisma, tx, notifier, balance };
  }

  const request = (over: Record<string, unknown> = {}) =>
    ({ Id: REQ, EmployeeId: EMP, LeaveTypeId: 'lt-1', DaysCount: 2, ApprovalPoolId: null, CurrentApprovalStep: null, ...over }) as any;

  it('soumission : la demande part au premier niveau (N+1)', async () => {
    const { service, tx, notifier } = build(['v1', 'v2', 'v3']);
    await (service as any).routeToDirectValidator(request(), 'sender');
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ Status: 'InApprovalN1', CurrentApprovalStep: 1, ApprovalPoolId: null }) }),
    );
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ DirectValidatorEmployeeId: 'v1', ValidatedByEmployeeId: 'v1', StepOrder: 1, Decision: 'Pending' }),
    });
    expect(notifier.notifySubmitted).toHaveBeenCalledWith({}, 'v1', expect.any(String), []);
  });

  it('le compte systeme n est jamais validateur : la chaine s arrete avant lui', async () => {
    const { service, tx } = build(['v1', 'sys', 'v3']);
    await (service as any).routeToDirectValidator(request(), 'sender');
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ DirectValidatorEmployeeId: 'v1', StepOrder: 1 }) });
  });

  it('seul le compte systeme comme validateur : la demande est bloquee, pas approuvee', async () => {
    const { service, tx, balance } = build(['sys']);
    await expect((service as any).routeToDirectValidator(request(), 'sender')).rejects.toThrow(/Aucun validateur direct/);
    expect(tx.leaveRequest.update).not.toHaveBeenCalled();
    expect(balance.adjustBalance).not.toHaveBeenCalled();
  });

  it('un seul validateur : comportement inchange, un seul niveau', async () => {
    const { service, tx } = build(['v1']);
    await (service as any).routeToDirectValidator(request(), 'sender');
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ DirectValidatorEmployeeId: 'v1', StepOrder: 1 }) });
  });

  it('l interimaire du validateur recoit la demande en meme temps', async () => {
    const { service, notifier } = build(['v1', 'v2'], { v1: 'i1' });
    await (service as any).routeToDirectValidator(request(), 'sender');
    expect(notifier.notifySubmitted).toHaveBeenCalledWith({}, 'v1', expect.any(String), ['i1']);
  });

  it('le beneficiaire est son propre N+1 : il passe au N+2', async () => {
    const { service, tx } = build([EMP, 'v2', 'v3']);
    await (service as any).routeToDirectValidator(request(), EMP);
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ Status: 'InApprovalN2', CurrentApprovalStep: 2 }) }),
    );
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ DirectValidatorEmployeeId: 'v2', StepOrder: 2 }) });
  });

  it('le beneficiaire est a un niveau eleve : les niveaux en dessous sont acquis', async () => {
    const { service, tx } = build(['v1', EMP, 'v3']);
    await (service as any).routeToDirectValidator(request(), EMP);
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({ data: expect.objectContaining({ DirectValidatorEmployeeId: 'v3', StepOrder: 3 }) });
  });

  it('plus aucun niveau au-dessus du beneficiaire : approbation automatique', async () => {
    const { service, tx, balance, notifier } = build(['v1', EMP]);
    await (service as any).routeToDirectValidator(request(), EMP);
    expect(tx.approvalDecision.create).not.toHaveBeenCalled();
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ Status: 'Approved' }) }));
    expect(balance.adjustBalance).toHaveBeenCalled();
    expect(notifier.notifyApproved).toHaveBeenCalledWith({}, { autoApproved: true });
  });

  it('approbation du N+1 : la demande passe au N+2, puis au N+3', async () => {
    const { service, prisma, tx, notifier } = build(['v1', 'v2', 'v3']);
    jest.spyOn(service as any, 'findOneRaw').mockResolvedValue(request({ Status: 'InApprovalN1', CurrentApprovalStep: 1 }));
    prisma.approvalDecision.findFirst
      .mockResolvedValueOnce({ DirectValidatorEmployeeId: 'v1' }) // assertIsCurrentApprover
      .mockResolvedValueOnce({ Id: 'dec-1', DirectValidatorEmployeeId: 'v1' }); // decision en attente
    await service.approve(REQ, {} as any, 'v1', false);
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { Status: 'InApprovalN2', CurrentApprovalStep: 2 } }),
    );
    expect(tx.approvalDecision.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ DirectValidatorEmployeeId: 'v2', StepOrder: 2, Decision: 'Pending' }),
    });
    expect(notifier.notifyProgressed).toHaveBeenCalledWith({}, 'v2', expect.any(String), []);
  });

  it('approbation du dernier niveau : la demande est approuvee et le solde debite', async () => {
    const { service, prisma, tx, balance, notifier } = build(['v1', 'v2']);
    jest.spyOn(service as any, 'findOneRaw').mockResolvedValue(request({ Status: 'InApprovalN2', CurrentApprovalStep: 2 }));
    prisma.approvalDecision.findFirst
      .mockResolvedValueOnce({ DirectValidatorEmployeeId: 'v2' })
      .mockResolvedValueOnce({ Id: 'dec-2', DirectValidatorEmployeeId: 'v2' });
    await service.approve(REQ, {} as any, 'v2', false);
    expect(tx.approvalDecision.create).not.toHaveBeenCalled();
    expect(tx.leaveRequest.update).toHaveBeenCalledWith(expect.objectContaining({ data: { Status: 'Approved' } }));
    expect(balance.adjustBalance).toHaveBeenCalled();
    expect(notifier.notifyApproved).toHaveBeenCalledWith({}, { autoApproved: false });
  });
});
