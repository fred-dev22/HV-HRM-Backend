import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

// Le compte systeme (administrateur d'amorcage, Employee.IsSystem) n'est pas une personne :
// il ne figure dans aucune liste et ne peut etre validateur, ni intérimaire, ni membre d'un
// pool. Un validateur sans compte reel bloquerait ou court-circuiterait la validation.
export const SYSTEM_VALIDATOR_MESSAGE =
  "Le compte administrateur système ne peut pas être validateur : choisissez une personne de l'entreprise.";

export async function assertNoSystemAccount(
  prisma: Pick<PrismaService, 'employee'>,
  employeeIds: Array<string | null | undefined>,
): Promise<void> {
  const ids = employeeIds.filter((id): id is string => !!id);
  if (ids.length === 0) return;
  const system = await prisma.employee.findFirst({ where: { Id: { in: ids }, IsSystem: true }, select: { Id: true } });
  if (system) throw new BadRequestException(SYSTEM_VALIDATOR_MESSAGE);
}
