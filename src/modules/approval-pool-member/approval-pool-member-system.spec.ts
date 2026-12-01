import { BadRequestException } from '@nestjs/common';
import { ApprovalPoolMemberService } from './approval-pool-member.service';

// Le compte systeme ne peut etre ni membre d'un pool ni intérimaire d'un niveau.
describe('ApprovalPoolMemberService : compte systeme', () => {
  function build(systemId: string | null) {
    const prisma = {
      employee: { findFirst: jest.fn(async ({ where }: { where: { Id: { in: string[] } } }) => (systemId && where.Id.in.includes(systemId) ? { Id: systemId } : null)) },
      approvalPoolMember: {
        create: jest.fn().mockResolvedValue({ Id: 'm1' }),
        findUnique: jest.fn().mockResolvedValue({ Id: 'm1' }),
        update: jest.fn().mockResolvedValue({ Id: 'm1' }),
      },
    };
    return { service: new ApprovalPoolMemberService(prisma as never), prisma };
  }
  const dto = { ApprovalPoolId: 'p', StepOrder: 1, EmployeeId: 'e1' } as never;

  it('refuse le compte systeme comme membre, sans rien creer', async () => {
    const { service, prisma } = build('e1');
    await expect(service.create(dto, 'admin')).rejects.toThrow(BadRequestException);
    expect(prisma.approvalPoolMember.create).not.toHaveBeenCalled();
  });
  it('refuse le compte systeme comme interimaire', async () => {
    const { service, prisma } = build('i1');
    await expect(service.create({ ...(dto as object), InterimEmployeeId: 'i1' } as never, 'admin')).rejects.toThrow(/compte administrateur système/);
    await expect(service.update('m1', { InterimEmployeeId: 'i1' } as never)).rejects.toThrow(BadRequestException);
    expect(prisma.approvalPoolMember.update).not.toHaveBeenCalled();
  });
  it('un employe normal est accepte', async () => {
    const { service, prisma } = build(null);
    await service.create(dto, 'admin');
    expect(prisma.approvalPoolMember.create).toHaveBeenCalled();
  });
});
