import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';

// Type: leave | mission | expense | recruitment | reminder | system — pilote
// juste l'icone cote frontend, pas de validation stricte cote base (colonne
// NVarChar libre).
export interface CreateNotificationInput {
  employeeId: string;
  type: 'leave' | 'mission' | 'expense' | 'recruitment' | 'reminder' | 'system';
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

  // Previent tous les employes actifs ayant un compte (offre d'emploi publiee,
  // formation planifiee...), sauf l'auteur de l'action. Une seule ecriture en base
  // par lot, puis la meme notification est poussee en direct a chaque cloche.
  async notifyAllEmployees(input: Omit<CreateNotificationInput, 'employeeId'>, exceptEmployeeId?: string) {
    const employees = await this.prisma.employee.findMany({
      where: {
        IsDeleted: false,
        IsSystem: false,
        Status: { not: 'Inactive' },
        UserId: { not: null },
        ...(exceptEmployeeId ? { Id: { not: exceptEmployeeId } } : {}),
      },
      select: { Id: true },
    });
    const now = new Date();
    const rows = employees.map((e) => ({
      Id: randomUUID(),
      EmployeeId: e.Id,
      Type: input.type,
      Title: input.title.slice(0, 150),
      Message: input.message.slice(0, 500),
      Href: input.href ?? null,
      IsRead: false,
      CreatedAt: now,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await this.prisma.notification.createMany({ data: rows.slice(i, i + 500) });
    }
    for (const r of rows) this.realtime.notifyEmployee(r.EmployeeId, 'notification:new', r);
    return rows.length;
  }

  // Previent les employes qui detiennent une permission (ex. la RH du module
  // Formation lors d'une demande d'inscription), sauf l'auteur de l'action.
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

  // Previent tous les ecrans ouverts qu'un domaine de donnees a change (les
  // listes se relisent en silence, voir lib/realtime.ts cote frontend).
  broadcastData(domain: string) {
    this.realtime.broadcastCompany('data:changed', { domain });
  }

  // Les plus recentes en premier, par pages : `take` (20 par defaut, 50 max) et
  // `before` (CreatedAt de la derniere notification deja chargee) pour la page
  // suivante.
  findMine(employeeId: string, take = 20, before?: string) {
    const beforeDate = before ? new Date(before) : undefined;
    return this.prisma.notification.findMany({
      where: {
        EmployeeId: employeeId,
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
      where: { EmployeeId: employeeId, IsRead: false },
    });
    return { count };
  }

  async markAsRead(id: string, employeeId: string) {
    const notif = await this.prisma.notification.findUnique({ where: { Id: id } });
    if (!notif || notif.EmployeeId !== employeeId) {
      throw new NotFoundException('Notification introuvable');
    }
    return this.prisma.notification.update({ where: { Id: id }, data: { IsRead: true } });
  }

  async markAllAsRead(employeeId: string) {
    await this.prisma.notification.updateMany({
      where: { EmployeeId: employeeId, IsRead: false },
      data: { IsRead: true },
    });
    return { success: true };
  }
}
