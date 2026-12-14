import { IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

// Annulation (totale ou a partir d'une date) d'un conge deja valide ou consomme,
// par les RH. Sans EffectiveFrom : a partir d'aujourd'hui (les jours deja pris
// restent consommes). Preview = calcule l'effet sur le solde sans rien changer.
export class HrCancelLeaveRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  Motif?: string;

  @IsOptional()
  @IsDateString()
  EffectiveFrom?: string;

  @IsOptional()
  @IsBoolean()
  Preview?: boolean;
}

// Modification d'un conge deja valide ou consomme, par les RH. Un changement de
// dates ou de periodes repasse par le valideur de l'employe ; un changement de
// commentaire ou d'interimaire s'applique directement.
export class HrModifyLeaveRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  Motif?: string;

  @IsOptional()
  @IsDateString()
  StartDate?: string;

  @IsOptional()
  @IsIn(['full', 'am', 'pm'])
  StartPeriod?: string;

  @IsOptional()
  @IsDateString()
  EndDate?: string;

  @IsOptional()
  @IsIn(['full', 'am', 'pm'])
  EndPeriod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  Reason?: string;

  // Chaine vide = retirer l'interimaire.
  @IsOptional()
  @IsString()
  InterimEmployeeId?: string;

  @IsOptional()
  @IsBoolean()
  Preview?: boolean;
}

// L'employe demande aux RH de modifier ou d'annuler son conge deja valide.
export class RequestLeaveChangeDto {
  @IsIn(['Modify', 'Cancel'])
  Kind: 'Modify' | 'Cancel';

  @IsString()
  @MaxLength(500)
  Message: string;
}

// Les RH refusent une demande de l'employe (la note lui est notifiee).
export class DeclineLeaveChangeDto {
  @IsString()
  @MaxLength(500)
  Note: string;
}
