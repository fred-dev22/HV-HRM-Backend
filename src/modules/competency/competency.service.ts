import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';
import { CompetencyLevelDto, CreateCompetencyDto, UpdateCompetencyDto } from './competency.dto';
import { criteriaJson, parseCriteria } from './criteria.util';

export const DEFAULT_LEVELS = ['Débutant', 'Intermédiaire', 'Avancé', 'Expert'];

type CompetencyRow = {
  Id: string;
  Code: string;
  Name: string;
  Category: string;
  Description: string;
  Status: string;
  submission?: { Status: string; Reason: string } | null;
  Criteria?: string;
  levels: { Rank: number; Label: string; Description: string }[];
};

function shape(row: CompetencyRow) {
  return {
    id: row.Id,
    code: row.Code,
    name: row.Name,
    category: row.Category,
    description: row.Description,
    status: row.Status,
    // Motif du dernier retour ou refus, tant que la competence reste a corriger.
    review:
      row.Status === 'draft' && (row.submission?.Status === 'returned' || row.submission?.Status === 'refused')
        ? { decision: row.submission.Status, reason: row.submission.Reason }
        : null,
    criteria: parseCriteria(row.Criteria),
    levels: [...row.levels]
      .sort((a, b) => a.Rank - b.Rank)
      .map((l) => ({ rank: l.Rank, label: l.Label, description: l.Description })),
  };
}

// Le rang suit l'ordre de saisie.
function levelRows(levels: CompetencyLevelDto[]) {
  const labels = new Set<string>();
  return levels.map((level, index) => {
    const label = level.label.trim();
    if (!label) throw new BadRequestException('Chaque niveau doit avoir un libellé');
    if (labels.has(label.toLowerCase())) throw new BadRequestException(`Le niveau « ${label} » est saisi deux fois`);
    labels.add(label.toLowerCase());
    return { Rank: index + 1, Label: label, Description: level.description?.trim() ?? '' };
  });
}

const WITH_LEVELS = { levels: true, submission: { select: { Status: true, Reason: true } } } as const;

const PENDING_MESSAGE = 'Cette compétence attend la validation : annulez la soumission ou attendez la décision';

@Injectable()
export class CompetencyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  private changed() {
    this.notifications.broadcastData('competency');
  }

  private async findRaw(id: string) {
    const row = await this.prisma.competency.findUnique({ where: { Id: id } });
    if (!row) throw new NotFoundException('Compétence introuvable');
    return row;
  }

  private async assertCodeFree(code: string, exceptId?: string) {
    const other = await this.prisma.competency.findUnique({ where: { Code: code } });
    if (other && other.Id !== exceptId) {
      throw new BadRequestException(`Le code « ${code} » est déjà utilisé par la compétence « ${other.Name} »`);
    }
  }

  // Code suivant : plus grand numero COMxxx existant + 1.
  private async nextCode() {
    const rows = await this.prisma.competency.findMany({ where: { Code: { startsWith: 'COM' } }, select: { Code: true } });
    const last = rows.reduce((max, r) => Math.max(max, Number(/^COM(\d+)$/.exec(r.Code)?.[1] ?? 0)), 0);
    return `COM${String(last + 1).padStart(3, '0')}`;
  }

  async findAll() {
    const rows = await this.prisma.competency.findMany({ include: WITH_LEVELS, orderBy: { Name: 'asc' } });
    return rows.map(shape);
  }

  async create(dto: CreateCompetencyDto, employeeId: string) {
    const code = dto.code?.trim().toUpperCase() || (await this.nextCode());
    await this.assertCodeFree(code);
    const row = await this.prisma.competency.create({
      data: {
        Code: code,
        Name: dto.name.trim(),
        Category: dto.category.trim(),
        Description: dto.description?.trim() ?? '',
        CreatedBy: employeeId,
        ...(dto.criteria && { Criteria: criteriaJson(dto.criteria) }),
        levels: { create: levelRows(dto.levels ?? DEFAULT_LEVELS.map((label) => ({ label }))) },
      },
      include: WITH_LEVELS,
    });
    this.changed();
    return shape(row);
  }

  // Une competence approuvee ne change pas dans le dos du validateur : la RH la
  // remet en brouillon puis la soumet a nouveau.
  private assertEditable(current: string, dto: UpdateCompetencyDto, canValidate: boolean) {
    if (current === 'pending') throw new BadRequestException(PENDING_MESSAGE);
    const { status, ...content } = dto;
    if (status && status !== current) {
      const allowed: Record<string, string[]> = { draft: [], active: ['draft', 'obsolete'], obsolete: ['draft', 'active'] };
      if (!allowed[current]?.includes(status)) {
        throw new BadRequestException('Un brouillon devient actif seulement après validation du référentiel');
      }
    }
    const contentChanged = Object.values(content).some((v) => v !== undefined);
    if (contentChanged && current !== 'draft' && status !== 'draft' && !canValidate) {
      throw new BadRequestException('Compétence approuvée : remettez-la en brouillon pour la modifier');
    }
  }

  async update(id: string, dto: UpdateCompetencyDto, employeeId: string, canValidate = false) {
    const current = await this.findRaw(id);
    this.assertEditable(current.Status, dto, canValidate);
    const code = dto.code?.trim().toUpperCase();
    if (code) await this.assertCodeFree(code, id);
    const levels = dto.levels ? levelRows(dto.levels) : undefined;
    const row = await this.prisma.competency.update({
      where: { Id: id },
      data: {
        ...(code && { Code: code }),
        ...(dto.name !== undefined && { Name: dto.name.trim() }),
        ...(dto.category !== undefined && { Category: dto.category.trim() }),
        ...(dto.description !== undefined && { Description: dto.description.trim() }),
        ...(dto.status !== undefined && { Status: dto.status }),
        // Remise en brouillon : l'ancien motif de retour ne la concerne plus.
        ...(dto.status === 'draft' && { SubmissionId: null }),
        ...(levels && { levels: { deleteMany: {}, create: levels } }),
        ...(dto.criteria && { Criteria: criteriaJson(dto.criteria) }),
        ModifiedBy: employeeId,
        ModifiedAt: new Date(),
      },
      include: WITH_LEVELS,
    });
    this.changed();
    return shape(row);
  }

  // Une competence exigee par un metier ou un poste, ou presente dans le profil
  // d'un collaborateur, ne se supprime pas : on la rend obsolete.
  async remove(id: string, canValidate = false) {
    const current = await this.findRaw(id);
    if (current.Status === 'pending') throw new BadRequestException(PENDING_MESSAGE);
    if (current.Status !== 'draft' && !canValidate) {
      throw new BadRequestException('Compétence approuvée : rendez-la obsolète plutôt que de la supprimer');
    }
    const used = await this.prisma.requiredCompetency.count({ where: { CompetencyId: id } });
    if (used > 0) {
      throw new BadRequestException(`Compétence exigée par ${used} métier(s) ou poste(s) : retirez-la d’abord ou rendez-la obsolète`);
    }
    const inProfiles =
      (await this.prisma.competencyEvaluationLine.count({ where: { CompetencyId: id } })) +
      (await this.prisma.employeeAchievement.count({ where: { CompetencyId: id } }));
    if (inProfiles > 0) {
      throw new BadRequestException('Compétence présente dans des profils ou des évaluations : rendez-la obsolète');
    }
    await this.prisma.competency.delete({ where: { Id: id } });
    this.changed();
    return { id };
  }
}
