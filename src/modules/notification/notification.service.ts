import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { notificationScope } from './notification-scope';

// Type: leave | mission | expense | recruitment | reminder | system | time — pilote
// l'icone cote frontend, pas de validation stricte cote base (colonne NVarChar libre).
// 'time' : temps de travail, visible seulement dans l'application Temps de travail
// (voir notification-scope.ts).
export interface CreateNotificationInput {
  employeeId: string;
  type: 'leave' | 'mission' | 'expense' | 'recruitment' | 'reminder' | 'system' | 'time';
  title: string;
  message: string;
  href?: string;
}

@Injectable()
export class NotificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async create(input: CreateNotificationInput) {
    const notification = await this.prisma.notification.create({
      data: {
        EmployeeId: input.employeeId,
        Type: input.type,
        Title: input.title,
        Message: input.message,
        Href: input.href,
      },
    });
    // Pousse la notification en direct a la cloche de son destinataire —
    // meme forme que ce que renvoie findMine(), pour que le frontend
    // reutilise le meme mapper (voir stores/notifications.ts).
    this.realtime.notifyEmployee(input.employeeId, 'notification:new', notification);
    return notification;
  }

  // Previent les employes qui detiennent une permission (ex. la RH lors d'une demande
  // de modification de conge), sauf l'auteur de l'action.
  async notifyEmployeesWithPermission(
    permissionCode: string,
    input: Omit<CreateNotificationInput, 'employeeId'>,
    exceptEmployeeId?: string,
  ) {
    const employees = await this.prisma.employee.findMany({
      where: {
        IsDeleted: false,
        IsSystem: false,
        Status: { not: 'Inactive' },
        ...(exceptEmployeeId ? { Id: { not: exceptEmployeeId } } : {}),
        user: { is: { IsActive: true, userPermissions: { some: { permission: { Code: permissionCode } } } } },
      },
      select: { Id: true },
    });
    for (const e of employees) await this.create({ ...input, employeeId: e.Id });
    return employees.length;
  }

  // Les plus recentes en premier, par pages : `take` (20 par defaut, 50 max) et
  // `before` (CreatedAt de la derniere notification deja chargee) pour la page
  // suivante.
  findMine(employeeId: string, take = 20, before?: string) {
    const beforeDate = before ? new Date(before) : undefined;
    return this.prisma.notification.findMany({
      where: {
        EmployeeId: employeeId,
        ...notificationScope(),
        ...(beforeDate && !Number.isNaN(beforeDate.getTime()) ? { CreatedAt: { lt: beforeDate } } : {}),
      },
      orderBy: { CreatedAt: 'desc' },
      take: Math.min(Math.max(take, 1), 50),
    });
  }

  // Le badge de la cloche : compte reel en base, independant de ce qui est
  // charge dans la liste.
  async unreadCount(employeeId: string) {
    const count = await this.prisma.notification.count({
      where: { EmployeeId: employeeId, IsRead: false, ...notificationScope() },
    });
    return { count };
  }

  async markAsRead(id: string, employeeId: string) {
    // Dans le perimetre de cette application : une notification de l'autre application est introuvable ici.
    const notif = await this.prisma.notification.findFirst({ where: { Id: id, ...notificationScope() } });
    if (!notif || notif.EmployeeId !== employeeId) {
      throw new NotFoundException('Notification introuvable');
    }
    return this.prisma.notification.update({ where: { Id: id }, data: { IsRead: true } });
  }

  async markAllAsRead(employeeId: string) {
    await this.prisma.notification.updateMany({
      where: { EmployeeId: employeeId, IsRead: false, ...notificationScope() },
      data: { IsRead: true },
    });
    return { success: true };
  }
}
