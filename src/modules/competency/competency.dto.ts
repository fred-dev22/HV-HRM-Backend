import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID,
  Max, MaxLength, Min, ValidateNested,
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

// Une ligne de grille d'evaluation : ce qu'on observe et son poids.
export class CriterionDto {
  @IsString()
  @IsNotEmpty({ message: 'Chaque critère doit avoir un libellé' })
  @MaxLength(150, { message: 'Un critère est limité à 150 caractères' })
  label!: string;

  @IsInt({ message: 'Le coefficient est un nombre entier' })
  @Min(1, { message: 'Le coefficient va de 1 à 100' })
  @Max(100, { message: 'Le coefficient va de 1 à 100' })
  weight!: number;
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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30, { message: 'Trente critères au maximum' })
  @ValidateNested({ each: true })
  @Type(() => CriterionDto)
  criteria?: CriterionDto[];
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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30, { message: 'Trente critères au maximum' })
  @ValidateNested({ each: true })
  @Type(() => CriterionDto)
  criteria?: CriterionDto[];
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

export class RequiredCompetencyDto {
  @IsUUID('all', { message: 'Compétence inconnue' })
  competencyId!: string;

  @IsInt({ message: 'Choisissez un niveau attendu' })
  @Min(1, { message: 'Choisissez un niveau attendu' })
  level!: number;
}

export class SaveRequirementsDto {
  @IsArray()
  @ArrayMaxSize(60, { message: 'Soixante compétences au maximum' })
  @ValidateNested({ each: true })
  @Type(() => RequiredCompetencyDto)
  competencies!: RequiredCompetencyDto[];

  @IsArray()
  @ArrayMaxSize(20, { message: 'Vingt diplômes au maximum' })
  @IsString({ each: true })
  @MaxLength(200, { each: true, message: 'Un diplôme est limité à 200 caractères' })
  diplomas!: string[];

  @IsArray()
  @ArrayMaxSize(20, { message: 'Vingt formations au maximum' })
  @IsString({ each: true })
  @MaxLength(200, { each: true, message: 'Une formation est limitée à 200 caractères' })
  trainings!: string[];

  @IsArray()
  @ArrayMaxSize(30, { message: 'Trente critères au maximum' })
  @ValidateNested({ each: true })
  @Type(() => CriterionDto)
  criteria!: CriterionDto[];
}

export const ACHIEVEMENT_KINDS = ['experience', 'diploma'] as const;

export class AchievementDto {
  @IsIn(ACHIEVEMENT_KINDS, { message: 'Type inconnu' })
  kind!: (typeof ACHIEVEMENT_KINDS)[number];

  @IsString()
  @IsNotEmpty({ message: 'L’intitulé est requis' })
  @MaxLength(200, { message: 'L’intitulé est limité à 200 caractères' })
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  organization?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'La description est limitée à 1000 caractères' })
  description?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Date de début invalide' })
  startDate?: string | null;

  @IsOptional()
  @IsDateString({}, { message: 'Date de fin invalide' })
  endDate?: string | null;

  @IsOptional()
  @IsDateString({}, { message: 'Date de validité invalide' })
  validUntil?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'Compétence inconnue' })
  competencyId?: string | null;
}

export class EvaluationLineDto {
  @IsUUID('all')
  id!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  level?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Un commentaire est limité à 1000 caractères' })
  comment?: string;
}

export class SaveEvaluationDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => EvaluationLineDto)
  lines!: EvaluationLineDto[];

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Un commentaire est limité à 1000 caractères' })
  comment?: string;

  // Auto-evaluation : vrai pour la transmettre au manager, sinon brouillon.
  @IsOptional()
  @IsBoolean()
  submit?: boolean;
}

export const CAMPAIGN_SCOPES = ['all', 'units', 'jobs'] as const;

export class CampaignDto {
  @IsString()
  @IsNotEmpty({ message: 'Le nom est requis' })
  @MaxLength(150, { message: 'Le nom est limité à 150 caractères' })
  name!: string;

  @IsDateString({}, { message: 'Date de début invalide' })
  startDate!: string;

  @IsDateString({}, { message: 'Date de fin invalide' })
  endDate!: string;

  @IsIn(CAMPAIGN_SCOPES, { message: 'Population inconnue' })
  scopeType!: (typeof CAMPAIGN_SCOPES)[number];

  @IsArray()
  @IsUUID('all', { each: true })
  scopeIds!: string[];

  @IsBoolean()
  usePositionRequirements!: boolean;

  @IsArray()
  @ArrayMaxSize(60)
  @IsUUID('all', { each: true })
  extraCompetencyIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(1000, { message: 'Les consignes sont limitées à 1000 caractères' })
  instructions?: string;
}
