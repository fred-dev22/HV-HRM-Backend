import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';
import { SaveEvaluationDto } from './competency.dto';
import { parseCriteria } from './criteria.util';
import { levelLabel, ProfileService } from './profile.service';
import { RequirementService } from './requirement.service';

const HR = 'COMPETENCE_ACCES';
export const MY_HREF = '/employee/competencies';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const WITH_DETAIL = {
  campaign: true,
  employee: { select: { FirstName: true, LastName: true } },
  lines: { include: { competency: { include: { levels: true, achievements: true } } } },
} as const;

// Auto-evaluation (COM02-US03) puis confirmation par le manager (COM02-US04).
@Injectable()
export class EvaluationService {
  private readonly logger = new Logger(EvaluationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly profiles: ProfileService,
    private readonly requirements: RequirementService,
    private readonly notifications: NotificationService,
  ) {}

  private changed() {
    this.notifications.broadcastData('competency');
  }

  private async notify(employeeId: string, title: string, message: string) {
    try {
      await this.notifications.create({ employeeId, type: 'system', title, message, href: MY_HREF });
    } catch (err) {
      this.logger.error('Notification echouee', err instanceof Error ? err.stack : String(err));
    }
  }

  // Les competences a evaluer d'un collaborateur : celles de son poste (si le
  // modele le prevoit), celles choisies pour la campagne et celles deja dans
  // son profil. Seules les competences actives sont retenues.
  async linesFor(employee: { Id: string; PositionId: string | null }, usePosition: boolean, extraIds: string[]) {
    const expected = new Map<string, number>();
    if (usePosition && employee.PositionId) {
      const { effective } = await this.requirements.get('position', employee.PositionId);
      for (const c of effective.competencies) expected.set(c.competencyId.toLowerCase(), c.level);
    }
    const known = await this.prisma.competencyEvaluationLine.findMany({
      where: { evaluation: { EmployeeId: employee.Id, Status: 'confirmed' } },
      select: { CompetencyId: true },
    });
    const ids = [...expected.keys(), ...extraIds, ...known.map((k) => k.CompetencyId)].map((id) => id.toLowerCase());
    const active = await this.prisma.competency.findMany({
      where: { Id: { in: [...new Set(ids)] }, Status: 'active' },
      select: { Id: true },
    });
    return active.map((c) => ({ CompetencyId: c.Id, ExpectedLevel: expected.get(c.Id.toLowerCase()) ?? null }));
  }

  async mine(me: string) {
    const rows = await this.prisma.competencyEvaluation.findMany({
      where: { EmployeeId: me },
      include: { campaign: true, _count: { select: { lines: true } } },
      orderBy: { CreatedAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.Id,
      title: r.campaign?.Name ?? 'Revue individuelle',
      endDate: r.campaign?.EndDate ?? null,
      status: r.Status,
      count: r._count.lines,
      open: (r.Status === 'todo' || r.Status === 'draft') && r.campaign?.Status !== 'closed',
    }));
  }

  private async find(id: string) {
    const row = await this.prisma.competencyEvaluation.findUnique({ where: { Id: id }, include: WITH_DETAIL });
    if (!row) throw new NotFoundException('Évaluation introuvable');
    return row;
  }

