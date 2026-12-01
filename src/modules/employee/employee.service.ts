import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../../prisma/generated/client';
import { ListQuery, pageWindow } from '../../common/utils/list-query.util';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { LeaveTransactionService } from '../leave-transaction/leave-transaction.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { bulkImport } from '../../common/utils/bulk-import.util';
import { buildValidatorChain } from '../../common/utils/approver-resolution.util';
import { SYSTEM_VALIDATOR_MESSAGE } from '../../common/utils/system-account.util';
import { collaboratorScope } from '../../common/utils/team-scope.util';

type TxClient = Prisma.TransactionClient | PrismaService;

// Permissions qui rendent un employe reellement eligible comme validateur
// (pool par entite OU validateur direct par employe). Renvoyees par findAll()
// a partir des DROITS EFFECTIFS du compte (UserPermission), pas du gabarit de
// sa categorie qui peut avoir diverge depuis la creation du compte (voir
// decision du 29/07 et assertValidDirectValidator ci-dessous) — sans ca, un
// droit accorde individuellement (ex: CONGE_VALIDER sur un compte dont la
// categorie ne l'a pas) n'apparaissait jamais dans les selecteurs de
// validateur cote frontend, alors que le backend l'aurait accepte.
const VALIDATOR_PERMISSION_CODES = [
  'CONGE_VALIDER',
  'MISSION_VALIDER',
  'FRAIS_VALIDER',
] as const;

@Injectable()
export class EmployeeService {
  private readonly logger = new Logger(EmployeeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly leaveTransactionService: LeaveTransactionService,
    private readonly realtime: RealtimeGateway,
  ) {}

