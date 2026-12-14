import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { collaboratorScope } from '../../common/utils/team-scope.util';
import { AttachmentService } from '../attachment/attachment.service';
import { NotificationService } from '../notification/notification.service';
import { AchievementDto } from './competency.dto';
import { RequirementService } from './requirement.service';

const HR = 'COMPETENCE_ACCES';

// Employes reels et presents (jamais le compte systeme).
export const PRESENT_EMPLOYEE = { IsDeleted: false, IsSystem: false, Status: { not: 'Inactive' } } as const;

const day = (value?: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

export const levelLabel = (levels: { Rank: number; Label: string }[], rank: number | null | undefined) =>
  rank ? (levels.find((l) => l.Rank === rank)?.Label ?? `Niveau ${rank}`) : '';

type CurrentLevel = {
  competencyId: string;
  name: string;
  level: number;
  levelLabel: string;
  assessedAt: Date | null;
  expectedLevel: number | null;
  expectedLabel: string;
};

// Le profil de competences (COM02-US01) n'a pas de ligne a lui : tout
// collaborateur en a un des son arrivee. Les niveaux viennent des evaluations
// confirmees, le reste de ce que le collaborateur y ajoute.
@Injectable()
export class ProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requirements: RequirementService,
    private readonly notifications: NotificationService,
    private readonly attachments: AttachmentService,
  ) {}

  private changed() {
    this.notifications.broadcastData('competency');
  }

  // Manager au sens des autres modules (son equipe). Jamais soi-meme.
  async manages(me: string, employeeId: string) {
    if (me.toLowerCase() === employeeId.toLowerCase()) return false;
    const scope = await collaboratorScope(this.prisma, me);
    return (await this.prisma.employee.count({ where: { Id: employeeId, ...PRESENT_EMPLOYEE, OR: scope.or } })) > 0;
  }

  async profileFor(employeeId: string, me: string, permissions: Set<string>) {
    const own = me.toLowerCase() === employeeId.toLowerCase();
    if (!own && !permissions.has(HR) && !(await this.manages(me, employeeId))) {
      throw new ForbiddenException('Ce profil n’est visible que du collaborateur, de son manager et des RH');
    }
    return this.profile(employeeId);
  }

  async profile(employeeId: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { Id: employeeId },
      select: { Id: true, FirstName: true, LastName: true, PositionId: true, position: { select: { Title: true } } },
    });
    if (!employee) throw new NotFoundException('Collaborateur introuvable');

    const [lines, achievements, required] = await Promise.all([
      this.prisma.competencyEvaluationLine.findMany({
        where: { evaluation: { EmployeeId: employeeId, Status: 'confirmed' } },
        include: {
          competency: { include: { levels: true } },
          evaluation: { select: { ConfirmedAt: true, ConfirmedBy: true, campaign: { select: { Name: true } } } },
        },
      }),
      this.prisma.employeeAchievement.findMany({
        where: { EmployeeId: employeeId },
        include: { competency: { select: { Name: true } } },
        orderBy: { CreatedAt: 'desc' },
      }),
      employee.PositionId ? this.requirements.get('position', employee.PositionId) : null,
    ]);

    const reviewers = await this.prisma.employee.findMany({
      where: { Id: { in: lines.map((l) => l.evaluation.ConfirmedBy).filter((v): v is string => !!v) }, IsSystem: false },
      select: { Id: true, FirstName: true, LastName: true },
    });
    const names = new Map(reviewers.map((r) => [r.Id, `${r.FirstName} ${r.LastName}`]));

    const history = lines
      .map((l) => ({
        competencyId: l.CompetencyId,
        name: l.competency.Name,
        date: l.evaluation.ConfirmedAt!,
        campaign: l.evaluation.campaign?.Name ?? 'Revue individuelle',
        reviewer: names.get(l.evaluation.ConfirmedBy ?? '') ?? '',
        selfLevel: levelLabel(l.competency.levels, l.SelfLevel),
        level: l.ManagerLevel ?? 0,
        levelLabel: levelLabel(l.competency.levels, l.ManagerLevel),
        comment: l.ManagerComment,
      }))
      .sort((a, b) => b.date.getTime() - a.date.getTime());

    // Niveau actuel : la derniere evaluation confirmee de chaque competence,
    // complete par ce que le poste attend.
    const current = new Map<string, CurrentLevel>();
    for (const h of history) {
      if (!current.has(h.competencyId)) {
        current.set(h.competencyId, {
          competencyId: h.competencyId,
          name: h.name,
          level: h.level,
          levelLabel: h.levelLabel,
          assessedAt: h.date,
          expectedLevel: null,
          expectedLabel: '',
        });
      }
    }
    for (const r of required?.effective.competencies ?? []) {
      const row = current.get(r.competencyId) ?? {
        competencyId: r.competencyId,
        name: r.name,
        level: 0,
        levelLabel: '',
        assessedAt: null,
        expectedLevel: null,
        expectedLabel: '',
      };
      current.set(r.competencyId, { ...row, expectedLevel: r.level, expectedLabel: r.levelLabel });
    }

    return {
      employeeId: employee.Id,
      name: `${employee.FirstName} ${employee.LastName}`,
      position: employee.position?.Title ?? '',
      competencies: [...current.values()].sort((a, b) => a.name.localeCompare(b.name)),
      achievements: achievements.map((a) => ({
        id: a.Id,
        kind: a.Kind,
        title: a.Title,
        organization: a.Organization,
        description: a.Description,
        startDate: day(a.StartDate),
        endDate: day(a.EndDate),
        validUntil: day(a.ValidUntil),
        competencyId: a.CompetencyId,
        competencyName: a.competency?.Name ?? '',
      })),
      history,
    };
  }

  async activeCompetencies() {
    const rows = await this.prisma.competency.findMany({ where: { Status: 'active' }, orderBy: { Name: 'asc' } });
    return rows.map((c) => ({ id: c.Id, name: c.Name }));
  }

  private achievementData(dto: AchievementDto) {
    const date = (value?: string | null) => (value ? new Date(value.slice(0, 10)) : null);
    const [start, end] = [date(dto.startDate), date(dto.endDate)];
    if (start && end && end < start) throw new BadRequestException('La date de fin précède la date de début');
    return {
      Kind: dto.kind,
      Title: dto.title.trim(),
      Organization: dto.organization?.trim() ?? '',
      Description: dto.description?.trim() ?? '',
      StartDate: start,
      EndDate: end,
      ValidUntil: date(dto.validUntil),
      CompetencyId: dto.competencyId || null,
    };
  }

  async addAchievement(me: string, dto: AchievementDto) {
    const row = await this.prisma.employeeAchievement.create({ data: { ...this.achievementData(dto), EmployeeId: me } });
    this.changed();
    return { id: row.Id };
  }

  private async findOwnAchievement(id: string, me: string) {
    const row = await this.prisma.employeeAchievement.findUnique({ where: { Id: id } });
    if (!row || row.EmployeeId.toLowerCase() !== me.toLowerCase()) throw new NotFoundException('Élément introuvable');
    return row;
  }

  async updateAchievement(id: string, me: string, dto: AchievementDto) {
    await this.findOwnAchievement(id, me);
    await this.prisma.employeeAchievement.update({ where: { Id: id }, data: this.achievementData(dto) });
    this.changed();
    return { id };
  }

  async removeAchievement(id: string, me: string) {
    await this.findOwnAchievement(id, me);
    // Par le service des pieces jointes, qui retire aussi le fichier du serveur.
    const files = await this.prisma.attachment.findMany({ where: { EntityType: 'EmployeeAchievement', EntityId: id } });
    for (const file of files) await this.attachments.remove(file.Id, file.CreatedBy);
    await this.prisma.employeeAchievement.delete({ where: { Id: id } });
    this.changed();
    return { id };
  }

  private async summaries(where: object) {
    const rows = await this.prisma.employee.findMany({
      where,
      select: {
        Id: true,
        FirstName: true,
        LastName: true,
        position: { select: { Title: true } },
        competencyEvaluations: {
          select: { Id: true, Status: true, ConfirmedAt: true, lines: { select: { CompetencyId: true } } },
        },
      },
      orderBy: [{ LastName: 'asc' }, { FirstName: 'asc' }],
    });
    return rows.map((e) => {
      const confirmed = e.competencyEvaluations.filter((v) => v.Status === 'confirmed');
      const dates = confirmed.map((v) => v.ConfirmedAt?.getTime() ?? 0);
      return {
        employeeId: e.Id,
        name: `${e.FirstName} ${e.LastName}`,
        position: e.position?.Title ?? '',
        assessed: new Set(confirmed.flatMap((v) => v.lines.map((l) => l.CompetencyId))).size,
        lastReview: dates.length ? new Date(Math.max(...dates)) : null,
        toConfirm: e.competencyEvaluations.filter((v) => v.Status === 'submitted').map((v) => v.Id),
        inProgress: e.competencyEvaluations.some((v) => v.Status === 'todo' || v.Status === 'draft'),
      };
    });
  }

  everyone() {
    return this.summaries(PRESENT_EMPLOYEE);
  }

  async team(me: string) {
    const scope = await collaboratorScope(this.prisma, me);
    return this.summaries({ ...PRESENT_EMPLOYEE, Id: { not: me }, OR: scope.or });
  }
}
