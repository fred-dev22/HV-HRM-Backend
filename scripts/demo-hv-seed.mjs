// Jeu de donnees de DEMONSTRATION (client HV), passe par l'API du backend : entites,
// metiers/postes, types de conge, jours feries, 10 employes dont 6 comptes, circuits
// de validation, types de frais, puis un peu de Recrutement et de Formation.
//
// A lancer UNE fois sur une base neuve (amorcee par `prisma db seed`), backend demarre :
//   node scripts/demo-hv-seed.mjs --admin-email admin@hv-demo.com --admin-password-file <fichier> \
//        --demo-password-file <fichier> [--base http://localhost:3001/api] [--out COMPTES.txt]
// Les mots de passe ne sont jamais ecrits dans le depot : lus depuis des fichiers, et la liste des
// comptes est ecrite dans --out (hors depot).
import { readFileSync, writeFileSync } from 'node:fs';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const BASE = args.base ?? 'http://localhost:3001/api';
const ADMIN_EMAIL = args['admin-email'];
const ADMIN_PW = readFileSync(args['admin-password-file'], 'utf8').trim();
const DEMO_PW = readFileSync(args['demo-password-file'], 'utf8').trim();
const OUT = args.out;

let token = '';
const problems = [];

async function call(method, path, body, tok = token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = typeof data === 'object' && data ? (Array.isArray(data.message) ? data.message.join('; ') : data.message) : text;
    throw new Error(`${method} ${path} -> ${res.status} ${msg}`);
  }
  return data;
}
// Etape tolerante : on note l'echec et on continue (le reste du jeu de donnees reste utile).
async function step(label, fn) {
  try { const r = await fn(); console.log(`ok   ${label}`); return r; }
  catch (e) { console.log(`ECHEC ${label}: ${e.message}`); problems.push(`${label}: ${e.message}`); return undefined; }
}
const day = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString();

// ── Connexion ────────────────────────────────────────────────────────────
const login = await call('POST', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PW }, '');
token = login.accessToken;
console.log('connecte en administrateur');

const categories = await call('GET', '/employee-categories');
const cat = Object.fromEntries(categories.map((c) => [c.Code, c.Id]));
const units = await call('GET', '/organization-units');
const rootId = units.find((u) => u.Code === 'DG')?.Id;

// ── Metiers et postes ────────────────────────────────────────────────────
const jobDefs = [
  ['DRH', 'Directeur des Ressources Humaines'], ['CHRH', 'Chargé de recrutement'], ['ASRH', 'Assistant RH'],
  ['DCOM', 'Directeur Commercial'], ['COM', 'Commercial'], ['RIT', 'Responsable Informatique'],
  ['DEV', 'Développeur'], ['RFIN', 'Responsable Financier'], ['CPT', 'Comptable'],
];
const jobs = {};
for (const [Code, Title] of jobDefs) {
  const j = await step(`metier ${Title}`, () => call('POST', '/jobs', { Code, Title, IsActive: true }));
  if (j) jobs[Code] = j.Id;
}

// ── Entites ──────────────────────────────────────────────────────────────
const entityDefs = [
  ['RH', 'Direction des Ressources Humaines'], ['COM', 'Direction Commerciale'],
  ['IT', 'Direction Informatique'], ['FIN', 'Direction Financière'],
];
const ent = {};
for (const [Code, Name] of entityDefs) {
  const e = await step(`entite ${Name}`, () =>
    call('POST', '/organization-units', { Code, Name, Type: 'Direction', ParentId: rootId, Status: 'Active', LeaveApprovalMode: 'Pool' }));
  if (e) ent[Code] = e.Id;
}

const positions = {};
const posDefs = [
  ['P-DRH', 'Directeur des Ressources Humaines', 'DRH', 'RH'], ['P-CHRH', 'Chargé de recrutement', 'CHRH', 'RH'],
  ['P-ASRH', 'Assistant RH', 'ASRH', 'RH'], ['P-DCOM', 'Directeur Commercial', 'DCOM', 'COM'],
  ['P-COM', 'Commercial', 'COM', 'COM'], ['P-RIT', 'Responsable Informatique', 'RIT', 'IT'],
  ['P-DEV', 'Développeur', 'DEV', 'IT'], ['P-RFIN', 'Responsable Financier', 'RFIN', 'FIN'],
  ['P-CPT', 'Comptable', 'CPT', 'FIN'],
];
for (const [Code, Title, job, unit] of posDefs) {
  const p = await step(`poste ${Title}`, () =>
    call('POST', '/positions', { Code, Title, JobId: jobs[job], OrganizationUnitId: ent[unit], Capacity: Code === 'P-COM' || Code === 'P-DEV' ? 4 : 1 }));
  if (p) positions[Code] = p.Id;
}

