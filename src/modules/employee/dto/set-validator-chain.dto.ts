import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';

// Chaine de validation de conge d'un employe dont l'entite est en mode
// "Validateur direct" : les validateurs dans l'ordre, N+1 en premier, jusqu'a
// quatre niveaux (reunion du 01/12/2026). Le premier est enregistre dans
// Employee.DirectValidatorId, les suivants dans EmployeeValidatorLevel. Une liste
// vide retire tous les validateurs de la fiche.
export class SetValidatorChainDto {
  @IsArray()
  @ArrayMaxSize(4)
  @IsUUID('all', { each: true })
  ValidatorIds: string[];
}
