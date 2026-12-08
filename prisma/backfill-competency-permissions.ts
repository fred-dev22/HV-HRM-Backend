// Script ponctuel pour une base deja initialisee : ajoute les droits du module
// Competences au catalogue, aux profils concernes et aux comptes de ces profils
// (la copie des droits sur un compte n'est jamais re-synchronisee, decision du
// 29/07). Meme principe que backfill-time-permissions.ts ; rejouable.
import 'dotenv/config';
import { PrismaClient } from './generated/client';
import { PrismaMssql } from '@prisma/adapter-mssql';
import { PERMISSIONS } from './seed-data';

const prisma = new PrismaClient({ adapter: new PrismaMssql(process.env.DATABASE_URL as string) });
const GRANTS: { code: string; profiles: string[] }[] = [
  { code: 'COMPETENCE_ACCES', profiles: ['ADMIN-RH', 'DIRECTEUR-RH'] },
  { code: 'COMPETENCE_VALIDER', profiles: ['DIRECTEUR-RH'] },
];

async function main() {
  const anyEmployee = await prisma.employee.findFirst({ where: { IsDeleted: false }, orderBy: { CreatedAt: 'asc' } });
  if (!anyEmployee) throw new Error('Aucun employé : rien à backfiller.');
  const createdBy = anyEmployee.Id;

  for (const { code, profiles } of GRANTS) {
    const definition = PERMISSIONS.find((p) => p.Code === code)!;
    const permission = await prisma.permission.upsert({
      where: { Code: code },
      update: { Label: definition.Label, Module: definition.Module },
      create: definition,
    });
    const categories = await prisma.employeeCategory.findMany({ where: { Code: { in: profiles } } });
    for (const category of categories) {
      await prisma.categoryPermission.upsert({
        where: { EmployeeCategoryId_PermissionId: { EmployeeCategoryId: category.Id, PermissionId: permission.Id } },
        update: {},
        create: { EmployeeCategoryId: category.Id, PermissionId: permission.Id, CreatedBy: createdBy },
      });
      const users = await prisma.user.findMany({ where: { EmployeeCategoryId: category.Id } });
      for (const user of users) {
        await prisma.userPermission.upsert({
          where: { UserId_PermissionId: { UserId: user.Id, PermissionId: permission.Id } },
          update: {},
          create: { UserId: user.Id, PermissionId: permission.Id, CreatedBy: createdBy },
        });
      }
      console.log(`${code} / ${category.Code} : ${users.length} compte(s).`);
    }
  }
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