// ── Reglages de l'entreprise : l'application ouvre sinon l'assistant de configuration initiale ──
await step('configuration initiale validee (HV, MGA, Antananarivo)', () =>
  call('POST', '/company-settings/complete-onboarding', { CompanyName: 'HV', Currency: 'MGA', Timezone: 'Indian/Antananarivo' }));

// ── Calendrier de travail par defaut : sans lui, aucune demande de conge n'est possible ──
await step('calendrier par defaut (lun-ven 8h-17h, pause 12h-13h)', async () => {
  await call('POST', '/calendars/import-schedule', { Scope: 'global', Days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], IsEnabled: true, StartTime: '08:00', EndTime: '17:00', BreakStartTime: '12:00', BreakEndTime: '13:00' });
  await call('POST', '/calendars/import-schedule', { Scope: 'global', Days: ['Saturday', 'Sunday'], IsEnabled: false });
});

// ── Types de conge (avant les employes : leurs soldes sont crees a l'embauche) ──
const leaveTypes = [
  { Code: 'CA', Name: 'Congé annuel', WorkflowType: 'Standard', MonthlyAccrual: true, DaysPerYear: 30, DaysPerMonth: 2.5, CarryOverAllowed: true, CarryOverCap: 10, MinNoticeDays: 3, Color: '#ef463b', IsActive: true },
  { Code: 'MAL', Name: 'Congé maladie', WorkflowType: 'Medical', DaysPerYear: 10, DocumentRequired: true, DocumentDeadlineDays: 3, Color: '#2563eb', IsActive: true },
  { Code: 'PEX', Name: 'Permission exceptionnelle', WorkflowType: 'Standard', DaysPerYear: 5, Color: '#d97706', IsActive: true },
  { Code: 'MAT', Name: 'Congé maternité', WorkflowType: 'Medical', DaysPerYear: 98, DocumentRequired: true, DocumentDeadlineDays: 7, AppliesToGender: 'F', CountCalendarDays: true, AutoAccrual: false, Color: '#9333ea', IsActive: true },
];
for (const lt of leaveTypes) await step(`type de conge ${lt.Name}`, () => call('POST', '/leave-types', lt));

// ── Jours feries (recurrents) ───────────────────────────────────────────
for (const [name, m, d] of [['Jour de l\'An', 1, 1], ['Fête du Travail', 5, 1], ['Assomption', 8, 15], ['Toussaint', 11, 1], ['Noël', 12, 25]]) {
  await step(`ferie ${name}`, () => call('POST', '/holidays', { Name: name, Date: day(2026, m, d), IsRecurring: true, HolidayType: 'National' }));
}

// ── Employes (10) et comptes ────────────────────────────────────────────
// [prenom, nom, sexe, naissance, poste, entite, categorie, embauche, compte?]
const people = [
  ['Aina', 'Rakotoarivelo', 'F', [1982, 4, 12], 'P-DRH', 'RH', 'DIRECTEUR-RH', [2019, 2, 4], true],
  ['Miora', 'Razafy', 'F', [1992, 9, 3], 'P-CHRH', 'RH', 'ADMIN-RH', [2022, 6, 1], true],
  ['Sitraka', 'Randrianarisoa', 'F', [1998, 1, 27], 'P-ASRH', 'RH', 'EMPLOYE', [2024, 3, 11], false],
  ['Hery', 'Andrianina', 'M', [1985, 7, 19], 'P-DCOM', 'COM', 'MANAGER', [2020, 9, 14], true],
  ['Lalaina', 'Rasoamanana', 'F', [1995, 11, 8], 'P-COM', 'COM', 'EMPLOYE', [2023, 1, 9], true],
  ['Rado', 'Rabemanantsoa', 'M', [1993, 5, 30], 'P-COM', 'COM', 'EMPLOYE', [2023, 8, 21], false],
  ['Fanja', 'Ratsimba', 'M', [1988, 3, 15], 'P-RIT', 'IT', 'MANAGER', [2021, 4, 5], true],
  ['Tojo', 'Randriamanana', 'M', [1997, 12, 2], 'P-DEV', 'IT', 'EMPLOYE', [2024, 9, 2], false],
  ['Voahangy', 'Andriamihaja', 'F', [1987, 6, 22], 'P-RFIN', 'FIN', 'MANAGER', [2021, 1, 18], true],
  ['Njiva', 'Rakotomalala', 'M', [1994, 10, 10], 'P-CPT', 'FIN', 'EMPLOYE', [2025, 2, 3], false],
];
const emp = {};
const accounts = [];
let n = 0;
for (const [FirstName, LastName, Gender, [by, bm, bd], pos, unit, category, [hy, hm, hd], withAccount] of people) {
  n += 1;
  const Email = `${FirstName.toLowerCase()}.${LastName.toLowerCase()}@hv-demo.com`;
  const e = await step(`employe ${FirstName} ${LastName}`, () =>
    call('POST', '/employees', {
      FirstName, LastName, Gender, BirthDate: day(by, bm, bd), MaritalStatus: n % 2 ? 'Married' : 'Single',
      IdType: 'NationalId', IdNumber: `${100000000000 + n * 7919}`, MobilePhone: `+261 34 00 000 ${String(10 + n).padStart(2, '0')}`,
      Email, ContractType: 'Permanent', HireDate: day(hy, hm, hd), PositionId: positions[pos],
      OrganizationUnitId: ent[unit], EmployeeCategoryId: cat[category], Status: 'Active',
    }));
  if (!e) continue;
  emp[`${FirstName}`] = e.Id;
  if (withAccount) {
    const u = await step(`compte ${Email}`, () =>
      call('POST', '/users', { Username: Email, Email, Password: DEMO_PW, MustChangePassword: false, IsActive: true, EmployeeId: e.Id, EmployeeCategoryId: cat[category] }));
    if (u) accounts.push({ role: { 'DIRECTEUR-RH': 'DRH', 'ADMIN-RH': 'RH', MANAGER: 'Manager', EMPLOYE: 'Employé' }[category], name: `${FirstName} ${LastName}`, entity: unit, email: Email });
  }
}

