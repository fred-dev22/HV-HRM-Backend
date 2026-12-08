import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';
import { CompetencyLevelDto, CreateCompetencyDto, UpdateCompetencyDto } from './competency.dto';

export const DEFAULT_LEVELS = ['Débutant', 'Intermédiaire', 'Avancé', 'Expert'];

type CompetencyRow = {
  Id: string;
  Code: string;
  Name: string;
  Category: string;
  Description: string;
  Status: string;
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

const WITH_LEVELS = { levels: true } as const;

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
        levels: { create: levelRows(dto.levels ?? DEFAULT_LEVELS.map((label) => ({ label }))) },
      },
      include: WITH_LEVELS,
    });
    this.changed();
    return shape(row);
  }

  async update(id: string, dto: UpdateCompetencyDto, employeeId: string) {
    await this.findRaw(id);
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
        ...(levels && { levels: { deleteMany: {}, create: levels } }),
        ModifiedBy: employeeId,
        ModifiedAt: new Date(),
      },
      include: WITH_LEVELS,
    });
    this.changed();
    return shape(row);
  }

  // Rien n'utilise encore les competences : la suppression est possible. Des que
  // les postes ou les profils les referencent (COM01-US03, COM02), refuser ici
  // la suppression d'une competence utilisee et proposer de la rendre obsolete.
  async remove(id: string) {
    await this.findRaw(id);
    await this.prisma.competency.delete({ where: { Id: id } });
    this.changed();
    return { id };
  }
}
