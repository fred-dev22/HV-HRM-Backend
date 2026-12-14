import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { escapeHtml, frontendOrigin, renderEmailHtml } from '../mail/email-templates';
import { MailService } from '../mail/mail.service';
import { NotificationService } from '../notification/notification.service';
import { CampaignDto } from './competency.dto';
import { parseTexts } from './criteria.util';
import { EvaluationService, MY_HREF } from './evaluation.service';
import { PRESENT_EMPLOYEE } from './profile.service';

type CampaignRow = {
  Id: string;
  Name: string;
  StartDate: Date;
  EndDate: Date;
  Status: string;
  ScopeType: string;
  ScopeIds: string;
  UsePositionRequirements: boolean;
  ExtraCompetencyIds: string;
  Instructions: string;
  evaluations: { Status: string }[];
};

function shape(row: CampaignRow) {
  return {
    id: row.Id,
    name: row.Name,
    startDate: row.StartDate.toISOString().slice(0, 10),
    endDate: row.EndDate.toISOString().slice(0, 10),
    status: row.Status,
    scopeType: row.ScopeType,
    scopeIds: parseTexts(row.ScopeIds),
    usePositionRequirements: row.UsePositionRequirements,
    extraCompetencyIds: parseTexts(row.ExtraCompetencyIds),
    instructions: row.Instructions,
    participants: row.evaluations.length,
    done: row.evaluations.filter((e) => e.Status === 'submitted' || e.Status === 'confirmed').length,
    confirmed: row.evaluations.filter((e) => e.Status === 'confirmed').length,
  };
}

const WITH_STATUSES = { evaluations: { select: { Status: true } } } as const;

// Campagnes d'evaluation (COM02-US02) : une evaluation est creee pour chaque
// participant au lancement ; la participation se lit sur ces evaluations.
@Injectable()
export class CampaignService {
  private readonly logger = new Logger(CampaignService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly evaluations: EvaluationService,
    private readonly notifications: NotificationService,
    private readonly mail: MailService,
  ) {}

  private changed() {
    this.notifications.broadcastData('competency');
  }

  private async notify(employeeId: string, title: string, message: string) {
    await this.notifications
      .create({ employeeId, type: 'system', title, message, href: MY_HREF })
      .catch((err) => this.logger.error('Notification echouee', String(err)));
  }

  async list() {
    const rows = await this.prisma.competencyCampaign.findMany({ include: WITH_STATUSES, orderBy: { CreatedAt: 'desc' } });
    return rows.map(shape);
  }

  async scopes() {
    const [units, jobs] = await Promise.all([
      this.prisma.organizationUnit.findMany({
        where: { IsDeleted: false },
        select: { Id: true, Name: true },
        orderBy: { Name: 'asc' },
      }),
      this.prisma.job.findMany({ where: { IsActive: true }, select: { Id: true, Title: true }, orderBy: { Title: 'asc' } }),
    ]);
    return {
      units: units.map((u) => ({ id: u.Id, name: u.Name })),
      jobs: jobs.map((j) => ({ id: j.Id, name: j.Title })),
    };
  }

  private async find(id: string) {
    const row = await this.prisma.competencyCampaign.findUnique({ where: { Id: id }, include: WITH_STATUSES });
    if (!row) throw new NotFoundException('Campagne introuvable');
    return row;
  }

  async get(id: string) {
    const campaign = shape(await this.find(id));
    const rows = await this.prisma.competencyEvaluation.findMany({
      where: { CampaignId: id },
      include: { employee: { select: { FirstName: true, LastName: true } } },
      orderBy: { employee: { LastName: 'asc' } },
    });
    return {
      ...campaign,
      evaluations: rows.map((r) => ({ id: r.Id, employee: `${r.employee.FirstName} ${r.employee.LastName}`, status: r.Status })),
    };
  }

  private data(dto: CampaignDto) {
    const [start, end] = [new Date(dto.startDate.slice(0, 10)), new Date(dto.endDate.slice(0, 10))];
    if (end < start) throw new BadRequestException('La date de fin précède la date de début');
    if (dto.scopeType !== 'all' && !dto.scopeIds.length) throw new BadRequestException('Choisissez la population concernée');
    if (!dto.usePositionRequirements && !dto.extraCompetencyIds.length) {
      throw new BadRequestException('Le modèle d’évaluation ne contient aucune compétence');
    }
    return {
      Name: dto.name.trim(),
      StartDate: start,
      EndDate: end,
      ScopeType: dto.scopeType,
      ScopeIds: JSON.stringify(dto.scopeType === 'all' ? [] : dto.scopeIds),
      UsePositionRequirements: dto.usePositionRequirements,
      ExtraCompetencyIds: JSON.stringify(dto.extraCompetencyIds),
      Instructions: dto.instructions?.trim() ?? '',
    };
  }

  async create(dto: CampaignDto, me: string) {
    const data = this.data(dto);
    const row = await this.prisma.competencyCampaign.create({ data: { ...data, CreatedBy: me }, include: WITH_STATUSES });
    this.changed();
    return shape(row);
  }

