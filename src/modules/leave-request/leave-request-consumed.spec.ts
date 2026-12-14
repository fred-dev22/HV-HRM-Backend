import { BadRequestException } from '@nestjs/common';
import { LeaveRequestService } from './leave-request.service';

// Statut "Consommé" (GDP, 11/12) : un congé approuvé dont la fin est passée
// est verrouillé ; le solde n'est pas retouché (déjà débité à l'approbation).
describe('LeaveRequestService : statut Consommé', () => {
  function build() {
    const prisma = { leaveRequest: { updateMany: jest.fn().mockResolvedValue({ count: 3 }) } };
    const adjustBalance = jest.fn();
    const service = new LeaveRequestService(prisma as any, {} as any, { adjustBalance } as any, {} as any, {} as any);
    return { service, prisma, adjustBalance };
  }

  it('consumeEnded() ne balaie que les approuvés échus, sans toucher au solde', async () => {
    const { service, prisma, adjustBalance } = build();
    const n = await service.consumeEnded(new Date(2026, 11, 14));
    expect(n).toBe(3);
    expect(prisma.leaveRequest.updateMany).toHaveBeenCalledWith({
      where: { Status: 'Approved', IsDeleted: false, EndDate: { lt: new Date(Date.UTC(2026, 11, 14)) } },
      data: { Status: 'Consumed' },
    });
    expect(adjustBalance).not.toHaveBeenCalled();
  });

  it('un congé consommé ne peut plus être annulé, même avec le droit de forcer', async () => {
    const { service } = build();
    jest.spyOn(service as any, 'findOneRaw').mockResolvedValue({
      Id: 'l1', EmployeeId: 'e1', CreatedBy: 'e1', Status: 'Consumed', LeaveTypeId: 't', DaysCount: 2,
    });
    await expect(service.cancel('l1', 'e1', false)).rejects.toThrow(BadRequestException);
    await expect(service.cancel('l1', 'rh', true)).rejects.toThrow(BadRequestException);
  });
});