  async get(id: string, me: string, permissions: Set<string>) {
    const row = await this.find(id);
    const own = same(row.EmployeeId, me);
    const reviewer = !own && (permissions.has(HR) || (await this.profiles.manages(me, row.EmployeeId)));
    if (!own && !reviewer) throw new ForbiddenException('Cette évaluation ne vous concerne pas');
    // Le manager ne lit pas un brouillon : l'avis n'est pas encore donne.
    const hidden = !own && (row.Status === 'todo' || row.Status === 'draft');
    // Les niveaux du manager restent chez lui tant qu'il n'a pas confirme.
    const showManager = row.Status === 'confirmed';
    return {
      id: row.Id,
      employee: `${row.employee.FirstName} ${row.employee.LastName}`,
      title: row.campaign?.Name ?? 'Revue individuelle',
      instructions: row.campaign?.Instructions ?? '',
      status: row.Status,
      selfComment: hidden ? '' : row.SelfComment,
      managerComment: showManager ? row.ManagerComment : '',
      canSelfAssess: own && (row.Status === 'todo' || row.Status === 'draft') && row.campaign?.Status !== 'closed',
      canConfirm: reviewer && row.Status === 'submitted',
      lines: row.lines
        .map((l) => ({
          id: l.Id,
          name: l.competency.Name,
          levels: [...l.competency.levels]
            .sort((a, b) => a.Rank - b.Rank)
            .map((v) => ({ rank: v.Rank, label: v.Label, description: v.Description })),
          criteria: parseCriteria(l.competency.Criteria),
          expectedLabel: levelLabel(l.competency.levels, l.ExpectedLevel),
          selfLevel: hidden ? null : l.SelfLevel,
          selfComment: hidden ? '' : l.SelfComment,
          managerLevel: showManager ? l.ManagerLevel : null,
          managerComment: showManager ? l.ManagerComment : '',
          proofs: l.competency.achievements.filter((a) => same(a.EmployeeId, row.EmployeeId)).map((a) => a.Title),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  private lineUpdates(row: Awaited<ReturnType<EvaluationService['find']>>, dto: SaveEvaluationDto) {
    const byId = new Map(row.lines.map((l) => [l.Id.toLowerCase(), l]));
    return dto.lines.map((input) => {
      const line = byId.get(input.id.toLowerCase());
      if (!line) throw new BadRequestException('Ligne d’évaluation inconnue');
      const count = line.competency.levels.length;
      if (input.level && input.level > count) {
        throw new BadRequestException(`La compétence « ${line.competency.Name} » n’a que ${count} niveau(x)`);
      }
      return { line, level: input.level ?? null, comment: input.comment?.trim() ?? '' };
    });
  }

  // Toute competence doit avoir un niveau avant de transmettre ou de confirmer.
  private assertComplete(row: { lines: { Id: string }[] }, updates: { line: { Id: string }; level: number | null }[]) {
    const levels = new Map(updates.map((u) => [u.line.Id, u.level]));
    if (row.lines.some((l) => !levels.get(l.Id))) {
      throw new BadRequestException('Choisissez un niveau pour chaque compétence');
    }
  }

  async saveSelf(id: string, me: string, dto: SaveEvaluationDto) {
    const row = await this.find(id);
    if (!same(row.EmployeeId, me)) throw new ForbiddenException('Vous ne pouvez remplir que votre propre évaluation');
    if (row.Status !== 'todo' && row.Status !== 'draft') throw new BadRequestException('Cette évaluation est déjà transmise');
    if (row.campaign?.Status === 'closed') throw new BadRequestException('La campagne est clôturée');
    const updates = this.lineUpdates(row, dto);
    if (dto.submit) this.assertComplete(row, updates);
    await this.prisma.$transaction([
      ...updates.map((u) =>
        this.prisma.competencyEvaluationLine.update({
          where: { Id: u.line.Id },
          data: { SelfLevel: u.level, SelfComment: u.comment },
        }),
      ),
      this.prisma.competencyEvaluation.update({
        where: { Id: id },
        data: {
          Status: dto.submit ? 'submitted' : 'draft',
          SelfComment: dto.comment?.trim() ?? '',
          ...(dto.submit && { SubmittedAt: new Date() }),
        },
      }),
    ]);
    this.changed();
    if (dto.submit) await this.notifyReviewer(row.EmployeeId, `${row.employee.FirstName} ${row.employee.LastName}`);
    return { id };
  }

  // Le validateur direct, sinon le responsable de l'entite, sinon la RH.
  private async notifyReviewer(employeeId: string, name: string) {
    const title = 'Évaluation de compétences à confirmer';
    const message = `${name} a terminé son auto-évaluation.`;
    const employee = await this.prisma.employee.findUnique({
      where: { Id: employeeId },
      select: { DirectValidatorId: true, organizationUnit: { select: { ManagerId: true } } },
    });
    const manager = [employee?.DirectValidatorId, employee?.organizationUnit?.ManagerId].find(
      (m) => m && !same(m, employeeId),
    );
    if (manager) return this.notify(manager, title, message);
    await this.notifications.notifyEmployeesWithPermission(
      HR,
      { type: 'system', title, message, href: '/hr/competencies/profiles' },
      employeeId,
    );
  }

  async confirm(id: string, me: string, permissions: Set<string>, dto: SaveEvaluationDto) {
    const row = await this.find(id);
    if (same(row.EmployeeId, me)) throw new ForbiddenException('Vous ne pouvez pas confirmer votre propre évaluation');
    if (!permissions.has(HR) && !(await this.profiles.manages(me, row.EmployeeId))) {
      throw new ForbiddenException('Seul le manager du collaborateur ou la RH peut confirmer');
    }
    if (row.Status !== 'submitted') throw new BadRequestException('Cette évaluation n’attend pas de confirmation');
    const updates = this.lineUpdates(row, dto);
    this.assertComplete(row, updates);
    await this.prisma.$transaction([
      ...updates.map((u) =>
        this.prisma.competencyEvaluationLine.update({
          where: { Id: u.line.Id },
          data: { ManagerLevel: u.level, ManagerComment: u.comment },
        }),
      ),
      this.prisma.competencyEvaluation.update({
        where: { Id: id },
        data: { Status: 'confirmed', ManagerComment: dto.comment?.trim() ?? '', ConfirmedBy: me, ConfirmedAt: new Date() },
      }),
    ]);
    this.changed();
    await this.notify(row.EmployeeId, 'Votre évaluation de compétences est confirmée', 'Votre profil de compétences est à jour.');
    return { id };
  }

  async openReview(employeeId: string, me: string, permissions: Set<string>) {
    if (same(employeeId, me) || (!permissions.has(HR) && !(await this.profiles.manages(me, employeeId)))) {
      throw new ForbiddenException('Seul le manager du collaborateur ou la RH peut ouvrir une revue');
    }
    const employee = await this.prisma.employee.findUnique({
      where: { Id: employeeId },
      select: { Id: true, PositionId: true },
    });
    if (!employee) throw new NotFoundException('Collaborateur introuvable');
    const open = await this.prisma.competencyEvaluation.findFirst({
      where: { EmployeeId: employeeId, CampaignId: null, Status: { not: 'confirmed' } },
    });
    if (open) throw new BadRequestException('Une revue est déjà en cours pour ce collaborateur');
    const lines = await this.linesFor(employee, true, []);
    if (!lines.length) throw new BadRequestException('Aucune compétence à évaluer : définissez les exigences de son poste');
    const row = await this.prisma.competencyEvaluation.create({ data: { EmployeeId: employeeId, lines: { create: lines } } });
    this.changed();
    await this.notify(employeeId, 'Revue de vos compétences', 'Évaluez vos compétences avant votre entretien.');
    return { id: row.Id };
  }
}