  private async findDraft(id: string) {
    const row = await this.find(id);
    if (row.Status !== 'draft') throw new BadRequestException('Cette campagne est déjà lancée');
    return row;
  }

  async update(id: string, dto: CampaignDto) {
    await this.findDraft(id);
    const row = await this.prisma.competencyCampaign.update({ where: { Id: id }, data: this.data(dto), include: WITH_STATUSES });
    this.changed();
    return shape(row);
  }

  async remove(id: string) {
    await this.findDraft(id);
    await this.prisma.competencyCampaign.delete({ where: { Id: id } });
    this.changed();
    return { id };
  }

  private async population(scopeType: string, scopeIds: string[]) {
    let filter = {};
    if (scopeType === 'jobs') filter = { position: { is: { JobId: { in: scopeIds } } } };
    if (scopeType === 'units') {
      // Les entites choisies et toutes leurs sous-entites.
      const units = await this.prisma.organizationUnit.findMany({
        where: { IsDeleted: false },
        select: { Id: true, ParentId: true },
      });
      const chosen = new Set(scopeIds.map((id) => id.toLowerCase()));
      let size = 0;
      while (size !== chosen.size) {
        size = chosen.size;
        for (const u of units) {
          if (u.ParentId && chosen.has(u.ParentId.toLowerCase())) chosen.add(u.Id.toLowerCase());
        }
      }
      filter = { OrganizationUnitId: { in: [...chosen] } };
    }
    return this.prisma.employee.findMany({ where: { ...PRESENT_EMPLOYEE, ...filter }, select: { Id: true, PositionId: true } });
  }

  async launch(id: string) {
    const campaign = await this.findDraft(id);
    const employees = await this.population(campaign.ScopeType, parseTexts(campaign.ScopeIds));
    const extra = parseTexts(campaign.ExtraCompetencyIds);
    const creations: { EmployeeId: string; lines: { CompetencyId: string; ExpectedLevel: number | null }[] }[] = [];
    for (const employee of employees) {
      const lines = await this.evaluations.linesFor(employee, campaign.UsePositionRequirements, extra);
      if (lines.length) creations.push({ EmployeeId: employee.Id, lines });
    }
    if (!creations.length) {
      throw new BadRequestException('Aucun participant : personne n’a de compétence à évaluer dans la population choisie');
    }
    await this.prisma.$transaction(
      async (tx) => {
        const launched = await tx.competencyCampaign.updateMany({
          where: { Id: id, Status: 'draft' },
          data: { Status: 'open', LaunchedAt: new Date() },
        });
        if (!launched.count) throw new BadRequestException('Cette campagne est déjà lancée');
        for (const c of creations) {
          await tx.competencyEvaluation.create({ data: { CampaignId: id, EmployeeId: c.EmployeeId, lines: { create: c.lines } } });
        }
      },
      { timeout: 120_000 },
    );
    this.changed();
    for (const c of creations) {
      await this.notify(c.EmployeeId, 'Campagne d’évaluation des compétences', `${campaign.Name} : évaluez vos compétences.`);
    }
    return { participants: creations.length, withoutCompetency: employees.length - creations.length };
  }

  // Relance (cloche et email) de ceux qui n'ont pas transmis leur evaluation.
  async remind(id: string) {
    const campaign = await this.find(id);
    if (campaign.Status !== 'open') throw new BadRequestException('La campagne n’est pas en cours');
    const late = await this.prisma.competencyEvaluation.findMany({
      where: { CampaignId: id, Status: { in: ['todo', 'draft'] }, employee: PRESENT_EMPLOYEE },
      include: { employee: { select: { Id: true, Email: true, FirstName: true } } },
    });
    const title = 'Rappel : évaluation de compétences à compléter';
    const end = campaign.EndDate.toISOString().slice(0, 10).split('-').reverse().join('-');
    const message = `${campaign.Name} se termine le ${end}.`;
    for (const { employee } of late) await this.notify(employee.Id, title, message);
    // Les emails partent sans faire attendre l'ecran.
    void (async () => {
      for (const { employee } of late) {
        try {
          await this.mail.send({
            to: employee.Email,
            subject: title,
            html: renderEmailHtml({
              chipLabel: 'Compétences',
              title,
              bodyLines: [`Bonjour ${escapeHtml(employee.FirstName)},`, escapeHtml(message)],
              ctaLabel: 'Faire mon évaluation',
              ctaHref: `${frontendOrigin()}${MY_HREF}`,
            }),
          });
        } catch (err) {
          this.logger.error('Email de relance echoue', String(err));
        }
      }
    })();
    return { reminded: late.length };
  }

  async close(id: string) {
    const closed = await this.prisma.competencyCampaign.updateMany({
      where: { Id: id, Status: 'open' },
      data: { Status: 'closed' },
    });
    if (!closed.count) throw new BadRequestException('La campagne n’est pas en cours');
    this.changed();
    return { id };
  }
}
