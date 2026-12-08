import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength, ValidateNested,
} from 'class-validator';

// Statuts qu'on peut demander par modification ; « pending » ne s'obtient qu'en
// soumettant le lot (voir CompetencySubmissionService).
export const COMPETENCY_STATUSES = ['draft', 'active', 'obsolete'] as const;

export class CompetencyLevelDto {
  @IsString()
  @IsNotEmpty({ message: 'Chaque niveau doit avoir un libellé' })
  @MaxLength(80, { message: 'Le libellé d’un niveau est limité à 80 caractères' })
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'La description d’un niveau est limitée à 500 caractères' })
  description?: string;
}

export class CreateCompetencyDto {
  // Vide : le serveur attribue le code suivant (COM001, COM002...).
  @IsOptional()
  @IsString()
  @MaxLength(30, { message: 'Le code est limité à 30 caractères' })
  code?: string;

  @IsString()
  @IsNotEmpty({ message: 'Le nom est requis' })
  @MaxLength(150, { message: 'Le nom est limité à 150 caractères' })
  name!: string;

  @IsString()
  @IsNotEmpty({ message: 'La catégorie est requise' })
  @MaxLength(80, { message: 'La catégorie est limitée à 80 caractères' })
  category!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'La description est limitée à 1000 caractères' })
  description?: string;

  // Absents : les quatre niveaux par defaut.
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Indiquez au moins un niveau de maîtrise' })
  @ArrayMaxSize(10, { message: 'Dix niveaux de maîtrise au maximum' })
  @ValidateNested({ each: true })
  @Type(() => CompetencyLevelDto)
  levels?: CompetencyLevelDto[];
}

export class UpdateCompetencyDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Le code ne peut pas être vide' })
  @MaxLength(30, { message: 'Le code est limité à 30 caractères' })
  code?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'Le nom est requis' })
  @MaxLength(150, { message: 'Le nom est limité à 150 caractères' })
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'La catégorie est requise' })
  @MaxLength(80, { message: 'La catégorie est limitée à 80 caractères' })
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'La description est limitée à 1000 caractères' })
  description?: string;

  @IsOptional()
  @IsIn(COMPETENCY_STATUSES, { message: 'Statut inconnu' })
  status?: (typeof COMPETENCY_STATUSES)[number];

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Indiquez au moins un niveau de maîtrise' })
  @ArrayMaxSize(10, { message: 'Dix niveaux de maîtrise au maximum' })
  @ValidateNested({ each: true })
  @Type(() => CompetencyLevelDto)
  levels?: CompetencyLevelDto[];
}

export const SUBMISSION_DECISIONS = ['approved', 'returned', 'refused'] as const;

export class DecideSubmissionDto {
  @IsIn(SUBMISSION_DECISIONS, { message: 'Décision inconnue' })
  decision!: (typeof SUBMISSION_DECISIONS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Le motif est limité à 1000 caractères' })
  reason?: string;
}
