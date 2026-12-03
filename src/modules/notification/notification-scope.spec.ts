import { NotFoundException } from '@nestjs/common';
import { notificationScope } from './notification-scope';
import { NotificationService } from './notification.service';

const LINKS = [{ Href: { startsWith: '/hr/time' } }, { Href: { startsWith: '/employee/time' } }, { Href: { startsWith: '/my-space/time' } }];
const TIME = { OR: [{ Type: 'time' }, ...LINKS] };
// Sans lien (Href nul) = pas du temps de travail : NOT seul l'ecarterait en SQL, d'ou le OR Href null.
const NOT_TIME = { AND: [{ Type: { not: 'time' } }, { OR: [{ Href: null }, { NOT: { OR: LINKS } }] }] };

describe('perimetre des notifications selon l application', () => {
  it('full : tout', () => expect(notificationScope('full')).toEqual({}));
  it('core : tout sauf le temps de travail', () => expect(notificationScope('core')).toEqual(NOT_TIME));
  it('ta : le temps de travail seulement', () => expect(notificationScope('ta')).toEqual(TIME));
});

describe('NotificationService : chaque application ne touche que ses notifications', () => {
  const withRole = async (role: string, fn: () => Promise<void>) => {
    const before = process.env.APP_ROLE;
    process.env.APP_ROLE = role;
    try {
      await fn();
    } finally {
      if (before === undefined) delete process.env.APP_ROLE;
      else process.env.APP_ROLE = before;
    }
  };
  const make = () => {
    const prisma = {
      notification: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn(),
      },
    };
    return { prisma, service: new NotificationService(prisma as never, { notifyEmployee: jest.fn() } as never) };
  };

  it('la liste, le badge et "tout marquer comme lu" portent le filtre du role', async () => {
    for (const [role, scope] of [['core', NOT_TIME], ['ta', TIME]] as const) {
      await withRole(role, async () => {
        const { prisma, service } = make();
        await service.findMine('e1');
        await service.unreadCount('e1');
        await service.markAllAsRead('e1');
        expect(prisma.notification.findMany.mock.calls[0][0].where).toMatchObject({ EmployeeId: 'e1', ...scope });
        expect(prisma.notification.count.mock.calls[0][0].where).toMatchObject({ EmployeeId: 'e1', IsRead: false, ...scope });
        expect(prisma.notification.updateMany.mock.calls[0][0].where).toMatchObject({ EmployeeId: 'e1', IsRead: false, ...scope });
      });
    }
  });

  it('marquer comme lue une notification de l autre application : introuvable', async () => {
    await withRole('ta', async () => {
      const { prisma, service } = make();
      await expect(service.markAsRead('n1', 'e1')).rejects.toThrow(NotFoundException);
      expect(prisma.notification.findFirst.mock.calls[0][0].where).toMatchObject({ Id: 'n1', ...TIME });
    });
  });

  it('full : aucun filtre ajoute', async () => {
    await withRole('full', async () => {
      const { prisma, service } = make();
      await service.findMine('e1');
      expect(prisma.notification.findMany.mock.calls[0][0].where).toEqual({ EmployeeId: 'e1' });
    });
  });
});
