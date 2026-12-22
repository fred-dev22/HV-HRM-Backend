import { assertMayCreateFor } from '../../common/utils/act-for-other.util';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  ApproverSpec,
  canDecide,
  directValidatorChainSpecs,
  directValidatorSpec,
  findApplicableStep as findApplicableApproverStep,
  resolveApprovers,
  DECISION_PRIMARY_INCLUDE,
  markActingAsInterim,
  withOnBehalfOf,
} from '../../common/utils/approver-resolution.util';
import { ApprovalPoolService } from '../approval-pool/approval-pool.service';
import { LeaveTransactionService } from '../leave-transaction/leave-transaction.service';
import {
  DeclineLeaveChangeDto,
  HrCancelLeaveRequestDto,
  HrModifyLeaveRequestDto,
  RequestLeaveChangeDto,
} from './dto/hr-change-leave-request.dto';
import {
  WorkflowNotifierService,
  WorkflowContext,
} from '../notification/workflow-notifier.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { formatDateFr, periodSuffixFr } from '../mail/email-templates';
import { generateApprovalToken } from '../../common/approval-token';
import { isEligible } from '../../common/utils/eligibility.util';
import { leaveSlotRange, leaveSlotsOverlap } from './leave-slots';
import { ListQuery, pageWindow } from '../../common/utils/list-query.util';
import { nextReferenceCode, retryOnReferenceCodeConflict } from '../../common/utils/reference-code.util';
import { CreateLeaveRequestDto } from './dto/create-leave-request.dto';
import { UpdateLeaveRequestDto } from './dto/update-leave-request.dto';
import { DecideLeaveRequestDto } from './dto/decide-leave-request.dto';

const DAY_KEYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

// Statuts pendant lesquels une demande occupe un jour du calendrier de
// l'employe — utilise pour detecter les chevauchements.
const OVERLAPPING_STATUSES = [
  'Pending',
  'InApprovalN1',
  'InApprovalN2',
  'InApprovalN3',
  'InApprovalN4',
  'Approved',
  'Consumed',
  'Registered',
  'Done',
];

const IN_APPROVAL_STATUSES = ['InApprovalN1', 'InApprovalN2', 'InApprovalN3', 'InApprovalN4'];
const EDITABLE_STATUSES = ['Draft', 'Returned'];

// Applique a chaque create/update mutant une demande — sans ça la reponse
// renvoyee par l'endpoint (utilisee par le front pour patcher sa liste en
// place) n'a pas employee/leaveType et la ligne s'affiche avec un nom et
// des initiales vides jusqu'au prochain rechargement complet.
const PENDING_STATUSES = ['Pending', 'InApprovalN1', 'InApprovalN2', 'InApprovalN3', 'InApprovalN4'];

const LEAVE_REQUEST_INCLUDE = {
  employee: { select: { Id: true, FullName: true, EmployeeNumber: true } },
  leaveType: true,
  interimEmployee: { select: { Id: true, FullName: true } },
  createdByEmployee: { select: { Id: true, FullName: true } },
} as const;

