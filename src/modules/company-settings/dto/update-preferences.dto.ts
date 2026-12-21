import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

// Preferences d'affichage communes a toute l'entreprise : devise, langue, nombres.
export class UpdatePreferencesDto {
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'La devise doit être un code de 3 lettres majuscules (ex : EUR)' })
  Currency?: string;

  // Fuseau horaire IANA (ex : Europe/Paris). null = non defini : heure du serveur.
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/, { message: 'Fuseau horaire invalide (ex : Europe/Paris)' })
  @MaxLength(50)
  Timezone?: string | null;

  @IsOptional()
  @IsIn(['fr', 'en'])
  Language?: string;

  @IsOptional()
  @IsIn(['before', 'after'])
  CurrencyPosition?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(4)
  DecimalPlaces?: number;

  @IsOptional()
  @IsIn(['.', ','])
  DecimalSeparator?: string;

  // Chaine vide = aucun separateur.
  @IsOptional()
  @IsIn([' ', ',', '.', "'", ''])
  ThousandsSeparator?: string;
}