// ── Soldes de conge annuel realistes (sinon 2,5 jours : une vraie demande serait bloquee) ──
const annualBalance = { Aina: 24, Miora: 18, Sitraka: 12.5, Hery: 22, Lalaina: 15, Rado: 16, Fanja: 20, Tojo: 9.5, Voahangy: 21, Njiva: 7 };
const allTypes = await call('GET', '/leave-types').catch(() => []);
const annualType = allTypes.find((t) => t.Code === 'CA');
if (annualType) {
  for (const [first, Amount] of Object.entries(annualBalance)) {
    if (emp[first]) await step(`solde conge annuel ${first} = ${Amount} j`, () => call('POST', '/leave-transactions/set-balance', { EmployeeId: emp[first], LeaveTypeId: annualType.Id, Amount, Reason: 'Solde initial (demonstration)' }));
  }
}

// ── Responsables d'entite et circuits de validation ────────────────────
const managerOf = { RH: 'Aina', COM: 'Hery', IT: 'Fanja', FIN: 'Voahangy' };
for (const [unit, first] of Object.entries(managerOf)) {
  if (!ent[unit] || !emp[first]) continue;
  await step(`responsable ${unit}`, () => call('PATCH', `/organization-units/${ent[unit]}`, { ManagerId: emp[first], Status: 'Active' }));
  for (const [ObjectType, label] of [['Leave', 'Congés'], ['Mission', 'Missions'], ['ExpenseReport', 'Notes de frais']]) {
    const pool = await step(`circuit ${label} ${unit}`, () => call('POST', '/approval-pools', { OrganizationUnitId: ent[unit], ObjectType, Name: `Validation ${label}`, IsActive: true }));
    if (!pool) continue;
    await step(`  N+1 ${first}`, () => call('POST', '/approval-pool-members', { ApprovalPoolId: pool.Id, StepOrder: 1, EmployeeId: emp[first] }));
    if (unit !== 'RH' && emp.Aina) await step('  N+2 Aina', () => call('POST', '/approval-pool-members', { ApprovalPoolId: pool.Id, StepOrder: 2, EmployeeId: emp.Aina }));
  }
}

// ── Types de frais ──────────────────────────────────────────────────────
for (const [Code, Name, Unit] of [['TRANS', 'Transport', 'PerTrip'], ['HEB', 'Hébergement', 'PerDay'], ['REP', 'Repas', 'PerDay']]) {
  await step(`frais ${Name}`, () => call('POST', '/expense-types', { Code, Name, Unit, IsActive: true }));
}

