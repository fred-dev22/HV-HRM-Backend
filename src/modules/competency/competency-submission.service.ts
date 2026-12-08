import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { escapeHtml, frontendOrigin, renderEmailHtml } from '../mail/email-templates';
import { MailService } from '../mail/mail.service';
import { NotificationService } from '../notification/notification.service';
import { DecideSubmissionDto } from './competency.dto';

const HREF = '/hr/competencies';
const VALIDATE = 'COMPETENCE_VALIDER';

const DECISION_TITLES = {
  approved: 'Référentiel de compétences approuvé',
  returned: 'Référentiel de compétences retourné pour correction',
  refused: 'Référentiel de compétences refusé',
} as const;

// Validation du referentiel (COM01-US02) : la RH soumet d'un coup tous ses
// brouillons, le validateur approuve, retourne ou refuse le lot entier. Un seul
// lot attend a la fois. Les notifications ne font jamais echouer l'action.
@Injectable()
export class CompetencySubmissionService {
  private readonly logger = new Logger(CompetencySubmissionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly mail: MailService,
  ) {}

  private changed() {
    this.notifications.broadcastData('competency');
  }

  async pending(employeeId: string, canValidate: boolean) {
    const row = await this.prisma.competencySubmission.findFirst({
      where: { Status: 'pending' },
      include: { _count: { select: { competencies: true } } },
    });
    if (!row) return null;
    const author = await this.prisma.employee.findUnique({
      where: { Id: row.SubmittedBy },
      select: { FirstName: true, LastName: true, IsSystem: true },
    });
    return {
      id: row.Id,
      submittedAt: row.SubmittedAt,
      // Le compte systeme ne s'affiche nulle part.
      submittedByName: author && !author.IsSystem ? `${author.FirstName} ${author.LastName}` : '',
      count: row._count.competencies,
      mine: row.SubmittedBy === employeeId,
      canDecide: canValidate,
    };
  }

  async submit(employeeId: string) {
    const count = await this.prisma.$transaction(
      async (tx) => {
        if (await tx.competencySubmission.findFirst({ where: { Status: 'pending' } })) {
          throw new BadRequestException('Un lot attend déjà la validation : attendez la décision ou annulez-le');
        }
        const submission = await tx.competencySubmission.create({ data: { SubmittedBy: employeeId } });
        const moved = await tx.competency.updateMany({
          where: { Status: 'draft' },
          data: { Status: 'pending', SubmissionId: submission.Id },
        });
        if (moved.count === 0) throw new BadRequestException('Aucun brouillon à soumettre');
        return moved.count;
      },
      { isolationLevel: 'Serializable' },
    );
    this.changed();
    void this.notifyValidators(employeeId, count);
    return { count };
  }

  // Passe le lot de « pending » a sa nouvelle situation et replace ses
  // competences, dans une seule transaction.
  private async close(id: string, status: string, competencyStatus: string, data: { Reason?: string; DecidedBy: string }) {
    const count = await this.prisma.$transaction(async (tx) => {
      const closed = await tx.competencySubmission.updateMany({
        where: { Id: id, Status: 'pending' },
        data: { Status: status, DecidedAt: new Date(), ...data },
      });
      if (closed.count === 0) throw new BadRequestException('Ce lot a déjà été traité');
      const moved = await tx.competency.updateMany({
        where: { SubmissionId: id },
        data: { Status: competencyStatus },
      });
      return moved.count;
    });
    this.changed();
    return count;
  }

  private async findPending(id: string) {
    const row = await this.prisma.competencySubmission.findUnique({ where: { Id: id } });
    if (!row) throw new NotFoundException('Lot introuvable');
    return row;
  }

  async decide(id: string, dto: DecideSubmissionDto, employeeId: string) {
    const reason = dto.reason?.trim() ?? '';
    if (dto.decision !== 'approved' && !reason) {
      throw new BadRequestException('Indiquez le motif : l’auteur doit savoir quoi corriger');
    }
    const row = await this.findPending(id);
    const count = await this.close(id, dto.decision, dto.decision === 'approved' ? 'active' : 'draft', {
      Reason: dto.decision === 'approved' ? '' : reason,
      DecidedBy: employeeId,
    });
    if (row.SubmittedBy !== employeeId) {
      void this.notifyAuthor(row.SubmittedBy, dto.decision, count, reason);
    }
    return { count };
  }

  async cancel(id: string, employeeId: string) {
    const row = await this.findPending(id);
    if (row.SubmittedBy !== employeeId) {
      throw new ForbiddenException('Seule la personne qui a soumis le lot peut l’annuler');
    }
    const count = await this.close(id, 'cancelled', 'draft', { DecidedBy: employeeId });
    return { count };
  }

  private async email(to: string, firstName: string, title: string, message: string) {
    await this.mail.send({
      to,
      subject: title,
      html: renderEmailHtml({
        chipLabel: 'Compétences',
        title,
        bodyLines: [`Bonjour ${escapeHtml(firstName)},`, escapeHtml(message)],
        ctaLabel: 'Ouvrir le référentiel',
        ctaHref: `${frontendOrigin()}${HREF}`,
      }),
    });
  }

  private async notifyValidators(authorId: string, count: number) {
    try {
      const title = 'Référentiel de compétences à valider';
      const message = `${count} compétence(s) attendent votre validation.`;
      await this.notifications.notifyEmployeesWithPermission(VALIDATE, { type: 'system', title, message, href: HREF }, authorId);
      const validators = await this.prisma.employee.findMany({
        where: {
          IsDeleted: false,
          IsSystem: false,
          Status: { not: 'Inactive' },
          Id: { not: authorId },
          user: { is: { IsActive: true, userPermissions: { some: { permission: { Code: VALIDATE } } } } },
        },
        select: { Email: true, FirstName: true },
      });
      for (const v of validators) await this.email(v.Email, v.FirstName, title, message);
    } catch (err) {
      this.logger.error('Notification des validateurs echouee', err instanceof Error ? err.stack : String(err));
    }
  }

  private async notifyAuthor(authorId: string, decision: keyof typeof DECISION_TITLES, count: number, reason: string) {
    try {
      const title = DECISION_TITLES[decision];
      const message =
        decision === 'approved'
          ? `${count} compétence(s) sont maintenant actives.`
          : `${count} compétence(s) repassent en brouillon. Motif : ${reason}`;
      const author = await this.prisma.employee.findUnique({
        where: { Id: authorId },
        select: { Email: true, FirstName: true, IsSystem: true },
      });
      if (!author || author.IsSystem) return;
      await this.notifications.create({ employeeId: authorId, type: 'system', title, message: message.slice(0, 500), href: HREF });
      await this.email(author.Email, author.FirstName, title, message);
    } catch (err) {
      this.logger.error('Notification de l auteur echouee', err instanceof Error ? err.stack : String(err));
    }
  }
}