@Injectable()
export class LeaveRequestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvalPoolService: ApprovalPoolService,
    private readonly leaveTransactionService: LeaveTransactionService,
    private readonly notifier: WorkflowNotifierService,
    private readonly realtime: RealtimeGateway,
  ) {}

  // ── Helpers ──────────────────────────────────────────────────────────

  private async toContext(lr: {
    Id: string;
    ReferenceCode: string;
    EmployeeId: string;
    CreatedBy: string;
    LeaveTypeId: string;
    StartDate: Date;
    StartPeriod: string;
    EndDate: Date;
    EndPeriod: string;
    DaysCount: unknown;
    Reason?: string | null;
    InterimEmployeeId?: string | null;
    leaveType?: { Name: string; DaysPerYear?: unknown } | null;
    interimEmployee?: { FullName: string } | null;
    employee?: { OrganizationUnitId: string; EmployeeCategoryId: string | null } | null;
  }): Promise<WorkflowContext> {
    // Retour client du 23/09 : l'intérimaire n'apparaissait jamais dans
    // l'email de notification envoyé au validateur, ajouté ici plutôt que
    // dans le corps du message pour rester dans le même format "détails"
    // que le reste. Retour client du 28/09 : la ligne "Justificatif :
    // Requis/Non requis" est remplacée par "Motif", avec le texte réellement
    // saisi par l'employé dans le champ Motif de la demande (omise si le
    // motif, optionnel, est vide). interimEmployeeId
    // permet en plus à notifySubmitted (WorkflowNotifierService) de
    // notifier l'intérimaire lui-même, ce qu'il ne faisait jamais avant.
    // Solde (retour client du 23/09, 2e passage) : demandé dans l'email de
    // demande au manager ET dans les emails de confirmation à l'employé
    // (approuvée/refusée/...) : comme les deux partagent ce même details[],
    // l'ajouter ici couvre les deux d'un coup. C'est le solde ACTUEL de
    // l'employé pour ce type (pas encore décompté de cette demande tant
    // qu'elle n'est pas approuvée, voir adjustBalance), pour que le
    // validateur puisse juger s'il y a assez de jours ; illimité (jours/an
    // = 0) affiché à part plutôt qu'un solde qui ne veut rien dire.
    const daysPerYear = Number(lr.leaveType?.DaysPerYear ?? 0);
    const soldeValue = daysPerYear <= 0
      ? 'Illimité'
      : `${await this.leaveTransactionService.getBalance(lr.EmployeeId, lr.LeaveTypeId)} jour(s)`;
    // Retour client du 24/09 : "Matin"/"Après-midi" n'apparaissait jamais
    // dans l'email (seule la date, sans la demi-journée), alors que c'est
    // ce que l'employé a choisi dans le formulaire (voir "Début absence"
    // dans AbsenceCreate.vue). Rien n'est ajouté pour "full", la journée
    // entière n'a pas besoin d'être précisée (voir periodSuffixFr).
    const periodSuffix = periodSuffixFr;
    // Reprise prevue (retour client du 24/09) : meme calcul que l'apercu du
    // formulaire de creation (AbsenceCreate.vue), absent jusqu'ici de
    // l'email. Necessite l'unite/categorie de l'employe pour resoudre le
    // calendrier applicable ; silencieusement omis si non disponible
    // (findOneRaw les inclut toujours, mais toContext reste appelable avec
    // un objet plus restreint).
    const resume = lr.employee
      ? await this.computeResumeDate(
          lr.EndDate,
          lr.EndPeriod,
          lr.employee.OrganizationUnitId,
          lr.employee.EmployeeCategoryId,
        )
      : null;
    return {
      kind: 'leave',
      id: lr.Id,
      referenceCode: lr.ReferenceCode,
      beneficiaryId: lr.EmployeeId,
      creatorId: lr.CreatedBy,
      summary: lr.leaveType?.Name ?? 'congé',
      interimEmployeeId: lr.InterimEmployeeId ?? undefined,
      details: [
        { label: 'Type de congé', value: lr.leaveType?.Name ?? '-' },
        { label: 'Solde', value: soldeValue },
        { label: 'Du', value: `${formatDateFr(lr.StartDate)}${periodSuffix(lr.StartPeriod)}` },
        { label: 'Au', value: `${formatDateFr(lr.EndDate)}${periodSuffix(lr.EndPeriod)}` },
        { label: 'Durée', value: `${Number(lr.DaysCount)} jour(s)` },
        ...(resume
          ? [{ label: 'Reprise prévue', value: `${formatDateFr(resume.date)}${periodSuffix(resume.period)}` }]
          : []),
        { label: 'Intérimaire', value: lr.interimEmployee?.FullName ?? 'Aucun' },
        ...(lr.Reason?.trim() ? [{ label: 'Motif', value: lr.Reason.trim() }] : []),
      ],
    };
  }

  // Le ciblage d'un type de conge (genre, expatrie, entite) doit etre garanti
  // par le serveur, pas seulement par l'ecran qui ne propose que les types
  // eligibles : sans cela, un appel direct a l'API (ou un formulaire reste
  // ouvert avec d'anciennes donnees) pouvait creer une demande de conge
  // maternite pour un homme. Appele a la creation et quand on CHANGE le type
  // d'un brouillon ; une demande deja existante sur un type devenu non
  // eligible n'est pas remise en cause (voir update).
  private assertLeaveTypeEligible(
    leaveType: Parameters<typeof isEligible>[0] & { Name: string },
    employee: Parameters<typeof isEligible>[1],
  ) {
    if (!isEligible(leaveType, employee)) {
      throw new BadRequestException(
        `Le type de congé « ${leaveType.Name} » ne s'applique pas à cet employé`,
      );
    }
  }

  private async generateReferenceCode(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `DMD-${year}-`;
    const last = await this.prisma.leaveRequest.findFirst({
      where: { ReferenceCode: { startsWith: prefix } },
      orderBy: { ReferenceCode: 'desc' },
      select: { ReferenceCode: true },
    });
    return nextReferenceCode(prefix, last?.ReferenceCode);
  }

  // Solde insuffisant : bloquant a la soumission depuis le 08/10 (voir
  // assertBalanceSufficient). Cet indicateur reste utile aux ecrans de validation
  // (demandes deja soumises, solde ayant pu evoluer depuis) ; calcule au moment de l'affichage (pas figé a la
  // soumission) puisque le solde peut evoluer entre-temps.
  private async attachBalanceFlag<
    T extends {
      EmployeeId: string;
      LeaveTypeId: string;
      DaysCount: unknown;
      leaveType?: { DaysPerYear: unknown } | null;
    },
  >(item: T): Promise<T & { InsufficientBalance: boolean }> {
    const daysPerYear = Number(item.leaveType?.DaysPerYear ?? 0);
    if (daysPerYear <= 0) {
      return { ...item, InsufficientBalance: false };
    }
    const balance = await this.leaveTransactionService.getBalance(
      item.EmployeeId,
      item.LeaveTypeId,
    );
    return { ...item, InsufficientBalance: balance < Number(item.DaysCount) };
  }

  private async attachBalanceFlags<
    T extends {
      EmployeeId: string;
      LeaveTypeId: string;
      DaysCount: unknown;
      leaveType?: { DaysPerYear: unknown } | null;
    },
  >(items: T[]): Promise<(T & { InsufficientBalance: boolean })[]> {
    // Une seule lecture des soldes pour toute la liste (avant : une requete
    // par demande, soit des milliers sur la liste complete des RH).
    const tracked = items.filter((i) => Number(i.leaveType?.DaysPerYear ?? 0) > 0);
    const balances = tracked.length
      ? await this.prisma.employeeLeaveBalance.findMany({
          where: {
            EmployeeId: { in: [...new Set(tracked.map((i) => i.EmployeeId))] },
            LeaveTypeId: { in: [...new Set(tracked.map((i) => i.LeaveTypeId))] },
          },
          select: { EmployeeId: true, LeaveTypeId: true, Balance: true },
        })
      : [];
    const balanceOf = new Map(
      balances.map((b) => [`${b.EmployeeId}|${b.LeaveTypeId}`, Number(b.Balance)]),
    );
    return items.map((item) => {
      if (Number(item.leaveType?.DaysPerYear ?? 0) <= 0) {
        return { ...item, InsufficientBalance: false };
      }
      const balance = balanceOf.get(`${item.EmployeeId}|${item.LeaveTypeId}`) ?? 0;
      return { ...item, InsufficientBalance: balance < Number(item.DaysCount) };
    });
  }

  // Remonte OrganizationUnit.ParentId jusqu'a la racine — reutilise pour
  // savoir si un jour ferie "Local" s'applique a l'employe.
  private async collectAncestorUnitIds(unitId: string): Promise<string[]> {
    const ids: string[] = [unitId];
    let currentId: string | null = unitId;
    while (currentId) {
      const unit = await this.prisma.organizationUnit.findUnique({
        where: { Id: currentId },
        select: { ParentId: true },
      });
      currentId = unit?.ParentId ?? null;
      if (currentId) ids.push(currentId);
    }
    return ids;
  }

  // Calendrier de la categorie du beneficiaire s'il en a un de dedie, sinon
  // le calendrier global par defaut (voir CalendarService.resolveForEmployee
  // — meme logique, dupliquee ici faute d'injection cross-module existante
  // pour ce service).
  private async resolveApplicableCalendar(employeeCategoryId: string | null) {
    if (employeeCategoryId) {
      const byCategory = await this.prisma.calendar.findFirst({
        where: { EmployeeCategoryId: employeeCategoryId },
        include: { workDays: true },
      });
      if (byCategory) return byCategory;
    }
    return this.prisma.calendar.findFirst({
      where: { IsDefault: true },
      include: { workDays: true },
    });
  }

  private async computeWorkingDays(
    startDate: Date,
    endDate: Date,
    organizationUnitId: string,
    employeeCategoryId: string | null,
    isExpatriate = false,
    startPeriod = 'full',
    endPeriod = 'full',
    countCalendarDays = false,
  ): Promise<number> {
    if (endDate < startDate) {
      throw new BadRequestException(
        'La date de fin doit être postérieure ou égale à la date de début',
      );
    }

    const sameDay = (a: Date, b: Date) =>
      a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();

    // Vrai si `date` est une absence complete au sens de la demande — seuls
    // StartDate/EndDate peuvent porter une demi-journee, tout jour
    // strictement entre les deux est forcement une absence complete. Retour
    // client du 23/09 : au debut, "Matin" (StartPeriod='am') compte
    // desormais la journee entiere (comme l'ancien "Journee entiere",
    // retire des choix cote frontend), seul "Apres-midi" ampute cette
    // premiere journee, d'ou l'asymetrie avec la fin, ou tout ce qui n'est
    // pas 'full' reste une demi-journee. Miroir exact du frontend
    // (utils/calendar.ts::isFullyAbsentDay).
    const isFullyAbsent = (date: Date): boolean => {
      if (sameDay(date, startDate) && startPeriod === 'pm') return false;
      if (sameDay(date, endDate) && endPeriod !== 'full') return false;
      return true;
    };

    // Decompte calendaire (LeaveType.CountCalendarDays, retour client du
    // 08/09) : tous les jours comptent, weekends et feries inclus — pas de
    // notion de jour ouvre ici, donc ni le calendrier hebdomadaire ni les
    // feries ne sont consultes, et la regle du week-end avale (voir plus bas)
    // ne s'applique pas non plus (un weekend est deja compte normalement).
    if (countCalendarDays) {
      let count = 0;
      const cur = new Date(startDate);
      while (cur <= endDate) {
        count += isFullyAbsent(cur) ? 1 : 0.5;
        cur.setDate(cur.getDate() + 1);
      }
      return count;
    }

    const calendar = await this.resolveApplicableCalendar(employeeCategoryId);
    if (!calendar) {
      throw new BadRequestException(
        "Aucun calendrier par défaut n'est configuré : contactez le RH",
      );
    }

    const holidays = await this.prisma.holiday.findMany();
    const applicableUnitIds = new Set(
      await this.collectAncestorUnitIds(organizationUnitId),
    );

    // Jour travaille selon la semaine, feries non pris en compte.
    const isWeeklyWorkDay = (date: Date): boolean =>
      !!calendar.workDays.find((d) => d.DayOfWeek === DAY_KEYS[date.getDay()])
        ?.IsEnabled;

    const isWorkingDay = (date: Date): boolean =>
      isWeeklyWorkDay(date) && !isHoliday(date);

    const isHoliday = (date: Date): boolean => {
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      return holidays.some((h) => {
        if (
          h.HolidayType === 'Local' &&
          !(h.OrganizationUnitId && applicableUnitIds.has(h.OrganizationUnitId))
        ) {
          return false;
        }
        const hd = h.Date;
        if (h.IsRecurring) {
          return (
            hd.getUTCMonth() + 1 === Number(mm) &&
            hd.getUTCDate() === Number(dd)
          );
        }
        return (
          hd.getUTCFullYear() === date.getFullYear() &&
          hd.getUTCMonth() === date.getMonth() &&
          hd.getUTCDate() === date.getDate()
        );
      });
    };

    // Jours non travailles (hors feries) qui suivent `friday`, et jour de la
    // reprise.
    const weekendAfter = (friday: Date): { days: number; resume: Date } => {
      let days = 0;
      const cursor = new Date(friday);
      cursor.setDate(cursor.getDate() + 1);
      while (!isWorkingDay(cursor)) {
        if (!isHoliday(cursor)) days++;
        cursor.setDate(cursor.getDate() + 1);
      }
      return { days, resume: cursor };
    };

    let count = 0;
    // Vrai quand le dernier jour travaille rencontre est pleinement absent et
    // que le week-end qui le suit n'a pas encore ete compte.
    let absenceRunning = false;
    const cur = new Date(startDate);
    while (cur <= endDate) {
      if (isWorkingDay(cur)) {
        const fullyAbsent = isFullyAbsent(cur);
        count += fullyAbsent ? 1 : 0.5;
        absenceRunning = fullyAbsent;

        // Regime "local" (voir Employee.IsExpatriate) : un vendredi
        // PLEINEMENT absent avale le week-end qui suit dans le decompte,
        // meme si la demande continue au-dela (reunion Dominique du 12/06 —
        // ex: conge vendredi->lundi = 3 jours pour un local, 1 seul pour un
        // expatrie). Une simple demi-journee de presence le vendredi
        // protege le week-end (voir isFullyAbsent). Verifie pour CHAQUE
        // vendredi de la periode, pas seulement le dernier jour — une
        // demande vendredi->mardi doit aussi avaler le week-end du milieu.
        // Un jour ferie a l'interieur de ce week-end avale n'est en revanche
        // jamais compte (retour client du 08/09) — seuls les jours
        // non-travailles par le calendrier hebdomadaire le sont, meme si le
        // curseur doit quand meme le traverser pour atteindre la reprise.
        if (!isExpatriate && cur.getDay() === 5 && fullyAbsent) {
          count += weekendAfter(cur).days;
          absenceRunning = false;
        }
      } else if (
        !isExpatriate &&
        absenceRunning &&
        cur.getDay() === 5 &&
        isWeeklyWorkDay(cur)
      ) {
        // Vendredi ferie qui coupe un conge (retour client du 30/11) : le
        // week-end est compte comme apres un vendredi pris, si le conge se
        // poursuit apres lui. Un conge qui s'arrete avant ne le compte pas.
        const { days, resume } = weekendAfter(cur);
        if (resume <= endDate) {
          count += days;
          absenceRunning = false;
        }
      }
      cur.setDate(cur.getDate() + 1);
    }

    return count;
  }

  // Date/periode de reprise prevue (miroir de utils/calendar.ts::getResumeDate
  // cote frontend, meme calcul que l'apercu affiche dans le formulaire de
  // creation) : un dernier jour "am" (matinee seule consommee) rend
  // l'apres-midi du meme jour si c'est un jour ouvre, tout le reste rend le
  // prochain jour ouvre au complet. Calculee a la volee plutot que stockee,
  // a partir d'EndDate/EndPeriod (retour client du 24/09) : absente de
  // l'email envoye au manager/employe (seule la date de fin y figurait,
  // sans indiquer si la reprise est le matin ou l'apres-midi).
  private async computeResumeDate(
    endDate: Date,
    endPeriod: string,
    organizationUnitId: string,
    employeeCategoryId: string | null,
  ): Promise<{ date: Date; period: 'am' | 'pm' }> {
    const calendar = await this.resolveApplicableCalendar(employeeCategoryId);
    if (!calendar) return { date: endDate, period: 'am' };

    const holidays = await this.prisma.holiday.findMany();
    const applicableUnitIds = new Set(
      await this.collectAncestorUnitIds(organizationUnitId),
    );

    const isHoliday = (date: Date): boolean => {
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      return holidays.some((h) => {
        if (
          h.HolidayType === 'Local' &&
          !(h.OrganizationUnitId && applicableUnitIds.has(h.OrganizationUnitId))
        ) {
          return false;
        }
        const hd = h.Date;
        if (h.IsRecurring) {
          return (
            hd.getUTCMonth() + 1 === Number(mm) && hd.getUTCDate() === Number(dd)
          );
        }
        return (
          hd.getUTCFullYear() === date.getFullYear() &&
          hd.getUTCMonth() === date.getMonth() &&
          hd.getUTCDate() === date.getDate()
        );
      });
    };

    const isWorkingDay = (date: Date): boolean => {
      const dayConfig = calendar.workDays.find(
        (d) => d.DayOfWeek === DAY_KEYS[date.getDay()],
      );
      return !!dayConfig?.IsEnabled && !isHoliday(date);
    };

    if (endPeriod === 'am' && isWorkingDay(endDate)) {
      return { date: endDate, period: 'pm' };
    }
    const resumeDay = new Date(endDate);
    resumeDay.setDate(resumeDay.getDate() + 1);
    while (!isWorkingDay(resumeDay)) {
      resumeDay.setDate(resumeDay.getDate() + 1);
    }
    return { date: resumeDay, period: 'am' };
  }

  // Premier niveau dont le validateur principal n'est pas le demandeur — un
  // validateur ne doit jamais rester bloque en attente de sa propre validation.
  // undefined si tous les niveaux restants resolvent au demandeur
  // (approbation automatique complete). coApproverIds : interimaires recevant
  // la demande en meme temps que le titulaire.
  private async findApplicableStep<
    T extends ApproverSpec & { StepOrder: number },
  >(
    sortedMembers: T[],
    requesterEmployeeId: string,
  ): Promise<{ member: T; approverId: string; coApproverIds: string[] } | undefined> {
    return findApplicableApproverStep(sortedMembers, requesterEmployeeId);
  }

  // errorMessage personnalise le message selon le sujet controle (beneficiaire
  // vs interimaire, voir appels dans submit()) — la requete/logique reste
  // identique dans les deux cas, seul le libelle change.
  //
  // Le controle se fait a la demi-journee (retour client : un conge qui finit
  // vendredi matin et une recuperation vendredi apres-midi ne se chevauchent
  // pas) : les dates ne servent qu'a pre-filtrer, la decision se prend sur les
  // creneaux matin / apres-midi, voir leave-slots.ts.
  private async assertNoOverlap(
    employeeId: string,
    startDate: Date,
    endDate: Date,
    excludeId?: string,
    errorMessage?: (referenceCode: string) => string,
    periods?: { startPeriod?: string | null; endPeriod?: string | null },
  ) {
    const candidates = await this.prisma.leaveRequest.findMany({
      where: {
        EmployeeId: employeeId,
        Status: { in: OVERLAPPING_STATUSES },
        Id: excludeId ? { not: excludeId } : undefined,
        StartDate: { lte: endDate },
        EndDate: { gte: startDate },
        IsDeleted: false,
      },
      select: {
        ReferenceCode: true,
        StartDate: true,
        StartPeriod: true,
        EndDate: true,
        EndPeriod: true,
      },
    });
    const mine = leaveSlotRange(startDate, periods?.startPeriod, endDate, periods?.endPeriod);
    const overlapping = candidates.find((c) =>
      leaveSlotsOverlap(mine, leaveSlotRange(c.StartDate, c.StartPeriod, c.EndDate, c.EndPeriod)),
    );
    if (overlapping) {
      throw new BadRequestException(
        errorMessage
          ? errorMessage(overlapping.ReferenceCode)
          : `Cette période chevauche une demande existante (${overlapping.ReferenceCode})`,
      );
    }
  }

  // ── CRUD ─────────────────────────────────────────────────────────────

  // Pour soi, pour un employe de sa propre entite, ou pour n'importe qui avec la
  // permission CONGE_CREER_POUR_AUTRE (voir assertMayCreateFor) — le
  // createur (CreatedBy) reste trace pour que lui et le beneficiaire (voir
  // findMine) gardent tous les deux la visibilite et la main sur la
  // demande (voir update/remove/submit/cancel ci-dessous).
  async create(
    dto: CreateLeaveRequestDto,
    requesterEmployeeId: string,
    canCreateForOthers = false,
  ) {
    const employeeId = dto.EmployeeId ?? requesterEmployeeId;

    const employee = await this.prisma.employee.findUnique({
      where: { Id: employeeId },
    });
    if (!employee) {
      throw new NotFoundException(`Employé ${employeeId} introuvable`);
    }
    await assertMayCreateFor(this.prisma, employee, requesterEmployeeId, canCreateForOthers);
    // Retour client du 09/09 : un employe sans entite rattachee ne peut pas
    // creer de demande de conge du tout (ni pool ni validateur direct ne
    // peuvent alors etre resolus, voir routeToApproval). OrganizationUnitId
    // est requis en base et a la creation/edition de la fiche employe — ce
    // cas ne devrait jamais survenir via l'app, ce garde-fou couvre les
    // donnees historiques ou une entite retiree hors de l'app.
    if (!employee.OrganizationUnitId) {
      throw new BadRequestException(
        "Cet employé n'appartient à aucune entité : contactez le RH pour le rattacher à une entité avant de créer une demande de congé",
      );
    }

    const leaveType = await this.prisma.leaveType.findUnique({
      where: { Id: dto.LeaveTypeId },
    });
    if (!leaveType) {
      throw new NotFoundException(
        `Type de congé ${dto.LeaveTypeId} introuvable`,
      );
    }
    this.assertLeaveTypeEligible(leaveType, employee);

    const startDate = new Date(dto.StartDate);
    const endDate = new Date(dto.EndDate);
    const startPeriod = dto.StartPeriod ?? 'full';
    const endPeriod = dto.EndPeriod ?? 'full';
    const daysCount = await this.computeWorkingDays(
      startDate,
      endDate,
      employee.OrganizationUnitId,
      employee.EmployeeCategoryId,
      // Type sans regle du week-end avale : meme calcul que pour un expatrie.
      employee.IsExpatriate || leaveType.CountWeekendAfterFriday === false,
      startPeriod,
      endPeriod,
      leaveType.CountCalendarDays,
    );
    if (daysCount <= 0) {
      throw new BadRequestException(
        'La période sélectionnée ne contient aucun jour ouvré',
      );
    }

    return retryOnReferenceCodeConflict(async () =>
      this.prisma.leaveRequest.create({
        data: {
          ReferenceCode: await this.generateReferenceCode(),
          EmployeeId: employeeId,
          LeaveTypeId: dto.LeaveTypeId,
          StartDate: startDate,
          StartPeriod: startPeriod,
          EndDate: endDate,
          EndPeriod: endPeriod,
          DaysCount: daysCount,
          Reason: dto.Reason,
          InterimEmployeeId: dto.InterimEmployeeId,
          Status: 'Draft',
          CreatedBy: requesterEmployeeId,
        },
        include: LEAVE_REQUEST_INCLUDE,
      }),
    );
  }

  async update(
    id: string,
    dto: UpdateLeaveRequestDto,
    requesterEmployeeId: string,
    canActForOthers: boolean,
  ) {
    const existing = await this.findOneRaw(id);
    if (
      existing.EmployeeId !== requesterEmployeeId &&
      existing.CreatedBy !== requesterEmployeeId &&
      !canActForOthers
    ) {
      throw new ForbiddenException(
        'Vous ne pouvez modifier que vos propres demandes',
      );
    }
    if (!EDITABLE_STATUSES.includes(existing.Status)) {
      throw new BadRequestException(
        'Seule une demande en brouillon ou retournée peut être modifiée',
      );
    }

    const leaveTypeId = dto.LeaveTypeId ?? existing.LeaveTypeId;
    const startDate = dto.StartDate
      ? new Date(dto.StartDate)
      : existing.StartDate;
    const endDate = dto.EndDate ? new Date(dto.EndDate) : existing.EndDate;
    const startPeriod = dto.StartPeriod ?? existing.StartPeriod;
    const endPeriod = dto.EndPeriod ?? existing.EndPeriod;

    let daysCount = existing.DaysCount;
    // Recalcule aussi si seul le type change (pas seulement les dates/
    // periodes) — necessaire depuis l'ajout du decompte calendaire
    // (LeaveType.CountCalendarDays) : deux types peuvent avoir un mode de
    // decompte different, changer de type doit donc redeclencher le calcul
    // meme si les dates restent identiques.
    if (
      dto.StartDate ||
      dto.EndDate ||
      dto.StartPeriod ||
      dto.EndPeriod ||
      dto.LeaveTypeId
    ) {
      const [employee, leaveType] = await Promise.all([
        this.prisma.employee.findUniqueOrThrow({
          where: { Id: existing.EmployeeId },
        }),
        this.prisma.leaveType.findUniqueOrThrow({
          where: { Id: leaveTypeId },
        }),
      ]);
      // Seulement si le type change : modifier les dates d'une demande deja
      // creee sur un type devenu non eligible reste possible.
      if (dto.LeaveTypeId && dto.LeaveTypeId !== existing.LeaveTypeId) {
        this.assertLeaveTypeEligible(leaveType, employee);
      }
      daysCount = (await this.computeWorkingDays(
        startDate,
        endDate,
        employee.OrganizationUnitId,
        employee.EmployeeCategoryId,
        employee.IsExpatriate || leaveType.CountWeekendAfterFriday === false,
        startPeriod,
        endPeriod,
        leaveType.CountCalendarDays,
      )) as unknown as typeof existing.DaysCount;
    }

    return this.prisma.leaveRequest.update({
      where: { Id: id },
      data: {
        LeaveTypeId: leaveTypeId,
        StartDate: startDate,
        StartPeriod: startPeriod,
        EndDate: endDate,
        EndPeriod: endPeriod,
        DaysCount: daysCount,
        Reason: dto.Reason,
        InterimEmployeeId: dto.InterimEmployeeId,
        ModifiedBy: requesterEmployeeId,
        ModifiedAt: new Date(),
      },
      include: LEAVE_REQUEST_INCLUDE,
    });
  }

  async remove(
    id: string,
    requesterEmployeeId: string,
    canActForOthers: boolean,
  ) {
    const existing = await this.findOneRaw(id);
    if (
      existing.EmployeeId !== requesterEmployeeId &&
      existing.CreatedBy !== requesterEmployeeId &&
      !canActForOthers
    ) {
      throw new ForbiddenException(
        'Vous ne pouvez supprimer que vos propres demandes',
      );
    }
    if (existing.Status !== 'Draft') {
      throw new BadRequestException(
        'Seule une demande en brouillon peut être supprimée',
      );
    }
    // Attachment n'a pas de cle etrangere vers la demande (reference
    // polymorphe, voir le modele) : sans ce nettoyage, les justificatifs d'un
    // brouillon supprime resteraient en base, rattaches a un Id disparu.
    return this.prisma.$transaction(async (tx) => {
      await tx.attachment.deleteMany({
        where: { EntityType: 'LeaveRequest', EntityId: id },
      });
      return tx.leaveRequest.delete({ where: { Id: id } });
    });
  }

  private async assertJustificatifProvided(
    leaveRequestId: string,
    message: string,
  ) {
    const count = await this.prisma.attachment.count({
      where: { EntityType: 'LeaveRequest', EntityId: leaveRequestId },
    });
    if (count === 0) {
      throw new BadRequestException(message);
    }
  }

  // Suppression definitive (Lot I) — distincte de remove() ci-dessus (hard
  // delete, reserve aux brouillons). Ici, n'importe quelle demande (quel que
  // soit son statut) peut etre cachee de tout l'app (IsDeleted=true) sans
  // toucher a l'historique des soldes/notifications qui pointent vers son
  // Id — reversible uniquement en base par un dev.
  // Une demande approuvee (ou tout statut derive : Registered/Done/
  // Regularized) ne doit plus jamais pouvoir disparaitre — c'est la trace
  // qui justifie le solde de conges consomme et l'historique RH. InApprovalN2+
  // est inclus aussi : y arriver implique qu'un validateur (N1 au minimum) a
  // deja approuve une etape, sa decision ne doit pas pouvoir etre effacee
  // sous lui (decision du 12/08). Seules les demandes jamais approuvees par
  // personne (brouillon, en attente du tout premier validateur, refusee,
  // retournee, annulee) restent supprimables definitivement.
  private static readonly APPROVED_LINEAGE = [
    'Approved',
    'Consumed',
    'Registered',
    'Done',
    'Regularized',
    'InApprovalN2',
    'InApprovalN3',
    'InApprovalN4',
  ];

  async softDelete(id: string, deletedBy: string) {
    const existing = await this.findOneRaw(id);
    if (LeaveRequestService.APPROVED_LINEAGE.includes(existing.Status)) {
      throw new BadRequestException(
        'Une demande approuvée ne peut plus être supprimée.',
      );
    }
    const leaveRequest = await this.prisma.leaveRequest.update({
      where: { Id: id },
      data: { IsDeleted: true, DeletedBy: deletedBy, DeletedAt: new Date() },
    });
    this.realtime.broadcastCompany('data:changed', { domain: 'leave' });
    return leaveRequest;
  }

  private async findOneRaw(id: string) {
    // include leaveType : sans ça toContext() (emails/notifications) ne
    // peut jamais afficher le type de congé, il retombe systematiquement
    // sur le fallback '-'. interimEmployee : idem pour son nom, retour
    // client du 23/09 (toContext() l'affiche desormais aussi).
    const leaveRequest = await this.prisma.leaveRequest.findUnique({
      where: { Id: id },
      include: {
        leaveType: true,
        interimEmployee: { select: { FullName: true } },
        employee: { select: { OrganizationUnitId: true, EmployeeCategoryId: true } },
      },
    });
    if (!leaveRequest || leaveRequest.IsDeleted) {
      throw new NotFoundException(`Demande de congé ${id} introuvable`);
    }
    return leaveRequest;
  }

  async findOne(id: string) {
    const leaveRequest = await this.prisma.leaveRequest.findUnique({
      where: { Id: id },
      include: {
        employee: {
          select: {
            Id: true,
            FullName: true,
            EmployeeNumber: true,
            OrganizationUnitId: true,
          },
        },
        leaveType: true,
        interimEmployee: { select: { Id: true, FullName: true } },
        createdByEmployee: { select: { Id: true, FullName: true } },
      },
    });
    if (!leaveRequest || leaveRequest.IsDeleted) {
      throw new NotFoundException(`Demande de congé ${id} introuvable`);
    }
    const decisions = await this.prisma.approvalDecision.findMany({
      where: { EntityType: 'LeaveRequest', EntityId: id },
      orderBy: { StepOrder: 'asc' },
      include: DECISION_PRIMARY_INCLUDE,
    });
    const history = await this.prisma.leaveRequestHistory.findMany({
      where: { LeaveRequestId: id },
      orderBy: { CreatedAt: 'asc' },
      include: { actor: { select: { Id: true, FullName: true } } },
    });
    // Apres une modification des RH, la chaine de validation repart de zero : on
    // n'affiche que les decisions de la validation en cours, les anciennes
    // restent consultables via l'historique (avant / apres).
    const lastRevalidation = [...history].reverse().find((h) => h.Action === 'Revalidation')?.CreatedAt;
    const current = lastRevalidation ? decisions.filter((d) => d.CreatedAt >= lastRevalidation) : decisions;
    const withBalance = await this.attachBalanceFlag(leaveRequest);
    const changeRequests = await this.prisma.leaveChangeRequest.findMany({
      where: { LeaveRequestId: id },
      orderBy: { CreatedAt: 'asc' },
      include: { requester: { select: { Id: true, FullName: true } } },
    });
    return { ...withBalance, decisions: withOnBehalfOf(current), history, changeRequests };
  }

  // "Mes demandes" inclut aussi les demandes que j'ai creees pour un autre
  // employe (decision du 01/08, n'importe qui peut soumettre pour n'importe
  // qui) — le createur doit pouvoir suivre ce qu'il a soumis, pas seulement
  // le beneficiaire.
  async findMine(employeeId: string, window?: { from: string; to: string }) {
    const mineInclude = {
      leaveType: true,
      employee: {
        select: { Id: true, FullName: true, EmployeeNumber: true },
      },
      createdByEmployee: { select: { Id: true, FullName: true } },
    } as const;
    const mineWhere = { OR: [{ EmployeeId: employeeId }, { CreatedBy: employeeId }] };
    // Sans fenetre : toute la liste (ecrans de liste). Avec fenetre : les
    // demandes en cours + celles de la periode, et toujours les 5 plus
    // recentes (liste "mes demandes recentes" du tableau de bord).
    const [requests, latest] = await Promise.all([
      window
        ? this.findOrdered(
            { AND: [mineWhere, { OR: this.windowWhere(window.from, window.to, false) }], IsDeleted: false },
            [{ CreatedAt: 'desc' }, { Id: 'asc' }],
            undefined,
            mineInclude,
          )
        : this.findOrdered({ ...mineWhere, IsDeleted: false }, [{ CreatedAt: 'desc' }, { Id: 'asc' }], undefined, mineInclude),
      window
        ? this.findOrdered({ ...mineWhere, IsDeleted: false }, [{ CreatedAt: 'desc' }, { Id: 'asc' }], 5, mineInclude)
        : Promise.resolve([]),
    ]);
    const byId = new Map(requests.map((r) => [r.Id, r]));
    for (const r of latest) byId.set(r.Id, r);
    const merged = [...byId.values()].sort(
      (a, b) => b.CreatedAt.getTime() - a.CreatedAt.getTime(),
    );
    return this.attachBalanceFlags(merged);
  }

  async findTeam(managerEmployeeId: string) {
    const unitIds = await this.collectManagedUnitIds(managerEmployeeId);
    if (unitIds.length === 0) return [];
    const requests = await this.prisma.leaveRequest.findMany({
      where: {
        employee: { OrganizationUnitId: { in: unitIds } },
        IsDeleted: false,
      },
      include: LEAVE_REQUEST_INCLUDE,
      orderBy: { CreatedAt: 'desc' },
    });
    return this.attachBalanceFlags(requests);
  }

  // Unites "geree" par un employe : celles dont il est le Responsable
  // designe, mais aussi celles ou il siege comme validateur d'un pool de
  // conges — un validateur doit garder une visibilite sur les demandes de
  // cette equipe meme une fois qu'elles remontent au-dela de son niveau.
  private async collectManagedUnitIds(
    managerEmployeeId: string,
  ): Promise<string[]> {
    const [managedRoots, validatorPools] = await Promise.all([
      this.prisma.organizationUnit.findMany({
        where: { ManagerId: managerEmployeeId },
        select: { Id: true },
      }),
      this.prisma.approvalPool.findMany({
        where: {
          ObjectType: 'Leave',
          members: { some: { EmployeeId: managerEmployeeId } },
        },
        select: { OrganizationUnitId: true },
      }),
    ]);
    const roots = new Set<string>([
      ...managedRoots.map((unit) => unit.Id),
      ...validatorPools.map((pool) => pool.OrganizationUnitId),
    ]);
    const collected: string[] = [];
    const queue = [...roots];
    while (queue.length > 0) {
      const currentId = queue.shift() as string;
      collected.push(currentId);
      const children = await this.prisma.organizationUnit.findMany({
        where: { ParentId: currentId },
        select: { Id: true },
      });
      queue.push(...children.map((child) => child.Id));
    }
    return collected;
  }

  // Fenetre bornee, pour tout ce qui se charge a la connexion (tableau de bord,
  // barre laterale, rafraichissement temps reel) : le volume ne doit pas
  // grossir avec les annees de demandes. Contenu = les demandes encore en
  // cours de validation (file d'attente, bornee par le circuit) + celles dont
  // la periode chevauche [from, to] + (liste globale seulement) celles
  // approuvees depuis le debut du mois. Sans fenetre, la liste complete reste
  // disponible pour les ecrans de liste, charges a la demande.
  private windowWhere(from: string, to: string, withApprovedThisMonth: boolean) {
    const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
    if (!isDay(from) || !isDay(to) || from > to) {
      throw new BadRequestException('Fenetre de dates invalide (from/to au format AAAA-MM-JJ).');
    }
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const or: Array<Record<string, unknown>> = [
      { Status: { in: ['Pending', 'InApprovalN1', 'InApprovalN2', 'InApprovalN3', 'InApprovalN4'] } },
      { StartDate: { lte: new Date(to) }, EndDate: { gte: new Date(from) } },
    ];
    if (withApprovedThisMonth) {
      or.push({
        Status: { in: ['Approved', 'Consumed', 'Registered', 'Done', 'Regularized'] },
        OR: [{ ModifiedAt: { gte: monthStart } }, { ModifiedAt: null, CreatedAt: { gte: monthStart } }],
      });
    }
    return or;
  }

  async findAll(window?: { from: string; to: string }) {
    const requests = await this.findOrdered(
      {
        IsDeleted: false,
        ...(window ? { OR: this.windowWhere(window.from, window.to, true) } : {}),
      },
      [{ CreatedAt: 'desc' }, { Id: 'asc' }],
      undefined,
      LEAVE_REQUEST_INCLUDE,
    );
    return this.attachBalanceFlags(requests);
  }

  // Lit les demandes d'un `where` dans un ordre donne. Le tri porte d'abord sur
  // les seuls identifiants (lignes etroites : rapide meme sur des dizaines de
  // milliers de demandes sans index sur la date), puis on charge le detail des
  // lignes retenues. Un tri direct sur les lignes completes (avec relations)
  // depassait le delai de 15 s a 25 000 demandes.
  private async findOrdered<I extends Record<string, unknown>>(
    where: Record<string, unknown>,
    orderBy: Record<string, unknown>[],
    take: number | undefined,
    include: I,
  ) {
    const idRows = await this.prisma.leaveRequest.findMany({
      where,
      select: { Id: true },
      orderBy,
      take,
    });
    const ids = idRows.map((r) => r.Id);
    if (ids.length === 0) return [];
    const details = await this.prisma.leaveRequest.findMany({ where: { Id: { in: ids } }, include });
    const byId = new Map(details.map((r) => [r.Id, r]));
    return ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
  }

  // Liste paginee des demandes (ecran "Demandes d'absence"). `scope` : all
  // (CONGE_VOIR_TOUT), team (CONGE_VOIR_EQUIPE) ou mine. Memes regles de
  // filtre que l'ecran avant la pagination :
  //  - Pending = toutes les etapes en cours de validation
  //  - Consumed = conge pris (statut Consumed) ou approuvee dont la date de fin est passee
  //  - Approved = approuvee a venir ou en cours
  async findPage(
    scope: 'all' | 'team' | 'mine',
    employeeId: string,
    q: ListQuery,
    f: { status?: string; type?: string; from?: string; to?: string; employeeId?: string },
  ) {
    const and: Record<string, unknown>[] = [{ IsDeleted: false }];
    if (scope === 'mine') {
      and.push({ OR: [{ EmployeeId: employeeId }, { CreatedBy: employeeId }] });
    } else if (scope === 'team') {
      const unitIds = await this.collectManagedUnitIds(employeeId);
      if (unitIds.length === 0) return { items: [], total: 0, meta: { pending: 0 } };
      and.push({ employee: { OrganizationUnitId: { in: unitIds } } });
    }
    const now = new Date();
    const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    if (f.status === 'Pending') and.push({ Status: { in: PENDING_STATUSES } });
    else if (f.status === 'Consumed') {
      // Statut enregistre par le rattrapage quotidien, ou approuvee dont la fin est passee mais pas encore balayee.
      and.push({ OR: [{ Status: 'Consumed' }, { Status: 'Approved', EndDate: { lt: today } }] });
    }
    else if (f.status === 'Approved') and.push({ Status: 'Approved', EndDate: { gte: today } });
    else if (f.status) and.push({ Status: f.status });
    if (f.type) and.push({ LeaveTypeId: f.type });
    // Filtre par personne (retour GDP du 22/12) : les demandes dont l'employe est le beneficiaire.
    if (f.employeeId && /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/.test(f.employeeId)) and.push({ EmployeeId: f.employeeId });
    if (f.from) and.push({ StartDate: { gte: new Date(f.from) } });
    if (f.to) and.push({ EndDate: { lte: new Date(f.to) } });
    if (q.search) {
      and.push({
        OR: [
          { employee: { FullName: { contains: q.search } } },
          { leaveType: { Name: { contains: q.search } } },
        ],
      });
    }
    const where = { AND: and };

    const SORTS: Record<string, (d: 'asc' | 'desc') => Record<string, unknown>> = {
      employee: (d) => ({ employee: { FullName: d } }),
      type: (d) => ({ leaveType: { Name: d } }),
      days: (d) => ({ DaysCount: d }),
      submitted: (d) => ({ CreatedAt: d }),
      status: (d) => ({ Status: d }),
    };
    const primary = q.sort && SORTS[q.sort] ? SORTS[q.sort]!(q.dir) : { CreatedAt: 'desc' };

    // Tri et pagination sur les seuls identifiants (lignes etroites : tres
    // rapide meme sur des dizaines de milliers de demandes sans index sur la
    // date), puis chargement du detail des 10-50 lignes de la page.
    const [idRows, total, pending] = await Promise.all([
      this.prisma.leaveRequest.findMany({
        where,
        select: { Id: true },
        orderBy: [primary, { Id: 'asc' }],
        ...pageWindow(q),
      }),
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.count({ where: { AND: [...and, { Status: { in: PENDING_STATUSES } }] } }),
    ]);
    const ids = idRows.map((r) => r.Id);
    const details = ids.length
      ? await this.prisma.leaveRequest.findMany({ where: { Id: { in: ids } }, include: LEAVE_REQUEST_INCLUDE })
      : [];
    const byId = new Map(details.map((r) => [r.Id, r]));
    const rows = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    return { items: await this.attachBalanceFlags(rows), total, meta: { pending } };
  }

  // Les dernieres demandes approuvees (onglet "Recents approuves" du tableau de
  // bord RH), toutes periodes confondues, sans charger tout l'historique.
  async findRecentlyApproved(limit = 10) {
    const requests = await this.findOrdered(
      { IsDeleted: false, Status: 'Approved' },
      [{ CreatedAt: 'desc' }, { Id: 'asc' }],
      Math.min(Math.max(limit, 1), 50),
      LEAVE_REQUEST_INCLUDE,
    );
    return this.attachBalanceFlags(requests);
  }

  async findPendingForMe(employeeId: string) {
    const inApproval = await this.findOrdered(
      {
        Status: {
          in: ['InApprovalN1', 'InApprovalN2', 'InApprovalN3', 'InApprovalN4'],
        },
        IsDeleted: false,
      },
      [{ CreatedAt: 'asc' }, { Id: 'asc' }],
      undefined,
      {
        employee: {
          select: { Id: true, FullName: true, EmployeeNumber: true },
        },
        createdByEmployee: { select: { Id: true, FullName: true } },
        leaveType: true,
      },
    );
    const now = new Date();
    const result: typeof inApproval = [];
    for (const lr of inApproval) {
      if (!lr.ApprovalPoolId) {
        // Validateur direct (pas de pool) : le validateur courant est celui
        // de l'ApprovalDecision Pending de cette etape, ou son interimaire
        // (porte par sa fiche, voir directValidatorSpec).
        const decision = await this.prisma.approvalDecision.findFirst({
          where: {
            EntityType: 'LeaveRequest',
            EntityId: lr.Id,
            StepOrder: lr.CurrentApprovalStep as number,
            Decision: 'Pending',
          },
        });
        if (
          decision?.DirectValidatorEmployeeId &&
          canDecide(
            resolveApprovers(await directValidatorSpec(this.prisma, decision.DirectValidatorEmployeeId)),
            employeeId,
          )
        ) {
          result.push(lr);
        }
        continue;
      }
      const member = await this.prisma.approvalPoolMember.findFirst({
        where: {
          ApprovalPoolId: lr.ApprovalPoolId,
          StepOrder: lr.CurrentApprovalStep as number,
        },
      });
      if (member && canDecide(resolveApprovers(member), employeeId)) {
        result.push(lr);
      }
    }
    return markActingAsInterim(this.prisma, 'LeaveRequest', await this.attachBalanceFlags(result), employeeId);
  }

  // Demandes deja decidees par ce validateur (approuve/refuse/retourne), peu
  // importe leur statut actuel — un validateur doit garder une trace
  // permanente de ce qu'il a traite dans "à valider", pas seulement ce qui
  // attend encore une action de sa part (voir findPendingForMe, qui lui
  // reste volontairement limite aux etapes en cours pour que le badge de
  // notification reste exact).
  async findValidatedByMe(employeeId: string) {
    const decisions = await this.prisma.approvalDecision.findMany({
      where: {
        EntityType: 'LeaveRequest',
        ValidatedByEmployeeId: employeeId,
        // Une decision "Cancelled" (demande annulee avant que le validateur
        // ne tranche) n'est pas une decision de sa part : hors de sa trace.
        Decision: { notIn: ['Pending', 'Cancelled'] },
      },
      select: { EntityId: true },
    });
    const requestIds = [...new Set(decisions.map((d) => d.EntityId))];
    if (requestIds.length === 0) return [];
    const requests = await this.prisma.leaveRequest.findMany({
      where: { Id: { in: requestIds }, IsDeleted: false },
      include: LEAVE_REQUEST_INCLUDE,
      orderBy: { ModifiedAt: 'desc' },
    });
    return this.attachBalanceFlags(requests);
  }

  // ── Workflow ─────────────────────────────────────────────────────────

  async submit(
    id: string,
    requesterEmployeeId: string,
    canActForOthers: boolean,
  ) {
    const existing = await this.findOneRaw(id);
    if (
      existing.EmployeeId !== requesterEmployeeId &&
      existing.CreatedBy !== requesterEmployeeId &&
      !canActForOthers
    ) {
      throw new ForbiddenException(
        'Vous ne pouvez soumettre que vos propres demandes',
      );
    }
    if (!EDITABLE_STATUSES.includes(existing.Status)) {
      throw new BadRequestException(
        'Seule une demande en brouillon ou retournée peut être soumise',
      );
    }

    const employee = await this.prisma.employee.findUniqueOrThrow({
      where: { Id: existing.EmployeeId },
    });
    const leaveType = await this.prisma.leaveType.findUniqueOrThrow({
      where: { Id: existing.LeaveTypeId },
    });

    // Justificatif obligatoire (retour client du 28/09) : bloque la
    // soumission tant qu'aucune piece jointe n'est rattachee, y compris
    // pour l'envoi d'un brouillon ou le renvoi d'une demande retournee. Le
    // reglage est relu ici a chaque soumission : le modifier sur le type
    // s'applique donc aussi aux brouillons deja crees. Les types du workflow
    // medical sont exclus : la declaration y est faite a posteriori (l'employe
    // peut etre absent sans delai, le certificat arrive apres), leur
    // justificatif est exige a la regularisation, voir regularize().
    if (leaveType.DocumentRequired && leaveType.WorkflowType !== 'Medical') {
      await this.assertJustificatifProvided(
        existing.Id,
        'Un justificatif est obligatoire pour ce type de congé : joignez le document avant de soumettre la demande',
      );
    }

    // Solde insuffisant : BLOQUANT a la soumission (retour client du 08/10, qui
    // revient sur la decision du 04/08 ; le preavis, lui, reste non bloquant).
    // Le manque de solde empeche d'envoyer la demande : l'employe peut garder
    // un brouillon ou choisir un type sans solde (conge non paye). Ne s'applique
    // pas aux types sans quota (DaysPerYear <= 0) ; desactivable par type via
    // LeaveType.BlockIfInsufficientBalance (ex. un type medical).
    await this.assertBalanceSufficient(existing, leaveType);

    const periods = { startPeriod: existing.StartPeriod, endPeriod: existing.EndPeriod };
    await this.assertNoOverlap(
      existing.EmployeeId,
      existing.StartDate,
      existing.EndDate,
      existing.Id,
      undefined,
      periods,
    );

    // L'interimaire designe doit etre lui-meme disponible sur la periode —
    // sinon il ne peut pas reellement assurer le remplacement (Lot H #7).
    if (existing.InterimEmployeeId) {
      await this.assertNoOverlap(
        existing.InterimEmployeeId,
        existing.StartDate,
        existing.EndDate,
        undefined,
        (code) =>
          `L'intérimaire désigné est lui-même absent sur cette période (${code}) : choisissez quelqu'un d'autre ou ajustez les dates`,
        periods,
      );
    }

    if (leaveType.WorkflowType === 'Medical') {
      return this.registerMedicalLeave(
        existing,
        leaveType,
        requesterEmployeeId,
      );
    }
    return this.routeToApproval(
      existing,
      employee,
      leaveType,
      requesterEmployeeId,
    );
  }

  private async assertBalanceSufficient(
    request: { EmployeeId: string; LeaveTypeId: string; DaysCount: unknown },
    leaveType: { Name?: string; DaysPerYear: unknown; BlockIfInsufficientBalance?: boolean },
  ) {
    // Reglable par type (LeaveType.BlockIfInsufficientBalance, bloquant par
    // defaut, y compris pour le workflow medical) ; un type sans quota n'a
    // aucun solde a respecter.
    if (leaveType.BlockIfInsufficientBalance === false || Number(leaveType.DaysPerYear) <= 0) return;
    const balance = await this.leaveTransactionService.getBalance(
      request.EmployeeId,
      request.LeaveTypeId,
    );
    const requested = Number(request.DaysCount);
    if (balance < requested) {
      throw new BadRequestException(
        `Solde insuffisant : ${balance} jour(s) disponible(s) pour ${requested} jour(s) demandé(s). ` +
          'Enregistrez un brouillon, réduisez la durée ou choisissez un congé sans solde (congé non payé).',
      );
    }
  }

  // Solde insuffisant n'est pas bloquant ici non plus (decision du 12/08,
  // meme traitement que routeToApproval) — la declaration est quand meme
  // enregistree, le front affiche l'avertissement en rouge. La consommation
  // reste plafonnee a 0 par adjustBalance (jamais de solde negatif en base).
  private async registerMedicalLeave(
    leaveRequest: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    leaveType: { Id: string; DaysPerYear: unknown },
    requesterEmployeeId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.update({
        where: { Id: leaveRequest.Id },
        data: {
          Status: 'Registered',
          ModifiedBy: requesterEmployeeId,
          ModifiedAt: new Date(),
        },
        include: LEAVE_REQUEST_INCLUDE,
      });
      await this.leaveTransactionService.adjustBalance(
        leaveRequest.EmployeeId,
        leaveRequest.LeaveTypeId,
        Number(leaveRequest.DaysCount),
        'Consumption',
        requesterEmployeeId,
        leaveRequest.Id,
        tx,
      );
      return updated;
    });
  }

  // Validateur direct : chaine portee par la fiche de l'employe (N+1 =
  // Employee.DirectValidatorId, N+2 a N+4 = EmployeeValidatorLevel, reunion du
  // 01/12/2026). Pas de pool : ApprovalPoolId reste null (voir routeToApproval, qui
  // aiguille ici en amont) et chaque etape est une ApprovalDecision portant
  // DirectValidatorEmployeeId. Meme regle que pour un pool : si le beneficiaire
  // occupe un niveau de sa propre chaine, ce niveau et ceux en dessous sont acquis ;
  // s'il ne reste aucun niveau, auto-approbation immediate.
  private async routeToDirectValidator(
    leaveRequest: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    requesterEmployeeId: string,
  ) {
    const chain = await directValidatorChainSpecs(this.prisma, leaveRequest.EmployeeId);
    // Sans validateur utilisable (aucun, ou seulement le compte systeme, jamais valide) la demande
    // est bloquee, jamais approuvee automatiquement : l'auto-approbation ne vaut que quand le
    // beneficiaire est lui-meme au sommet de sa chaine.
    if (chain.length === 0) {
      throw new NotFoundException("Aucun validateur direct n'est configuré pour cet employé : contactez le RH");
    }
    const beneficiaryOwnLevel = Math.max(
      0,
      ...chain.filter((m) => m.EmployeeId === leaveRequest.EmployeeId).map((m) => m.StepOrder),
    );
    const applicable = await this.findApplicableStep(
      chain.filter((m) => m.StepOrder > beneficiaryOwnLevel),
      leaveRequest.EmployeeId,
    );
    if (!applicable) {
      const updated = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.leaveRequest.update({
          where: { Id: leaveRequest.Id },
          data: {
            Status: 'Approved',
            ApprovalPoolId: null,
            RejectionReason: null,
            ModifiedBy: requesterEmployeeId,
            ModifiedAt: new Date(),
          },
          include: LEAVE_REQUEST_INCLUDE,
        });
        await this.leaveTransactionService.adjustBalance(
          leaveRequest.EmployeeId,
          leaveRequest.LeaveTypeId,
          Number(leaveRequest.DaysCount),
          'Consumption',
          requesterEmployeeId,
          leaveRequest.Id,
          tx,
        );
        return updated;
      });
      await this.notifier.notifyApproved(await this.toContext(leaveRequest), {
        autoApproved: true,
      });
      return updated;
    }

    // Interimaire du validateur : il recoit la demande en meme temps que lui.
    const { member: firstStep, approverId, coApproverIds } = applicable;
    const token = generateApprovalToken();
    const updated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.update({
        where: { Id: leaveRequest.Id },
        data: {
          Status: `InApprovalN${firstStep.StepOrder}`,
          ApprovalPoolId: null,
          CurrentApprovalStep: firstStep.StepOrder,
          RejectionReason: null,
          ModifiedBy: requesterEmployeeId,
          ModifiedAt: new Date(),
        },
        include: LEAVE_REQUEST_INCLUDE,
      });
      await tx.approvalDecision.create({
        data: {
          EntityType: 'LeaveRequest',
          EntityId: leaveRequest.Id,
          DirectValidatorEmployeeId: firstStep.EmployeeId,
          ValidatedByEmployeeId: approverId,
          StepOrder: firstStep.StepOrder,
          Decision: 'Pending',
          CreatedBy: requesterEmployeeId,
          Token: token,
        },
      });
      return updated;
    });
    await this.notifier.notifySubmitted(
      await this.toContext(leaveRequest),
      approverId,
      token,
      coApproverIds,
    );
    return updated;
  }

  private async routeToApproval(
    leaveRequest: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    employee: { OrganizationUnitId: string; DirectValidatorId: string | null },
    leaveType: { Id: string; DaysPerYear: unknown; MinNoticeDays: number },
    requesterEmployeeId: string,
  ) {
    // Le préavis minimum n'est plus bloquant (decision du 01/08) — une
    // demande soumise trop tard reste soumise normalement, le validateur
    // voit l'avertissement (calculé côté front à partir de StartDate/
    // CreatedAt/MinNoticeDays) et décide en connaissance de cause.

    // Le solde insuffisant est verifie en amont, a la soumission (voir
    // submit() / assertBalanceSufficient). Le solde pouvant evoluer entre la
    // soumission et la decision, la consommation reste plafonnee a 0 par
    // adjustBalance (jamais de solde negatif en base), voir approve().

    // Validateur direct (Employee.DirectValidatorId) vs pool par entite : le
    // choix suit STRICTEMENT OrganizationUnit.LeaveApprovalMode de l'entite
    // de l'employe (retour client du 09/09), jamais la simple presence de
    // DirectValidatorId sur l'employe — sinon rebasculer une entite de
    // "Validateur direct" vers "Pool" ne suffirait pas a arreter le routage
    // par employe tant que le champ reste renseigne (bascule fantome). Les
    // deux mecanismes sont mutuellement exclusifs pour une entite donnee,
    // jamais actifs en meme temps (voir ApprovalPoolConfig.vue).
    const unit = await this.prisma.organizationUnit.findUnique({
      where: { Id: employee.OrganizationUnitId },
      select: { LeaveApprovalMode: true },
    });
    if (unit?.LeaveApprovalMode === 'DirectValidator') {
      if (!employee.DirectValidatorId) {
        throw new NotFoundException(
          "Aucun validateur direct n'est configuré pour cet employé : contactez le RH",
        );
      }
      return this.routeToDirectValidator(leaveRequest, requesterEmployeeId);
    }

    const pool = await this.approvalPoolService.findApplicablePool(
      employee.OrganizationUnitId,
      'Leave',
    );
    if (!pool) {
      throw new NotFoundException(
        "Aucun pool de validation de congé n'est configuré dans l'entité à laquelle appartient cet employé (ni dans une entité parente) : contactez le RH",
      );
    }
    const sortedMembers = pool.members
      .slice()
      .sort((a, b) => a.StepOrder - b.StepOrder);
    if (sortedMembers.length === 0) {
      throw new NotFoundException(
        'Le pool de validation applicable ne contient aucun validateur',
      );
    }

    // Si le beneficiaire (pas forcement celui qui soumet — voir decision du
    // 01/08, n'importe qui peut creer/soumettre pour n'importe qui) occupe
    // lui-meme un niveau de validateur dans ce pool, ce niveau ET tous les
    // niveaux en dessous sont consideres deja acquis — un validateur senior
    // n'a pas besoin qu'un validateur junior de la meme entite re-valide sa
    // demande, meme si c'est son assistant qui a rempli le formulaire pour
    // lui. Seuls les niveaux strictement au-dessus de sa propre position
    // restent a valider (findApplicableStep gere en plus le cas, rare, ou
    // le beneficiaire est aussi l'interimaire resolu d'un de ces niveaux
    // superieurs).
    const beneficiaryEmployeeId = leaveRequest.EmployeeId;
    const beneficiaryOwnLevel = Math.max(
      0,
      ...sortedMembers
        .filter((m) => m.EmployeeId === beneficiaryEmployeeId)
        .map((m) => m.StepOrder),
    );
    const candidateMembers = sortedMembers.filter(
      (m) => m.StepOrder > beneficiaryOwnLevel,
    );
    const applicable = await this.findApplicableStep(
      candidateMembers,
      beneficiaryEmployeeId,
    );
    if (!applicable) {
      const updated = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.leaveRequest.update({
          where: { Id: leaveRequest.Id },
          data: {
            Status: 'Approved',
            ApprovalPoolId: pool.Id,
            RejectionReason: null,
            ModifiedBy: requesterEmployeeId,
            ModifiedAt: new Date(),
          },
          include: LEAVE_REQUEST_INCLUDE,
        });
        await this.leaveTransactionService.adjustBalance(
          leaveRequest.EmployeeId,
          leaveType.Id,
          Number(leaveRequest.DaysCount),
          'Consumption',
          requesterEmployeeId,
          leaveRequest.Id,
          tx,
        );
        return updated;
      });
      await this.notifier.notifyApproved(await this.toContext(leaveRequest), {
        autoApproved: true,
      });
      return updated;
    }

    const { member: firstStep, approverId, coApproverIds } = applicable;
    const token = generateApprovalToken();
    const updated = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.leaveRequest.update({
        where: { Id: leaveRequest.Id },
        data: {
          Status: `InApprovalN${firstStep.StepOrder}`,
          ApprovalPoolId: pool.Id,
          CurrentApprovalStep: firstStep.StepOrder,
          RejectionReason: null,
          ModifiedBy: requesterEmployeeId,
          ModifiedAt: new Date(),
        },
        include: LEAVE_REQUEST_INCLUDE,
      });
      await tx.approvalDecision.create({
        data: {
          EntityType: 'LeaveRequest',
          EntityId: leaveRequest.Id,
          ApprovalPoolMemberId: firstStep.Id,
          ValidatedByEmployeeId: approverId,
          StepOrder: firstStep.StepOrder,
          Decision: 'Pending',
          CreatedBy: requesterEmployeeId,
          Token: token,
        },
      });
      return updated;
    });
    await this.notifier.notifySubmitted(
      await this.toContext(leaveRequest),
      approverId,
      token,
      coApproverIds,
    );
    return updated;
  }

  private async assertIsCurrentApprover(
    leaveRequest: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    approverEmployeeId: string,
    canOverride: boolean,
  ) {
    // Garde de statut: verifiee meme pour canOverride, sinon une demande
    // annulee/approuvee/refusee pourrait etre re-decidee (ex. ancien lien email).
    if (!IN_APPROVAL_STATUSES.includes(leaveRequest.Status)) {
      throw new BadRequestException(
        `Cette demande n'est plus en attente de validation (statut "${leaveRequest.Status}")`,
      );
    }
    if (canOverride) return;
    if (leaveRequest.CurrentApprovalStep == null) {
      throw new ForbiddenException(
        "Cette demande n'est pas en attente de validation",
      );
    }
    // Validateur direct (pas de pool, ApprovalPoolId null) : le validateur
    // courant est celui de l'ApprovalDecision Pending de cette etape, ou son
    // interimaire.
    if (!leaveRequest.ApprovalPoolId) {
      const decision = await this.prisma.approvalDecision.findFirst({
        where: {
          EntityType: 'LeaveRequest',
          EntityId: leaveRequest.Id,
          StepOrder: leaveRequest.CurrentApprovalStep,
          Decision: 'Pending',
        },
      });
      if (
        !decision?.DirectValidatorEmployeeId ||
        !canDecide(
          resolveApprovers(await directValidatorSpec(this.prisma, decision.DirectValidatorEmployeeId)),
          approverEmployeeId,
        )
      ) {
        throw new ForbiddenException(
          "Vous n'êtes pas le validateur actuel de cette demande",
        );
      }
      return;
    }
    const member = await this.prisma.approvalPoolMember.findFirst({
      where: {
        ApprovalPoolId: leaveRequest.ApprovalPoolId,
        StepOrder: leaveRequest.CurrentApprovalStep,
      },
    });
    if (!member || !canDecide(resolveApprovers(member), approverEmployeeId)) {
      throw new ForbiddenException(
        "Vous n'êtes pas le validateur actuel de cette demande",
      );
    }
  }

  async approve(
    id: string,
    dto: DecideLeaveRequestDto,
    approverEmployeeId: string,
    canOverride: boolean,
  ) {
    const existing = await this.findOneRaw(id);
    await this.assertIsCurrentApprover(
      existing,
      approverEmployeeId,
      canOverride,
    );

    const pendingDecision = await this.prisma.approvalDecision.findFirst({
      where: {
        EntityType: 'LeaveRequest',
        EntityId: id,
        StepOrder: existing.CurrentApprovalStep as number,
        Decision: 'Pending',
      },
    });
    if (!pendingDecision) {
      throw new BadRequestException(
        'Aucune décision en attente pour cette étape',
      );
    }

    // Validateur direct (ApprovalPoolId null) : niveaux suivants pris dans la
    // chaine de la fiche de l'employe (N+2 a N+4), a l'etat actuel de la fiche.
    // Quand il n'en reste aucun, applicable est undefined et on va direct au bloc
    // Approuve ci-dessous (meme chemin que "derniers niveaux d'un pool tous
    // resolus au demandeur").
    // Etape suivante : `PoolMemberId` n'existe que pour un pool, un niveau de
    // chaine directe est identifie par son validateur (DirectValidatorEmployeeId).
    type NextStep = {
      member: { StepOrder: number; EmployeeId: string; PoolMemberId?: string };
      approverId: string;
      coApproverIds: string[];
    };
    const applicable: NextStep | undefined = !existing.ApprovalPoolId
      ? await (async (): Promise<NextStep | undefined> => {
          const chain = await directValidatorChainSpecs(this.prisma, existing.EmployeeId);
          const remaining = chain.filter((m) => m.StepOrder > (existing.CurrentApprovalStep as number));
          const next = await this.findApplicableStep(remaining, existing.EmployeeId);
          return next && { ...next, member: { StepOrder: next.member.StepOrder, EmployeeId: next.member.EmployeeId } };
        })()
      : await (async (): Promise<NextStep | undefined> => {
          const pool = await this.prisma.approvalPool.findUniqueOrThrow({
            where: { Id: existing.ApprovalPoolId as string },
            include: { members: true },
          });
          // Le demandeur original (pas l'approbateur courant) est la
          // referance a eviter — si les niveaux restants resolvent tous a
          // lui, la demande passe directement en Approuve plutot que de
          // rester bloquee.
          const remainingMembers = pool.members
            .filter(
              (m) => m.StepOrder > (existing.CurrentApprovalStep as number),
            )
            .sort((a, b) => a.StepOrder - b.StepOrder);
          const next = await this.findApplicableStep(remainingMembers, existing.EmployeeId);
          return next && { ...next, member: { StepOrder: next.member.StepOrder, EmployeeId: next.member.EmployeeId, PoolMemberId: next.member.Id } };
        })();
    const nextToken = applicable ? generateApprovalToken() : null;

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.approvalDecision.update({
        where: { Id: pendingDecision.Id },
        data: {
          Decision: 'Approved',
          Comment: dto.Comment,
          DecidedAt: new Date(),
          ValidatedByEmployeeId: approverEmployeeId,
        },
      });

      if (applicable) {
        const { member: nextStep, approverId, coApproverIds } = applicable;
        const updated = await tx.leaveRequest.update({
          where: { Id: id },
          data: {
            Status: `InApprovalN${nextStep.StepOrder}`,
            CurrentApprovalStep: nextStep.StepOrder,
          },
          include: LEAVE_REQUEST_INCLUDE,
        });
        await tx.approvalDecision.create({
          data: {
            EntityType: 'LeaveRequest',
            EntityId: id,
            ...(nextStep.PoolMemberId
              ? { ApprovalPoolMemberId: nextStep.PoolMemberId }
              : { DirectValidatorEmployeeId: nextStep.EmployeeId }),
            ValidatedByEmployeeId: approverId,
            StepOrder: nextStep.StepOrder,
            Decision: 'Pending',
            CreatedBy: approverEmployeeId,
            Token: nextToken,
          },
        });
        return { updated, nextApproverId: approverId, coApproverIds };
      }

      const updated = await tx.leaveRequest.update({
        where: { Id: id },
        data: { Status: 'Approved' },
        include: LEAVE_REQUEST_INCLUDE,
      });
      await this.leaveTransactionService.adjustBalance(
        existing.EmployeeId,
        existing.LeaveTypeId,
        Number(existing.DaysCount),
        'Consumption',
        approverEmployeeId,
        existing.Id,
        tx,
      );
      return { updated, nextApproverId: null, coApproverIds: [] as string[] };
    });

    if (result.nextApproverId) {
      await this.notifier.notifyProgressed(
        await this.toContext(existing),
        result.nextApproverId,
        nextToken as string,
        result.coApproverIds,
      );
    } else {
      await this.notifier.notifyApproved(await this.toContext(existing), {
        autoApproved: false,
      });
    }
    return result.updated;
  }

  async reject(
    id: string,
    dto: DecideLeaveRequestDto,
    approverEmployeeId: string,
    canOverride: boolean,
  ) {
    if (!dto.Comment || dto.Comment.trim().length === 0) {
      throw new BadRequestException('Le motif du refus est requis');
    }
    const existing = await this.findOneRaw(id);
    await this.assertIsCurrentApprover(
      existing,
      approverEmployeeId,
      canOverride,
    );
    const updated = await this.closeApprovalStep(
      existing,
      'Rejected',
      dto.Comment,
      approverEmployeeId,
    );
    await this.notifier.notifyRejected(await this.toContext(existing), dto.Comment);
    return updated;
  }

  async return_(
    id: string,
    dto: DecideLeaveRequestDto,
    approverEmployeeId: string,
    canOverride: boolean,
  ) {
    if (!dto.Comment || dto.Comment.trim().length === 0) {
      throw new BadRequestException('Le commentaire est requis');
    }
    const existing = await this.findOneRaw(id);
    await this.assertIsCurrentApprover(
      existing,
      approverEmployeeId,
      canOverride,
    );
    const updated = await this.closeApprovalStep(
      existing,
      'Returned',
      dto.Comment,
      approverEmployeeId,
    );
    await this.notifier.notifyReturned(await this.toContext(existing), dto.Comment);
    return updated;
  }

  private async closeApprovalStep(
    existing: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    decision: 'Rejected' | 'Returned',
    comment: string,
    approverEmployeeId: string,
  ) {
    const pendingDecision = await this.prisma.approvalDecision.findFirst({
      where: {
        EntityType: 'LeaveRequest',
        EntityId: existing.Id,
        StepOrder: existing.CurrentApprovalStep as number,
        Decision: 'Pending',
      },
    });

    return this.prisma.$transaction(async (tx) => {
      if (pendingDecision) {
        await tx.approvalDecision.update({
          where: { Id: pendingDecision.Id },
          data: {
            Decision: decision,
            Comment: comment,
            DecidedAt: new Date(),
            ValidatedByEmployeeId: approverEmployeeId,
          },
        });
      }
      return tx.leaveRequest.update({
        where: { Id: existing.Id },
        data: { Status: decision, RejectionReason: comment },
        include: LEAVE_REQUEST_INCLUDE,
      });
    });
  }

  // Passe en "Consumed" tout conge approuve dont la derniere journee est passee
  // (decision GDP du 11/12 : des la fin du conge, plus aucune action cote
  // demandeur). Le solde a deja ete debite a l'approbation (il sert de
  // reservation : sans cela un employe pourrait reposer les memes jours), rien
  // ne bouge donc cote solde, seul le statut change. Rattrapage idempotent : on
  // balaie TOUT ce qui est echu, jamais "ceux d'hier", car le processus peut
  // avoir dormi (IIS). Rejouable sans effet.
  async consumeEnded(now: Date = new Date()): Promise<number> {
    const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
    const { count } = await this.prisma.leaveRequest.updateMany({
      where: { Status: 'Approved', IsDeleted: false, EndDate: { lt: today } },
      data: { Status: 'Consumed' },
    });
    return count;
  }


  // ── Conge deja valide ou consomme : modification et annulation par les RH ──
  // (GDP, 11/12). Le demandeur n'a plus aucune action ; seuls les RH (droit
  // CONGE_MODIFIER_VALIDE) peuvent corriger, avec un motif obligatoire, et
  // chaque action laisse une ligne dans LeaveRequestHistory. Les jours deja
  // pris ne sont jamais rendus au solde sauf correction explicite (date d'effet
  // anterieure) ; un changement de dates repasse par le valideur de l'employe.
  private static readonly HR_CHANGEABLE = ['Approved', 'Consumed'];

  private static iso(d: Date): string {
    return d.toISOString().slice(0, 10);
  }

  private static utcToday(): Date {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  private assertHrChangeable(existing: { Status: string }) {
    if (!LeaveRequestService.HR_CHANGEABLE.includes(existing.Status)) {
      throw new BadRequestException(
        'Seul un congé validé ou consommé peut être modifié ou annulé par les RH (statut actuel : ' + existing.Status + ')',
      );
    }
  }

  private requireMotif(motif?: string): string {
    const text = (motif ?? '').trim();
    if (text.length < 3) {
      throw new BadRequestException('Le motif de la modification est obligatoire');
    }
    return text;
  }

  private snapshot(lr: {
    StartDate: Date; StartPeriod: string; EndDate: Date; EndPeriod: string;
    DaysCount: unknown; InterimEmployeeId?: string | null; Reason?: string | null; Status: string;
  }): string {
    return JSON.stringify({
      start: LeaveRequestService.iso(lr.StartDate),
      startPeriod: lr.StartPeriod,
      end: LeaveRequestService.iso(lr.EndDate),
      endPeriod: lr.EndPeriod,
      days: Number(lr.DaysCount),
      interimId: lr.InterimEmployeeId ?? null,
      reason: (lr.Reason ?? '').slice(0, 200),
      status: lr.Status,
    });
  }

  private async daysBetween(
    existing: { EmployeeId: string; leaveType: { CountWeekendAfterFriday: boolean; CountCalendarDays: boolean } },
    start: Date, end: Date, startPeriod: string, endPeriod: string,
  ): Promise<number> {
    const employee = await this.prisma.employee.findUniqueOrThrow({ where: { Id: existing.EmployeeId } });
    return Number(
      await this.computeWorkingDays(
        start, end, employee.OrganizationUnitId, employee.EmployeeCategoryId,
        employee.IsExpatriate || existing.leaveType.CountWeekendAfterFriday === false,
        startPeriod, endPeriod, existing.leaveType.CountCalendarDays,
      ),
    );
  }

  private async planHrCancel(
    existing: Awaited<ReturnType<LeaveRequestService['findOneRaw']>>,
    effectiveFrom?: string,
  ) {
    const today = LeaveRequestService.utcToday();
    const from = effectiveFrom ? new Date(effectiveFrom) : today;
    if (from.getTime() > existing.EndDate.getTime()) {
      throw new BadRequestException('Aucun jour à annuler à partir de cette date : le congé se termine avant');
    }
    const total = Number(existing.DaysCount);
    let kept = 0;
    let newEnd: Date | null = null;
    if (from.getTime() > existing.StartDate.getTime()) {
      newEnd = new Date(from.getTime() - 86_400_000);
      kept = await this.daysBetween(existing, existing.StartDate, newEnd, existing.StartPeriod, 'full');
    }
    const full = kept <= 0;
    const restored = full ? total : Math.max(0, Math.round((total - kept) * 100) / 100);
    const balanceBefore = await this.leaveTransactionService.getBalance(existing.EmployeeId, existing.LeaveTypeId);
    return {
      full, kept, restored, newEnd, today,
      preview: {
        action: full ? 'Cancelled' : 'Shortened',
        totalDays: total,
        keptDays: full ? 0 : kept,
        restoredDays: restored,
        effectiveFrom: LeaveRequestService.iso(from),
        newEndDate: full || !newEnd ? null : LeaveRequestService.iso(newEnd),
        balanceBefore: Number(balanceBefore),
        balanceAfter: Number(balanceBefore) + restored,
      },
    };
  }

  async hrCancel(id: string, dto: HrCancelLeaveRequestDto, actorId: string) {
    const existing = await this.findOneRaw(id);
    this.assertHrChangeable(existing);
    const plan = await this.planHrCancel(existing, dto.EffectiveFrom);
    if (dto.Preview) return plan.preview;
    const motif = this.requireMotif(dto.Motif);

    const updated = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const updated = await tx.leaveRequest.update({
        where: { Id: id },
        data: plan.full
          ? { Status: 'Cancelled', CurrentApprovalStep: null, ModifiedBy: actorId, ModifiedAt: now }
          : {
              EndDate: plan.newEnd as Date,
              EndPeriod: 'full',
              DaysCount: plan.kept,
              Status: (plan.newEnd as Date).getTime() < plan.today.getTime() ? 'Consumed' : 'Approved',
              ModifiedBy: actorId,
              ModifiedAt: now,
            },
        include: LEAVE_REQUEST_INCLUDE,
      });
      if (plan.restored > 0) {
        await this.leaveTransactionService.adjustBalance(
          existing.EmployeeId, existing.LeaveTypeId, plan.restored, 'Acquisition', actorId, id, tx,
        );
      }
      await tx.leaveRequestHistory.create({
        data: {
          LeaveRequestId: id,
          Action: plan.full ? 'Cancelled' : 'Shortened',
          Reason: motif,
          Before: this.snapshot(existing),
          After: this.snapshot(updated),
          DaysRestored: plan.restored,
          ActorId: actorId,
        },
      });
      return updated;
    });
    await this.resolveChangeRequests(id, 'Done', actorId);
    await this.notifier.notifyHrChange(
      await this.toContext(existing),
      plan.full ? 'Congé annulé par les RH' : 'Congé raccourci par les RH',
      plan.full
        ? `Votre congé (${plan.preview.totalDays} jour(s)) a été annulé par les RH. ${plan.restored} jour(s) rendu(s) à votre solde. Motif : ${motif}`
        : `Votre congé a été raccourci par les RH : il se termine le ${plan.preview.newEndDate}. ${plan.restored} jour(s) rendu(s) à votre solde. Motif : ${motif}`,
      actorId,
    );
    return updated;
  }

  async hrModify(id: string, dto: HrModifyLeaveRequestDto, actorId: string) {
    const existing = await this.findOneRaw(id);
    this.assertHrChangeable(existing);

    const start = dto.StartDate ? new Date(dto.StartDate) : existing.StartDate;
    const end = dto.EndDate ? new Date(dto.EndDate) : existing.EndDate;
    const startPeriod = dto.StartPeriod ?? existing.StartPeriod;
    const endPeriod = dto.EndPeriod ?? existing.EndPeriod;
    const interimId = dto.InterimEmployeeId === undefined ? existing.InterimEmployeeId : dto.InterimEmployeeId || null;
    const reasonText = dto.Reason === undefined ? existing.Reason : dto.Reason;
    if (end.getTime() < start.getTime()) {
      throw new BadRequestException('La date de fin doit être postérieure à la date de début');
    }

    const datesChanged =
      start.getTime() !== existing.StartDate.getTime() ||
      end.getTime() !== existing.EndDate.getTime() ||
      startPeriod !== existing.StartPeriod ||
      endPeriod !== existing.EndPeriod;
    const otherChanged = interimId !== existing.InterimEmployeeId || (reasonText ?? '') !== (existing.Reason ?? '');
    if (!datesChanged && !otherChanged) {
      throw new BadRequestException('Aucune modification à enregistrer');
    }

    const oldDays = Number(existing.DaysCount);
    const newDays = datesChanged
      ? await this.daysBetween(existing, start, end, startPeriod, endPeriod)
      : oldDays;
    if (datesChanged && newDays <= 0) {
      throw new BadRequestException('La période sélectionnée ne contient aucun jour ouvré');
    }

    const balanceBefore = Number(await this.leaveTransactionService.getBalance(existing.EmployeeId, existing.LeaveTypeId));
    if (datesChanged) {
      const periods = { startPeriod, endPeriod };
      await this.assertNoOverlap(existing.EmployeeId, start, end, existing.Id, undefined, periods);
      if (interimId) {
        await this.assertNoOverlap(
          interimId, start, end, undefined,
          (code) => `L'intérimaire désigné est lui-même absent sur cette période (${code})`,
          periods,
        );
      }
      const lt = existing.leaveType;
      if (lt.BlockIfInsufficientBalance !== false && Number(lt.DaysPerYear) > 0 && balanceBefore + oldDays < newDays) {
        throw new BadRequestException(
          `Solde insuffisant : ${balanceBefore + oldDays} jour(s) disponible(s) une fois l'ancien congé rendu, pour ${newDays} jour(s) demandé(s)`,
        );
      }
    }

    const preview = {
      action: datesChanged ? 'Revalidation' : 'Modified',
      needsRevalidation: datesChanged,
      oldDays,
      newDays,
      balanceBefore,
      balanceAfter: datesChanged ? balanceBefore + oldDays : balanceBefore,
      balanceAfterApproval: datesChanged ? balanceBefore + oldDays - newDays : balanceBefore,
    };
    if (dto.Preview) return preview;
    const motif = this.requireMotif(dto.Motif);

    if (!datesChanged) {
      const direct = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.leaveRequest.update({
          where: { Id: id },
          data: { Reason: reasonText, InterimEmployeeId: interimId, ModifiedBy: actorId, ModifiedAt: new Date() },
          include: LEAVE_REQUEST_INCLUDE,
        });
        await tx.leaveRequestHistory.create({
          data: {
            LeaveRequestId: id, Action: 'Modified', Reason: motif,
            Before: this.snapshot(existing), After: this.snapshot(updated), DaysRestored: 0, ActorId: actorId,
          },
        });
        return updated;
      });
      await this.resolveChangeRequests(id, 'Done', actorId);
      return direct;
    }

    // Dates changees : l'ancien debit est rendu, le conge repart en validation
    // chez le valideur de l'employe, et le nouveau debit n'a lieu qu'a
    // l'approbation (voir approve / routeToApproval).
    const historyId = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.leaveRequest.update({
        where: { Id: id },
        data: {
          StartDate: start, StartPeriod: startPeriod, EndDate: end, EndPeriod: endPeriod,
          DaysCount: newDays, Reason: reasonText, InterimEmployeeId: interimId,
          Status: 'Draft', ApprovalPoolId: null, CurrentApprovalStep: null, RejectionReason: null,
          ModifiedBy: actorId, ModifiedAt: new Date(),
        },
      });
      if (oldDays > 0) {
        await this.leaveTransactionService.adjustBalance(
          existing.EmployeeId, existing.LeaveTypeId, oldDays, 'Acquisition', actorId, id, tx,
        );
      }
      const row = await tx.leaveRequestHistory.create({
        data: {
          LeaveRequestId: id, Action: 'Revalidation', Reason: motif,
          Before: this.snapshot(existing), After: this.snapshot({ ...changed, Status: 'InApproval' }),
          DaysRestored: oldDays, ActorId: actorId,
        },
      });
      return row.Id;
    });

    try {
      const fresh = await this.findOneRaw(id);
      const employee = await this.prisma.employee.findUniqueOrThrow({ where: { Id: existing.EmployeeId } });
      const updated = await this.routeToApproval(fresh, employee, fresh.leaveType, actorId);
      await this.resolveChangeRequests(id, 'Done', actorId);
      await this.notifier.notifyHrChange(
        await this.toContext(fresh),
        'Congé modifié par les RH',
        `Les dates de votre congé ont été modifiées par les RH (${formatDateFr(start)} au ${formatDateFr(end)}, ${newDays} jour(s)). La modification doit être validée par votre valideur. Motif : ${motif}`,
        actorId,
      );
      return updated;
    } catch (err) {
      // Aucun valideur utilisable : on remet le conge tel qu'il etait et on
      // redebite, la modification n'a pas eu lieu.
      await this.prisma.$transaction(async (tx) => {
        await tx.leaveRequest.update({
          where: { Id: id },
          data: {
            StartDate: existing.StartDate, StartPeriod: existing.StartPeriod,
            EndDate: existing.EndDate, EndPeriod: existing.EndPeriod,
            DaysCount: existing.DaysCount, Reason: existing.Reason, InterimEmployeeId: existing.InterimEmployeeId,
            Status: existing.Status, ApprovalPoolId: existing.ApprovalPoolId,
            CurrentApprovalStep: existing.CurrentApprovalStep, RejectionReason: existing.RejectionReason,
            ModifiedBy: existing.ModifiedBy, ModifiedAt: existing.ModifiedAt,
          },
        });
        if (oldDays > 0) {
          await this.leaveTransactionService.adjustBalance(
            existing.EmployeeId, existing.LeaveTypeId, oldDays, 'Consumption', actorId, id, tx,
          );
        }
        await tx.leaveRequestHistory.delete({ where: { Id: historyId } });
      });
      throw err;
    }
  }


  // ── Demande de l'employe aux RH (lot 4) ─────────────────────────────────
  // L'employe n'agit pas lui-meme sur un conge valide ou consomme : il demande
  // aux RH, qui sont prevenus. La demande passe a "Done" quand les RH agissent
  // sur le conge (hrCancel / hrModify) ou a "Declined" s'ils la refusent.

  private async resolveChangeRequests(leaveRequestId: string, status: 'Done' | 'Declined', actorId: string, note?: string) {
    await this.prisma.leaveChangeRequest.updateMany({
      where: { LeaveRequestId: leaveRequestId, Status: 'Pending' },
      data: { Status: status, ResolvedBy: actorId, ResolvedAt: new Date(), ResolutionNote: note ?? null },
    });
  }

  async requestChange(id: string, dto: RequestLeaveChangeDto, requesterId: string) {
    const existing = await this.findOneRaw(id);
    if (existing.EmployeeId !== requesterId && existing.CreatedBy !== requesterId) {
      throw new ForbiddenException('Vous ne pouvez faire cette demande que pour vos propres congés');
    }
    this.assertHrChangeable(existing);
    const message = (dto.Message ?? '').trim();
    if (message.length < 3) {
      throw new BadRequestException('Expliquez en quelques mots ce que vous souhaitez changer');
    }
    const pending = await this.prisma.leaveChangeRequest.findFirst({
      where: { LeaveRequestId: id, Status: 'Pending' },
    });
    if (pending) {
      throw new BadRequestException('Une demande est déjà en attente auprès des RH pour ce congé');
    }
    const created = await this.prisma.leaveChangeRequest.create({
      data: { LeaveRequestId: id, Kind: dto.Kind, Message: message, RequestedBy: requesterId },
    });
    await this.notifier.notifyHrChangeRequested(await this.toContext(existing), dto.Kind, message);
    return created;
  }

  async declineChangeRequest(id: string, requestId: string, dto: DeclineLeaveChangeDto, actorId: string) {
    const existing = await this.findOneRaw(id);
    const request = await this.prisma.leaveChangeRequest.findFirst({
      where: { Id: requestId, LeaveRequestId: id },
    });
    if (!request) throw new NotFoundException('Demande introuvable');
    if (request.Status !== 'Pending') {
      throw new BadRequestException('Cette demande a déjà été traitée');
    }
    const note = this.requireMotif(dto.Note);
    await this.prisma.leaveChangeRequest.update({
      where: { Id: requestId },
      data: { Status: 'Declined', ResolvedBy: actorId, ResolvedAt: new Date(), ResolutionNote: note },
    });
    await this.notifier.notifyHrChange(
      await this.toContext(existing),
      'Demande de modification refusée',
      `Les RH n'ont pas donné suite à votre demande de ${request.Kind === 'Cancel' ? 'annulation' : 'modification'} de congé. Motif : ${note}`,
      actorId,
    );
    return { ...request, Status: 'Declined', ResolutionNote: note };
  }

  async cancel(id: string, requesterEmployeeId: string, canOverride: boolean) {
    const existing = await this.findOneRaw(id);
    const isSelf =
      existing.EmployeeId === requesterEmployeeId ||
      existing.CreatedBy === requesterEmployeeId;
    if (!isSelf && !canOverride) {
      throw new ForbiddenException(
        'Vous ne pouvez annuler que vos propres demandes',
      );
    }
    // Une fois approuvee (ou enregistree directement, cas conge medical), le
    // demandeur ne peut plus annuler lui-meme sa propre demande — seule une
    // action administrative (canOverride, sur la demande d'un tiers) le peut
    // encore, par ex. pour corriger une erreur.
    const SELF_CANCELLABLE = [
      'Draft',
      'Pending',
      'InApprovalN1',
      'InApprovalN2',
      'InApprovalN3',
      'InApprovalN4',
    ];
    // Un conge valide ou consomme ne s'annule plus ici (GDP, 11/12) : les RH
    // passent par hrCancel, qui garde la trace et rend au solde les seuls jours
    // non pris. Reste annulable ici pour un tiers : le workflow medical.
    if (existing.Status === 'Approved' || existing.Status === 'Consumed') {
      throw new BadRequestException(
        'Un congé validé ne s\'annule plus depuis ce bouton : demandez aux RH, qui l\'annuleront avec le détail des jours rendus au solde',
      );
    }
    const cancellable = isSelf
      ? SELF_CANCELLABLE
      : [...SELF_CANCELLABLE, 'Registered'];
    if (!cancellable.includes(existing.Status)) {
      throw new BadRequestException(
        `Une demande au statut "${existing.Status}" ne peut plus être annulée`,
      );
    }

    const balanceWasDebited = existing.Status === 'Registered';

    const updated = await this.prisma.$transaction(async (tx) => {
      // Cloture les decisions encore en attente pour invalider les liens email
      // et eviter toute re-decision ulterieure.
      await tx.approvalDecision.updateMany({
        where: { EntityType: 'LeaveRequest', EntityId: id, Decision: 'Pending' },
        data: { Decision: 'Cancelled', DecidedAt: new Date() },
      });
      const updated = await tx.leaveRequest.update({
        where: { Id: id },
        data: {
          Status: 'Cancelled',
          CurrentApprovalStep: null,
          ModifiedBy: requesterEmployeeId,
          ModifiedAt: new Date(),
        },
        include: LEAVE_REQUEST_INCLUDE,
      });
      if (balanceWasDebited) {
        await this.leaveTransactionService.adjustBalance(
          existing.EmployeeId,
          existing.LeaveTypeId,
          Number(existing.DaysCount),
          'Acquisition',
          requesterEmployeeId,
          existing.Id,
          tx,
        );
      }
      return updated;
    });
    await this.notifier.notifyCancelled(
      await this.toContext(existing),
      requesterEmployeeId,
    );
    return updated;
  }

  async markDone(id: string, requesterEmployeeId: string) {
    const existing = await this.findOneRaw(id);
    if (
      existing.EmployeeId !== requesterEmployeeId &&
      existing.CreatedBy !== requesterEmployeeId
    ) {
      throw new ForbiddenException(
        'Vous ne pouvez mettre à jour que vos propres demandes',
      );
    }
    if (existing.Status !== 'Registered') {
      throw new BadRequestException(
        'Seule une demande enregistrée peut être marquée comme effectuée',
      );
    }
    return this.prisma.leaveRequest.update({
      where: { Id: id },
      data: {
        Status: 'Done',
        ModifiedBy: requesterEmployeeId,
        ModifiedAt: new Date(),
      },
      include: LEAVE_REQUEST_INCLUDE,
    });
  }

  async regularize(id: string, requesterEmployeeId: string) {
    const existing = await this.findOneRaw(id);
    if (
      existing.EmployeeId !== requesterEmployeeId &&
      existing.CreatedBy !== requesterEmployeeId
    ) {
      throw new ForbiddenException(
        'Vous ne pouvez mettre à jour que vos propres demandes',
      );
    }
    if (existing.Status !== 'Done') {
      throw new BadRequestException(
        'Seule une demande effectuée peut être régularisée',
      );
    }
    // Pendant medical de la verification faite a la soumission (voir
    // submit()) : la regularisation est precisement l'etape "justificatif
    // fourni", elle ne peut donc pas avoir lieu sans.
    if (existing.leaveType?.DocumentRequired) {
      await this.assertJustificatifProvided(
        existing.Id,
        'Un justificatif est obligatoire pour régulariser cette demande : joignez le document (par exemple le certificat médical)',
      );
    }
    const updated = await this.prisma.leaveRequest.update({
      where: { Id: id },
      data: {
        Status: 'Regularized',
        ModifiedBy: requesterEmployeeId,
        ModifiedAt: new Date(),
      },
      include: LEAVE_REQUEST_INCLUDE,
    });
    await this.notifier.notifyRegularized(await this.toContext(existing));
    return updated;
  }
}