  // Matricule genere cote serveur (compte les EmployeeNumber "EMP..." existants,
  // en ignorant les autres prefixes eventuels comme les comptes de seed) —
  // evite les collisions du generateur cote frontend (qui se basait sur la
  // liste d'employes deja chargee en memoire, potentiellement incomplete).
  // Reste une suggestion : le champ est pre-rempli mais modifiable, la
  // contrainte @unique + le filtre Prisma font foi en dernier recours.
  async generateEmployeeNumber(): Promise<string> {
    // Plus grand numero existant + 1 (et non le nombre de lignes + 1, qui
    // retombe sur un numero deja pris apres une suppression ou un trou). Les
    // fiches supprimees (IsDeleted) comptent : la contrainte d'unicite les
    // couvre aussi.
    const rows = await this.prisma.employee.findMany({
      where: { EmployeeNumber: { startsWith: 'EMP' } },
      select: { EmployeeNumber: true },
    });
    let max = 0;
    for (const row of rows) {
      const match = /^EMP(\d+)$/.exec(row.EmployeeNumber);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `EMP${String(max + 1).padStart(3, '0')}`;
  }

  // L'occupation d'un poste (Vacant/Occupé) n'est plus stockee — un poste a
  // desormais une Capacity (N sieges), recomptee ici a chaque affectation
  // pour empecher de depasser le nombre de places disponibles (voir decision
  // du 30/07). Le frontend filtre deja les postes complets de la liste, ceci
  // est le filet de securite cote serveur.
  private async assertPositionHasCapacity(tx: TxClient, positionId: string) {
    const position = await tx.position.findUnique({
      where: { Id: positionId },
      // Titulaires reels seulement : un employe supprime definitivement
      // (softDelete) garde son PositionId en base mais n'occupe plus de siege.
      include: { _count: { select: { employees: { where: { IsDeleted: false } } } } },
    });
    if (!position) {
      throw new NotFoundException(`Poste ${positionId} introuvable`);
    }
    if (position._count.employees >= position.Capacity) {
      throw new BadRequestException(
        `Le poste « ${position.Title} » n'a plus de siège disponible`,
      );
    }
  }

  // Plan de tests #35 : une date d'embauche antérieure à la date de
  // naissance était acceptée sans contrôle.
  private assertHireDateAfterBirthDate(birthDate: Date, hireDate: Date) {
    if (hireDate <= birthDate) {
      throw new BadRequestException(
        "La date d'embauche doit être postérieure à la date de naissance.",
      );
    }
  }

  // Un validateur direct (Employee.DirectValidatorId) doit reellement
  // pouvoir traiter la file "à valider" une fois une demande routée vers lui
  // (voir LeaveRequestService.routeToApproval) — sinon elle reste bloquée
  // indéfiniment, personne ne peut jamais l'approuver (permission requise
  // sur les endpoints approve/reject/return, voir leave-request.controller.ts).
  // Même règle déjà appliquée en amont côté sélecteur du pool par entité
  // (ApprovalPoolConfig.vue, canValidate) ; ici c'est l'enforcement serveur,
  // contre une valeur posée directement via l'API ou un import CSV erroné —
  // vérifie la permission RÉELLEMENT accordée au compte (UserPermission),
  // pas seulement le gabarit de sa catégorie (qui peut avoir divergé depuis,
  // voir decision du 29/07).
  private async assertValidDirectValidator(directValidatorId: string) {
    const validator = await this.prisma.employee.findUnique({
      where: { Id: directValidatorId },
      select: {
        IsDeleted: true,
        IsSystem: true,
        user: {
          select: {
            IsActive: true,
            userPermissions: {
              select: { permission: { select: { Code: true } } },
            },
          },
        },
      },
    });
    if (!validator || validator.IsDeleted) {
      throw new NotFoundException(`Employé ${directValidatorId} introuvable`);
    }
    if (validator.IsSystem) {
      throw new BadRequestException(SYSTEM_VALIDATOR_MESSAGE);
    }
    if (!validator.user || !validator.user.IsActive) {
      throw new BadRequestException(
        "Ce validateur n'a pas de compte utilisateur actif : il ne pourrait jamais accéder à la file « À valider »",
      );
    }
    const hasPermission = validator.user.userPermissions.some(
      (up) => up.permission.Code === 'CONGE_VALIDER',
    );
    if (!hasPermission) {
      throw new BadRequestException(
        "Ce validateur n'a pas la permission de validation des congés (CONGE_VALIDER) : il ne pourrait jamais traiter la demande",
      );
    }
  }

  // Chaine de validation de conge de la fiche, dans l'ordre : N+1 (DirectValidatorId)
  // puis N+2 a N+4 (EmployeeValidatorLevel). Liste vide = aucun validateur.
  async getValidatorChain(employeeId: string): Promise<{ ValidatorIds: string[]; Names: Record<string, string> }> {
    const employee = await this.prisma.employee.findUnique({
      where: { Id: employeeId },
      select: {
        IsDeleted: true,
        DirectValidatorId: true,
        validatorLevels: { select: { StepOrder: true, ValidatorEmployeeId: true }, orderBy: { StepOrder: 'asc' } },
      },
    });
    if (!employee || employee.IsDeleted) {
      throw new NotFoundException(`Employé ${employeeId} introuvable`);
    }
    const { ids: ValidatorIds, names: Names } = await this.withoutSystemValidators(
      buildValidatorChain(employee.DirectValidatorId, employee.validatorLevels),
    );
    return { ValidatorIds, Names };
  }

  // Chaine sans compte systeme : elle s'arrete au premier compte systeme rencontre (donnee
  // ancienne), qui n'est jamais renvoye ni nomme. Renvoie aussi le nom de chaque validateur.
  private async withoutSystemValidators(ids: string[]): Promise<{ ids: string[]; names: Record<string, string> }> {
    if (ids.length === 0) return { ids: [], names: {} };
    const rows = await this.prisma.employee.findMany({
      where: { Id: { in: [...new Set(ids)] } },
      select: { Id: true, FullName: true, IsSystem: true },
    });
    const byId = new Map(rows.map((r) => [r.Id, r]));
    const kept: string[] = [];
    for (const id of ids) {
      if (!byId.has(id) || byId.get(id)!.IsSystem) break;
      kept.push(id);
    }
    return { ids: kept, names: Object.fromEntries(kept.map((id) => [id, byId.get(id)!.FullName])) };
  }

  async getValidatorChains(
    organizationUnitId?: string,
  ): Promise<{ chains: Record<string, string[]>; names: Record<string, string> }> {
    const rows = await this.prisma.employee.findMany({
      where: {
        IsDeleted: false,
        IsSystem: false,
        DirectValidatorId: { not: null },
        ...(organizationUnitId ? { OrganizationUnitId: organizationUnitId } : {}),
      },
      select: {
        Id: true,
        DirectValidatorId: true,
        validatorLevels: { select: { StepOrder: true, ValidatorEmployeeId: true } },
      },
    });
    const raw = rows.map((r) => buildValidatorChain(r.DirectValidatorId, r.validatorLevels));
    const { names } = await this.withoutSystemValidators(raw.flat());
    const chains: Record<string, string[]> = {};
    rows.forEach((r, i) => {
      // Chaque chaine est coupee a son premier compte systeme (aucun nom connu = a ecarter).
      const cut = raw[i]!.findIndex((id) => !names[id]);
      chains[r.Id] = cut === -1 ? raw[i]! : raw[i]!.slice(0, cut);
    });
    return { chains, names };
  }

  // Remplace toute la chaine. Chaque validateur doit pouvoir traiter la file
  // "a valider" (meme controle que le validateur direct seul), une personne ne
  // figure qu'une fois, et la liste ne peut pas avoir de trou (elle est ordonnee).
  async setValidatorChain(employeeId: string, validatorIds: string[], modifiedBy: string) {
    await this.findOne(employeeId);
    if (new Set(validatorIds).size !== validatorIds.length) {
      throw new BadRequestException('Un même validateur ne peut pas figurer deux fois dans la chaîne');
    }
    for (const validatorId of validatorIds) {
      await this.assertValidDirectValidator(validatorId);
    }
    const [first, ...others] = validatorIds;
    await this.prisma.$transaction(async (tx) => {
      await tx.employeeValidatorLevel.deleteMany({ where: { EmployeeId: employeeId } });
      if (others.length > 0) {
        await tx.employeeValidatorLevel.createMany({
          data: others.map((validatorEmployeeId, i) => ({
            EmployeeId: employeeId,
            StepOrder: i + 2,
            ValidatorEmployeeId: validatorEmployeeId,
          })),
        });
      }
      await tx.employee.update({
        where: { Id: employeeId },
        data: { DirectValidatorId: first ?? null, ModifiedBy: modifiedBy, ModifiedAt: new Date() },
      });
    });
    this.realtime.broadcastCompany('data:changed', { domain: 'employee' });
    return this.getValidatorChain(employeeId);
  }

  async create(dto: CreateEmployeeDto, createdBy: string) {
    this.assertHireDateAfterBirthDate(dto.BirthDate, dto.HireDate);
    if (dto.DirectValidatorId) {
      await this.assertValidDirectValidator(dto.DirectValidatorId);
    }
    if (dto.ValidatorInterimId) {
      await this.assertValidDirectValidator(dto.ValidatorInterimId);
    }
    const employeeNumber =
      dto.EmployeeNumber?.trim() || (await this.generateEmployeeNumber());
    const employee = await this.prisma.$transaction(async (tx) => {
      if (dto.PositionId) {
        await this.assertPositionHasCapacity(tx, dto.PositionId);
      }
      return tx.employee.create({
        data: {
          ...dto,
          EmployeeNumber: employeeNumber,
          FullName: `${dto.FirstName} ${dto.LastName}`,
          CreatedBy: createdBy,
        },
      });
    });

    // Credite le nouvel employe sur les types de conge deja actifs — mois en
    // cours pour l'accumulation mensuelle, annee complete pour la dotation
    // annuelle (meme regle que generateAccruals, voir sa doc). Ne bloque pas
    // la creation de l'employe si le credit echoue.
    await this.leaveTransactionService
      .generateAccruals(createdBy, { employeeId: employee.Id })
      .catch((err) => {
        this.logger.warn(
          `Crédit initial des congés échoué pour l'employé ${employee.Id} : ${err.message}`,
        );
      });

    this.realtime.broadcastCompany('data:changed', { domain: 'employee' });
    return employee;
  }

  // Import CSV (Lot D) — voir common/utils/bulk-import.util.ts. Passe par le
  // meme create() ligne par ligne (donc EmployeeNumber auto-genere, credit
  // initial des conges, verification de capacite du poste s'appliquent aussi
  // depuis un import) — sequentiel, voir la doc de bulkImport().
  bulkCreate(items: unknown[], createdBy: string) {
    return bulkImport(items, CreateEmployeeDto, (dto) =>
      this.create(dto, createdBy),
    );
  }

  // IsSystem exclut le compte d'amorcage seede ("Admin HV") — pas un
  // vrai membre du personnel, ne doit jamais apparaitre dans une liste ou
  // un selecteur (voir migration IsSystem + prisma/backfill-employee-is-system.ts).
  async findAll() {
    // Seules 3 permissions nous interessent : on ne relit plus les ~40
    // permissions de CHAQUE employe (avant : quelques dizaines de milliers de
    // lignes a la connexion d'un RH pour une entreprise de 1000 personnes).
    const [employees, grants] = await Promise.all([
      this.prisma.employee.findMany({
        where: { IsSystem: false, IsDeleted: false },
        include: { user: { select: { Id: true, IsActive: true } } },
      }),
      this.prisma.userPermission.findMany({
        where: { permission: { Code: { in: [...VALIDATOR_PERMISSION_CODES] } } },
        select: { UserId: true, permission: { select: { Code: true } } },
      }),
    ]);
    const grantedByUser = new Map<string, Set<string>>();
    for (const g of grants) {
      const set = grantedByUser.get(g.UserId) ?? new Set<string>();
      set.add(g.permission.Code);
      grantedByUser.set(g.UserId, set);
    }
    // ValidatorPermissions : droits de validation REELLEMENT accordes au
    // compte (voir VALIDATOR_PERMISSION_CODES en tete de fichier). Compte
    // inactif ou absent => liste vide. Le champ `user` brut est retire de la
    // reponse, seul le tableau derive est expose.
    return employees.map(({ user, ...employee }) => ({
      ...employee,
      ValidatorPermissions: user?.IsActive
        ? VALIDATOR_PERMISSION_CODES.filter((code) =>
            grantedByUser.get(user.Id)?.has(code),
          )
        : [],
    }));
  }

  // Liste paginee des employes (ecran "Gestion des employes") : recherche,
  // filtres et tri sur TOUTE la base. `meta` porte les 4 compteurs de l'en-tete
  // (total, actifs, essai, managers/RH), toujours calcules sur l'ensemble et
  // jamais sur la page ou le filtre courant.
  async findPage(
    q: ListQuery,
    f: { status?: string; entity?: string; category?: string; contract?: string },
  ) {
    const base = { IsSystem: false, IsDeleted: false };
    const and: Record<string, unknown>[] = [base];
    if (f.status) and.push({ Status: f.status });
    if (f.entity) and.push({ OrganizationUnitId: f.entity });
    if (f.category) and.push({ EmployeeCategoryId: f.category });
    if (f.contract) and.push({ ContractType: f.contract });
    if (q.search) {
      and.push({
        OR: [
          { FullName: { contains: q.search } },
          { EmployeeNumber: { contains: q.search } },
          { position: { Title: { contains: q.search } } },
        ],
      });
    }
    const where = { AND: and };
    const SORTS: Record<string, (d: 'asc' | 'desc') => Record<string, unknown>> = {
      code: (d) => ({ EmployeeNumber: d }),
      employee: (d) => ({ FullName: d }),
      jobTitle: (d) => ({ position: { Title: d } }),
      entityName: (d) => ({ organizationUnit: { Name: d } }),
      hireDate: (d) => ({ HireDate: d }),
    };
    const primary = q.sort && SORTS[q.sort] ? SORTS[q.sort]!(q.dir) : { EmployeeNumber: 'asc' };

    const [rows, total, kTotal, kActive, kTrial, validators, directory] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        include: { user: { select: { Id: true, IsActive: true } } },
        orderBy: [primary, { Id: 'asc' }],
        ...pageWindow(q),
      }),
      this.prisma.employee.count({ where }),
      this.prisma.employee.count({ where: base }),
      this.prisma.employee.count({ where: { ...base, Status: 'Active' } }),
      this.prisma.employee.count({ where: { ...base, Status: 'OnTrial' } }),
      // Managers / RH : comptes actifs ayant au moins un droit de validation.
      this.prisma.user.count({
        where: {
          IsActive: true,
          employee: { is: base },
          userPermissions: { some: { permission: { Code: { in: [...VALIDATOR_PERMISSION_CODES] } } } },
        },
      }),
      // Rang de chaque employe dans la liste complete (meme requete, meme ordre
      // que GET /employees) : le frontend en tire la couleur d'avatar, qui reste
      // ainsi la meme que dans l'ancienne liste complete.
      this.prisma.employee.findMany({ where: base, select: { Id: true } }),
    ]);
    const paletteIndexOf = new Map<string, number>(directory.map((e, i) => [e.Id, i] as [string, number]));

    const userIds = rows.map((r) => r.user?.Id).filter((id): id is string => !!id);
    const grants = userIds.length
      ? await this.prisma.userPermission.findMany({
          where: { UserId: { in: userIds }, permission: { Code: { in: [...VALIDATOR_PERMISSION_CODES] } } },
          select: { UserId: true, permission: { select: { Code: true } } },
        })
      : [];
    const grantedByUser = new Map<string, Set<string>>();
    for (const g of grants) {
      const set = grantedByUser.get(g.UserId) ?? new Set<string>();
      set.add(g.permission.Code);
      grantedByUser.set(g.UserId, set);
    }
    const items = rows.map(({ user, ...employee }) => ({
      ...employee,
      PaletteIndex: paletteIndexOf.get(employee.Id) ?? 0,
      ValidatorPermissions: user?.IsActive
        ? VALIDATOR_PERMISSION_CODES.filter((code) => grantedByUser.get(user.Id)?.has(code))
        : [],
    }));
    return { items, total, meta: { total: kTotal, active: kActive, trial: kTrial, validators } };
  }

  // Annuaire minimal, ouvert a tout employe authentifie (pas de permission
  // EMPLOYE_VOIR_TOUT requise) — sert les selecteurs de beneficiaire/
  // interimaire (n'importe qui peut soumettre une demande pour n'importe
  // qui, decision du 01/08) sans exposer les champs sensibles (date de
  // naissance, numero de piece d'identite, etc.) que renvoie findAll().
  // N'exclut plus les employes Inactive (decision ulterieure) : ils
  // doivent rester visibles dans les selecteurs (griese, non cliquables,
  // voir front) plutot que disparaitre silencieusement — Status est donc
  // renvoye pour que le front sache griser. Seuls IsSystem/IsDeleted
  // restent des exclusions dures (comptes techniques / supprimes).
  findDirectory() {
    return this.prisma.employee.findMany({
      where: { IsSystem: false, IsDeleted: false },
      select: {
        Id: true,
        FirstName: true,
        LastName: true,
        FullName: true,
        EmployeeNumber: true,
        OrganizationUnitId: true,
        EmployeeCategoryId: true,
        Status: true,
        // Necessaire au calcul (cote frontend, apercu avant soumission) de
        // l'ajout du week-end au decompte de conges pour un beneficiaire
        // "local" — voir utils/calendar.ts et computeWorkingDays.
        IsExpatriate: true,
        // Regime de conge annuel (GRT) : necessaire au filtrage (cote frontend)
        // des types de conge reserves a un regime — voir AbsenceCreate.vue.
        LeaveRegime: true,
        // Necessaire au filtrage (cote frontend) des types de conge/jours
        // feries restreints par genre — voir eligibility.util.ts et
        // AbsenceCreate.vue. Pas une donnee sensible au meme titre que date
        // de naissance/numero de piece, ne casse pas la justification du
        // "minimal" de cet endpoint.
        Gender: true,
      },
      orderBy: { FullName: 'asc' },
    });
  }

  // "Son équipe" = les employés des unités organisationnelles que le
  // demandeur dirige (OrganizationUnit.ManagerId), y compris les sous-unités.
  async findTeam(managerEmployeeId: string) {
    const unitIds = await this.collectManagedUnitIds(managerEmployeeId);
    if (unitIds.length === 0) {
      return [];
    }
    return this.prisma.employee.findMany({
      where: {
        OrganizationUnitId: { in: unitIds },
        IsSystem: false,
        IsDeleted: false,
      },
    });
  }

  // "Mon equipe" d'un manager : (1) les employes de l'entite qu'il dirige
  // (Manager de l'entite, sans descendre dans les sous-entites), (2) ceux dont
  // il valide les demandes : validateur direct (Employee.DirectValidatorId) ou
  // membre du pool d'approbation de leur entite. `Links` dit pourquoi chacun
  // figure dans la liste : 'Entite', 'Direct', 'Pool' (un ou plusieurs).
  async findCollaborators(managerEmployeeId: string) {
    // Meme regle que le planning de l'equipe et le module Temps (voir team-scope.util.ts).
    const { managedIds, poolIds, or } = await collaboratorScope(this.prisma, managerEmployeeId);

    const rows = await this.prisma.employee.findMany({
      where: {
        IsSystem: false,
        IsDeleted: false,
        Id: { not: managerEmployeeId },
        OR: or,
      },
      include: { validatorLevels: { select: { ValidatorEmployeeId: true } } },
      orderBy: [{ LastName: 'asc' }, { FirstName: 'asc' }],
    });
    // Soldes de chacun, par type de conge actif : { idDuType: solde }. L'ecran
    // Membres propose une colonne par type (masquee par defaut), au choix de
    // l'utilisateur. Un type sans ligne de solde pour la personne est absent.
    const balancesByEmployee = new Map<string, Record<string, number>>();
    if (rows.length > 0) {
      const balances = await this.prisma.employeeLeaveBalance.findMany({
        where: {
          EmployeeId: { in: rows.map((r) => r.Id) },
          leaveType: { is: { IsActive: true } },
        },
        select: { EmployeeId: true, LeaveTypeId: true, Balance: true },
      });
      for (const bal of balances) {
        if (!bal.LeaveTypeId) continue;
        const mine = balancesByEmployee.get(bal.EmployeeId) ?? {};
        mine[bal.LeaveTypeId] = Number(bal.Balance);
        balancesByEmployee.set(bal.EmployeeId, mine);
      }
    }
    return rows.map(({ validatorLevels, ...e }) => {
      const Links: string[] = [];
      if (managedIds.includes(e.OrganizationUnitId)) Links.push('Entite');
      if (
        e.DirectValidatorId === managerEmployeeId ||
        validatorLevels.some((l) => l.ValidatorEmployeeId === managerEmployeeId)
      ) {
        Links.push('Direct');
      }
      if (poolIds.includes(e.OrganizationUnitId)) Links.push('Pool');
      return { ...e, Links, Balances: balancesByEmployee.get(e.Id) ?? {} };
    });
  }

  private async collectManagedUnitIds(
    managerEmployeeId: string,
  ): Promise<string[]> {
    const managedRoots = await this.prisma.organizationUnit.findMany({
      where: { ManagerId: managerEmployeeId },
      select: { Id: true },
    });

    const collected: string[] = [];
    const queue = managedRoots.map((unit) => unit.Id);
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

  async findOne(id: string) {
    const employee = await this.prisma.employee.findUnique({
      where: { Id: id },
    });
    if (!employee || employee.IsDeleted) {
      throw new NotFoundException(`Employé ${id} introuvable`);
    }
    return employee;
  }

  // Pas de permission dédiée pour consulter UNE fiche : tout utilisateur
  // connecté voit son propre dossier sans permission explicite ; au-delà,
  // il faut EMPLOYE_VOIR_TOUT (tous) ou EMPLOYE_VOIR_EQUIPE (dossier dans
  // son périmètre managérial).
  async findOneForRequester(
    id: string,
    requesterEmployeeId: string,
    permissions: Set<string>,
  ) {
    const employee = await this.findOne(id);

    if (id === requesterEmployeeId) {
      return employee;
    }
    if (permissions.has('EMPLOYE_VOIR_TOUT')) {
      return employee;
    }
    if (permissions.has('EMPLOYE_VOIR_EQUIPE')) {
      const managedUnitIds =
        await this.collectManagedUnitIds(requesterEmployeeId);
      if (managedUnitIds.includes(employee.OrganizationUnitId)) {
        return employee;
      }
    }

    throw new ForbiddenException(
      "Vous n'avez pas la permission de consulter ce dossier employé",
    );
  }

  async update(id: string, dto: UpdateEmployeeDto, modifiedBy: string) {
    // Meme regle que remove() ci-dessous : le formulaire d'edition permet
    // aussi de changer le Statut vers Inactive (dropdown), pas seulement le
    // bouton Desactiver dedie — les deux portes doivent etre bloquees.
    if (id === modifiedBy && dto.Status === 'Inactive') {
      throw new BadRequestException(
        'Vous ne pouvez pas désactiver votre propre compte.',
      );
    }
    const existing = await this.findOne(id);
    const FirstName = dto.FirstName ?? existing.FirstName;
    const LastName = dto.LastName ?? existing.LastName;
    this.assertHireDateAfterBirthDate(
      dto.BirthDate ?? existing.BirthDate,
      dto.HireDate ?? existing.HireDate,
    );
    // Uniquement si le champ est explicitement envoyé et non-vide — l'omettre
    // (pas de changement) ou l'envoyer null (retrait du validateur direct,
    // retour au pool par entité) ne déclenchent jamais cette vérification.
    if (dto.DirectValidatorId) {
      await this.assertValidDirectValidator(dto.DirectValidatorId);
    }
    // Un interimaire de validateur doit pouvoir traiter la file "a valider" comme
    // un validateur, et ne peut pas etre le validateur lui-meme.
    if (dto.ValidatorInterimId) {
      if (dto.ValidatorInterimId === id) {
        throw new BadRequestException("Un validateur ne peut pas être son propre intérimaire");
      }
      await this.assertValidDirectValidator(dto.ValidatorInterimId);
    }

    // 'PositionId' in dto distinguishes "field omitted from the PATCH body"
    // (no change intended) from "field explicitly sent" (including null,
    // which means the employee is being unassigned from their position).
    const positionFieldSent = 'PositionId' in dto;
    const oldPositionId = existing.PositionId;
    const newPositionId = dto.PositionId;
    const positionChanged =
      positionFieldSent && newPositionId !== oldPositionId;

    const updated = await this.prisma.$transaction(async (tx) => {
      if (positionChanged && newPositionId) {
        await this.assertPositionHasCapacity(tx, newPositionId);
      }
      // L'email de la fiche est celui du compte de connexion (voir
      // UserService.create) : le modifier ici doit aussi modifier le compte,
      // sinon "Mot de passe oublie" cherche l'ancienne adresse, ne trouve rien
      // et n'envoie aucun mail (cas rencontre chez le client : email corrige
      // sur la fiche apres creation du compte).
      if (dto.Email !== undefined && dto.Email !== existing.Email && existing.UserId) {
        await this.syncAccountEmail(tx, existing.UserId, existing.Email, dto.Email);
      }
      return tx.employee.update({
        where: { Id: id },
        data: {
          ...dto,
          FullName: `${FirstName} ${LastName}`,
          ModifiedBy: modifiedBy,
          ModifiedAt: new Date(),
        },
      });
    });
    // Changement de regime de conge annuel : l'employe devient eligible a l'autre
    // type, qu'on lui credite pour la periode en cours (la generation est
    // idempotente : aucun double credit). Ne bloque pas la modification.
    if ('LeaveRegime' in dto && (dto.LeaveRegime ?? null) !== (existing.LeaveRegime ?? null)) {
      await this.leaveTransactionService.generateAccruals(modifiedBy, { employeeId: id }).catch((err) => {
        this.logger.warn(`Crédit des congés après changement de régime échoué pour l'employé ${id} : ${err.message}`);
      });
    }
    return updated;
  }

  // Aligne le compte de connexion (User.Email, aussi l'identifiant de
  // connexion) sur le nouvel email de la fiche. Le nom d'utilisateur suit
  // seulement s'il valait l'ancien email (c'est le cas des comptes crees par
  // l'application) : un nom choisi a la main n'est pas ecrase. Un lien de
  // reinitialisation en cours est invalide : il a ete envoye a l'ancienne
  // adresse.
  private async syncAccountEmail(
    tx: Prisma.TransactionClient,
    userId: string,
    oldEmail: string,
    newEmail: string,
  ) {
    const taken = await tx.user.findFirst({
      where: { Email: newEmail, NOT: { Id: userId } },
      select: { Id: true },
    });
    if (taken) {
      throw new ConflictException(
        `L'adresse ${newEmail} est déjà utilisée par un autre compte de connexion`,
      );
    }
    const account = await tx.user.findUnique({
      where: { Id: userId },
      select: { Username: true },
    });
    const data: Prisma.UserUpdateInput = {
      Email: newEmail,
      ResetPasswordTokenHash: null,
      ResetPasswordExpiresAt: null,
      ModifiedAt: new Date(),
    };
    if (account && account.Username.toLowerCase() === oldEmail.toLowerCase()) {
      const usernameTaken = await tx.user.findFirst({
        where: { Username: newEmail, NOT: { Id: userId } },
        select: { Id: true },
      });
      if (!usernameTaken) data.Username = newEmail;
    }
    await tx.user.update({ where: { Id: userId }, data });
  }

  // Soft delete : l'employé reste en base (Status=Inactive) — un hard delete
  // casserait les références historiques (congés, missions, notes de frais
  // passées) qui pointent vers cet Id.
  async remove(id: string, requesterId: string) {
    if (id === requesterId) {
      throw new BadRequestException(
        'Vous ne pouvez pas désactiver votre propre compte.',
      );
    }
    await this.findOne(id);
    const employee = await this.prisma.employee.update({
      where: { Id: id },
      data: { Status: 'Inactive', PositionId: null, ModifiedAt: new Date() },
    });
    this.realtime.broadcastCompany('data:changed', { domain: 'employee' });
    return employee;
  }

  // Suppression definitive (Lot I) — distincte de remove()/deactivate
  // ci-dessus (Status=Inactive, reversible depuis l'app). IsDeleted=true
  // cache l'employe de tout l'app (findAll/findDirectory/findTeam/findOne
  // filtrent deja IsDeleted:false) sans toucher a l'historique (conges,
  // missions, notes de frais passees continuent de pointer vers son Id) —
  // seul un dev peut repasser IsDeleted a false directement en base.
  async softDelete(id: string, deletedBy: string) {
    if (id === deletedBy) {
      throw new BadRequestException(
        'Vous ne pouvez pas supprimer votre propre compte.',
      );
    }
    await this.findOne(id);
    const employee = await this.prisma.employee.update({
      where: { Id: id },
      data: { IsDeleted: true, DeletedBy: deletedBy, DeletedAt: new Date() },
    });
    this.realtime.broadcastCompany('data:changed', { domain: 'employee' });
    return employee;
  }
}