// ── Recrutement ─────────────────────────────────────────────────────────
const hrDefs = [
  ['Développeur Full Stack', 'Direction Informatique', 2, 'Maîtrise de Vue.js et Node.js, 3 ans d\'expérience minimum, autonomie et goût du travail en équipe.', 'P-DEV'],
  ['Commercial terrain', 'Direction Commerciale', 3, 'Sens de la négociation, permis B, première expérience réussie en vente B2B.', 'P-COM'],
  ['Comptable', 'Direction Financière', 1, 'Comptabilité générale, bonne maîtrise d\'Excel, rigueur.', 'P-CPT'],
];
const offers = [];
for (const [PositionTitle, EntityName, Headcount, Profile, pos] of hrDefs) {
  const hr = await step(`besoin ${PositionTitle}`, () => call('POST', '/recruitment/hiring-requests', { PositionTitle, EntityName, Headcount, Profile, PositionId: positions[pos] }));
  if (!hr) continue;
  if (PositionTitle === 'Comptable') continue; // laisse en brouillon : montre le circuit
  await step(`  soumis`, () => call('POST', `/recruitment/hiring-requests/${hr.Id}/submit`));
  const offer = await step(`offre ${PositionTitle}`, () => call('POST', '/recruitment/job-offers', {
    HiringRequestId: hr.Id, Title: PositionTitle, EntityName, ContractType: 'Permanent', Location: 'Antananarivo',
    Description: `${Profile}\n\nMissions : participer à la vie de ${EntityName}, rendre compte à la direction, contribuer aux objectifs de l'année.`,
    SalaryText: 'Selon profil', TrialPeriodEnabled: true, TrialPeriodMonths: 3,
  }));
  if (offer) {
    await step('  publiee', () => call('POST', `/recruitment/job-offers/${offer.Id}/publish`));
    offers.push(offer);
  }
}
// Les candidatures (avec CV) sont deposees par scripts/demo-hv-candidates.mjs, a lancer ensuite.

// ── Formation ───────────────────────────────────────────────────────────
const provider = await step('organisme de formation', () => call('POST', '/training/providers', {
  name: 'Institut de Formation Professionnelle', contactName: 'Mialy Ranaivo', email: 'contact@ifp-demo.com', phone: '+261 20 22 000 00', specialties: 'Management, bureautique, sécurité',
}));
const courseDefs = [
  ['Management d\'équipe', 'Management', 'Animer son équipe, déléguer, conduire les entretiens individuels.', 14, 12, 4500000],
  ['Excel avancé', 'Bureautique', 'Tableaux croisés dynamiques, formules avancées, tableaux de bord.', 14, 15, 2500000],
  ['Sécurité au travail', 'Sécurité', 'Prévention des risques, premiers secours, consignes d\'évacuation.', 7, 25, 1800000],
];
const sessions = [];
for (const [title, category, description, durationHours, maxParticipants, budgetAllocated] of courseDefs) {
  const c = await step(`formation ${title}`, () => call('POST', '/training/courses', { title, category, description, durationHours, maxParticipants, providerId: provider?.id ?? provider?.Id, budgetAllocated }));
  if (!c) continue;
  const cid = c.id ?? c.Id;
  const s = await step(`  session ${title}`, () => call('POST', '/training/sessions', {
    courseId: cid, scheduledAt: day(2026, 12, 3 + sessions.length * 7), endAt: day(2026, 12, 4 + sessions.length * 7), mode: 'InPerson', location: 'Salle de formation, siège', trainerName: 'Formateur ' + (sessions.length + 1), capacity: maxParticipants,
  }));
  if (s) sessions.push(s.id ?? s.Id);
}
const enrol = [[0, ['Hery', 'Fanja', 'Voahangy']], [1, ['Njiva', 'Lalaina', 'Sitraka']], [2, ['Tojo', 'Rado']]];
for (const [si, names] of enrol) {
  for (const nm of names) {
    if (sessions[si] && emp[nm]) await step(`inscription ${nm}`, () => call('POST', '/training/enrollments', { sessionId: sessions[si], employeeId: emp[nm] }));
  }
}
for (const [entityName, allocated] of [['Direction des Ressources Humaines', 6000000], ['Direction Commerciale', 5000000], ['Direction Informatique', 8000000], ['Direction Financière', 3000000]]) {
  await step(`budget ${entityName}`, () => call('POST', '/training/budget', { year: 2026, entityName, allocated, comment: 'Budget annuel de formation' }));
}

// ── Comptes ─────────────────────────────────────────────────────────────
if (OUT) {
  const lines = [
    'COMPTES DE DEMONSTRATION HV (base hv_demo). Ne pas versionner, ne pas envoyer.',
    '',
    `Mot de passe commun des comptes demo : ${DEMO_PW}`,
    '',
    ...accounts.map((a) => `${a.role.padEnd(8)} ${a.name.padEnd(24)} ${a.entity.padEnd(4)} ${a.email}`),
    '',
    `Administrateur technique : ${ADMIN_EMAIL} (mot de passe : celui du fichier fourni au script)`,
  ];
  writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
}
console.log(`\nTermine. ${problems.length} etape(s) en echec.`);
if (problems.length) console.log(problems.map((p) => ' - ' + p).join('\n'));
