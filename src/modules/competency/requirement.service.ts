import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';
import { SaveRequirementsDto } from './competency.dto';
import { cleanTexts, criteriaJson, parseCriteria, parseTexts } from './criteria.util';

export type TargetType = 'job' | 'position';

const WITH_COMPETENCIES = {
  competencies: { include: { competency: { include: { levels: true } } } },
} as const;

type SheetRow = {
  Diplomas: string;
  Trainings: string;
  Criteria: string;
  competencies: {
    CompetencyId: string;
    Level: number;
    competency: { Code: string; Name: string; Status: string; levels: { Rank: number; Label: string }[] };
  }[];
};

function shape(sheet: SheetRow | null) {
  const competencies = (sheet?.competencies ?? []).map((r) => {
    // Le niveau attendu suit la competence : si elle en a perdu, on retient le
    // plus eleve restant.
    const levels = [...r.competency.levels].sort((a, b) => a.Rank - b.Rank);
    const level = Math.min(r.Level, levels.length);
    return {
      competencyId: r.CompetencyId,
      code: r.competency.Code,
      name: r.competency.Name,
      status: r.competency.Status,
      level,
      levelLabel: levels[level - 1]?.Label ?? '',
    };
  });
  return {
    competencies: competencies.sort((a, b) => a.name.localeCompare(b.name)),
    diplomas: parseTexts(sheet?.Diplomas),
    trainings: parseTexts(sheet?.Trainings),
    criteria: parseCriteria(sheet?.Criteria),
  };
}

type Requirements = ReturnType<typeof shape>;

// Ce qui s'applique a un poste : les exigences du metier, completees ou
// remplacees (niveau attendu, coefficient) par celles du poste.
export function mergeRequirements(own: Requirements, inherited: Requirements | null): Requirements {
  if (!inherited) return own;
  const competencies = new Map(inherited.competencies.map((c) => [c.competencyId, c]));
  for (const c of own.competencies) competencies.set(c.competencyId, c);
  const criteria = new Map(inherited.criteria.map((c) => [c.label.toLowerCase(), c]));
  for (const c of own.criteria) criteria.set(c.label.toLowerCase(), c);
  return {
    competencies: [...competencies.values()].sort((a, b) => a.name.localeCompare(b.name)),
    diplomas: cleanTexts([...inherited.diplomas, ...own.diplomas]),
    trainings: cleanTexts([...inherited.trainings, ...own.trainings]),
    criteria: [...criteria.values()],
  };
}

@Injectable()
export class RequirementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  private where(type: TargetType, id: string) {
    return type === 'job' ? { JobId: id } : { PositionId: id };
  }

  private async findTarget(type: TargetType, id: string) {
    if (type === 'job') {
      const job = await this.prisma.job.findUnique({ where: { Id: id } });
      if (!job) throw new NotFoundException('Métier introuvable');
      return { title: job.Title, jobId: null };
    }
    const position = await this.prisma.position.findUnique({ where: { Id: id } });
    if (!position) throw new NotFoundException('Poste introuvable');
    return { title: position.Title, jobId: position.JobId };
  }

  private findSheet(type: TargetType, id: string) {
    return this.prisma.requirementSheet.findFirst({ where: this.where(type, id), include: WITH_COMPETENCIES });
  }

  async overview() {
    const [jobs, positions, sheets] = await Promise.all([
      this.prisma.job.findMany({ where: { IsActive: true }, orderBy: { Title: 'asc' } }),
      this.prisma.position.findMany({ include: { job: { select: { Title: true } } }, orderBy: { Title: 'asc' } }),
      this.prisma.requirementSheet.findMany({
        select: { JobId: true, PositionId: true, _count: { select: { competencies: true } } },
      }),
    ]);
    const count = new Map(sheets.map((s) => [s.JobId ?? s.PositionId, s._count.competencies]));
    return [
      ...jobs.map((j) => ({
        type: 'job' as const,
        id: j.Id,
        code: j.Code,
        title: j.Title,
        jobTitle: '',
        ownCount: count.get(j.Id) ?? 0,
        inheritedCount: 0,
        defined: count.has(j.Id),
      })),
      ...positions.map((p) => ({
        type: 'position' as const,
        id: p.Id,
        code: p.Code,
        title: p.Title,
        jobTitle: p.job.Title,
        ownCount: count.get(p.Id) ?? 0,
        inheritedCount: count.get(p.JobId) ?? 0,
        defined: count.has(p.Id) || count.has(p.JobId),
      })),
    ];
  }

  async get(type: TargetType, id: string) {
    const target = await this.findTarget(type, id);
    const own = shape(await this.findSheet(type, id));
    const inherited = target.jobId ? shape(await this.findSheet('job', target.jobId)) : null;
    return { title: target.title, own, inherited, effective: mergeRequirements(own, inherited) };
  }

  // Seule une competence approuvee peut etre ajoutee ; celles deja presentes
  // restent, meme remises en brouillon ou devenues obsoletes depuis.
  private async checkCompetencies(dto: SaveRequirementsDto, alreadyThere: Set<string>) {
    const ids = dto.competencies.map((c) => c.competencyId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Une compétence est indiquée deux fois');
    }
    const rows = await this.prisma.competency.findMany({ where: { Id: { in: ids } }, include: { levels: true } });
    const byId = new Map(rows.map((r) => [r.Id.toLowerCase(), r]));
    for (const wanted of dto.competencies) {
      const row = byId.get(wanted.competencyId.toLowerCase());
      if (!row) throw new BadRequestException('Compétence introuvable');
      if (row.Status !== 'active' && !alreadyThere.has(row.Id.toLowerCase())) {
        throw new BadRequestException(`La compétence « ${row.Name} » n’est pas active : faites-la valider d’abord`);
      }
      if (wanted.level > row.levels.length) {
        throw new BadRequestException(`La compétence « ${row.Name} » n’a que ${row.levels.length} niveau(x)`);
      }
    }
  }

  async save(type: TargetType, id: string, dto: SaveRequirementsDto, employeeId: string) {
    await this.findTarget(type, id);
    const existing = await this.findSheet(type, id);
    await this.checkCompetencies(dto, new Set(existing?.competencies.map((c) => c.CompetencyId.toLowerCase())));

    const diplomas = cleanTexts(dto.diplomas);
    const trainings = cleanTexts(dto.trainings);
    const rows = dto.competencies.map((c) => ({ CompetencyId: c.competencyId, Level: c.level }));
    const data = {
      Diplomas: JSON.stringify(diplomas),
      Trainings: JSON.stringify(trainings),
      Criteria: criteriaJson(dto.criteria),
      ModifiedBy: employeeId,
      ModifiedAt: new Date(),
    };
    const empty = !rows.length && !diplomas.length && !trainings.length && data.Criteria === '[]';

    if (empty) {
      if (existing) await this.prisma.requirementSheet.delete({ where: { Id: existing.Id } });
    } else if (existing) {
      await this.prisma.requirementSheet.update({
        where: { Id: existing.Id },
        data: { ...data, competencies: { deleteMany: {}, create: rows } },
      });
    } else {
      await this.prisma.requirementSheet.create({
        data: { ...data, ...this.where(type, id), competencies: { create: rows } },
      });
    }
    this.notifications.broadcastData('competency');
    return this.get(type, id);
  }
}
