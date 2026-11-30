-- Temps de travail : script de mise a niveau, a executer APRES 01 a 05 et avant de
-- demarrer le nouveau backend. Il regroupe, dans cet ordre :
--   1) heures supplementaires calculees a la semaine uniquement (reglage overtime_method) ;
--   2) samedis et dimanches travailles comptes, plafond non imposable par employe, panier
--      reserve au service continu ;
--   3) origine des saisies (ecran ou fichier) et auteur des imports de la pointeuse ;
--   4) validation hebdomadaire : corrections de jours, controle et validation des semaines ;
--   5) sites de travail : table TimeSite et Employee.TimeSiteId ;
--   6) alerte heures supplementaires : table TimeOvertimeAlert, seuils a 20 h ;
--   7) calendriers : un employe peut avoir son propre calendrier.
-- Chaque partie est transactionnelle et rejouable. Rejouer le fichier remet les reglages
-- des parties 1, 2 et 6 a leur valeur ci-dessous, meme s'ils ont ete changes depuis dans
-- l'application. Aucun solde, employe ou type de conge n'est touche.
-- Apres ce script, relancer les calculs T4 puis T5 des periodes non encore payees.
GO
-- ============================================================================
-- Temps de travail : calcul des heures supplementaires a la semaine uniquement
-- (au-dela de 40 h). Le reglage 'overtime_method' passe a 1 (hebdomadaire) ; le
-- moteur ne lit plus cette valeur, elle est mise a jour pour rester coherente.
-- Rejouable sans effet. Aucune autre donnee n'est modifiee.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
GO
BEGIN TRY

BEGIN TRAN;

UPDATE [dbo].[TimeSetting] SET [Value] = 1 WHERE [Key] = N'overtime_method' AND [Value] <> 1;

COMMIT TRAN;
PRINT N'Script (calcul hebdomadaire uniquement) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO

-- ============================================================================
-- Temps de travail : regles de calcul.
--  - include_non_working_days = 1 : un samedi ou un dimanche pointe compte.
--  - monthly_ni_cap_company_wide = 0 : 20 h non imposables par employe.
--  - panier_requires_continuous = 1 : panier seulement pour 8 h sans pause.
-- Ces reglages se changent ensuite dans Temps de travail > Configuration > Reglages.
-- Apres ce script, relancer les calculs T4 puis T5 des periodes non encore payees.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRAN;

UPDATE dbo.TimeSetting SET [Value] = 1 WHERE [Key] = N'include_non_working_days';
UPDATE dbo.TimeSetting SET [Value] = 0 WHERE [Key] = N'monthly_ni_cap_company_wide';
IF NOT EXISTS (SELECT 1 FROM dbo.TimeSetting WHERE [Key] = N'panier_requires_continuous')
    INSERT INTO dbo.TimeSetting ([Id], [Key], [Value], [Label])
    VALUES (NEWID(), N'panier_requires_continuous', 1, N'Panier seulement pour un service continu, sans pause (1 = oui)');

COMMIT TRAN;
PRINT N'Script (regles du temps de travail) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO

-- ============================================================================
-- Saisies de temps : TimeManualEntry.Source (Manual : saisie a l'ecran, Import :
-- fichier) et TimeMorphoImport.ImportedById (qui a importe la pointeuse).
-- Les saisies existantes sont marquees Manual. Rejouable sans effet.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRAN;

IF COL_LENGTH('dbo.TimeManualEntry', 'Source') IS NULL
    ALTER TABLE dbo.TimeManualEntry
        ADD [Source] NVARCHAR(20) NOT NULL CONSTRAINT [TimeManualEntry_Source_df] DEFAULT 'Manual';
IF COL_LENGTH('dbo.TimeMorphoImport', 'ImportedById') IS NULL
    ALTER TABLE dbo.TimeMorphoImport ADD [ImportedById] UNIQUEIDENTIFIER NULL;

COMMIT TRAN;
PRINT N'Script (origine des saisies de temps) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO

-- ============================================================================
-- Validation hebdomadaire des temps : corrections de jours (les pointages
-- d'origine restent intacts), etat et journal des semaines. Ajoute le reglage
-- require_week_validation (0 : desactive). Rejouable sans effet.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRAN;

IF OBJECT_ID(N'dbo.TimeDayCorrection', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[TimeDayCorrection] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [EmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [Date] DATE NOT NULL,
        [Punches] NVARCHAR(max),
        [ExtraHours] DECIMAL(6,2) NOT NULL CONSTRAINT [TimeDayCorrection_ExtraHours_df] DEFAULT 0,
        [Panier] BIT,
        [Permanence] BIT,
        [ModifiedById] UNIQUEIDENTIFIER NOT NULL,
        [ModifiedAt] DATETIME2 NOT NULL CONSTRAINT [TimeDayCorrection_ModifiedAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [TimeDayCorrection_pkey] PRIMARY KEY CLUSTERED ([Id]),
        CONSTRAINT [TimeDayCorrection_EmployeeId_Date_key] UNIQUE NONCLUSTERED ([EmployeeId],[Date])
    );
    CREATE NONCLUSTERED INDEX [TimeDayCorrection_Date_idx] ON [dbo].[TimeDayCorrection]([Date]);
END;

IF OBJECT_ID(N'dbo.TimeWeekValidation', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[TimeWeekValidation] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [EmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [WeekStart] DATE NOT NULL,
        [Status] NVARCHAR(20) NOT NULL,
        [ControlledById] UNIQUEIDENTIFIER,
        [ControlledAt] DATETIME2,
        [ValidatedById] UNIQUEIDENTIFIER,
        [ValidatedAt] DATETIME2,
        [Snapshot] NVARCHAR(max),
        CONSTRAINT [TimeWeekValidation_pkey] PRIMARY KEY CLUSTERED ([Id]),
        CONSTRAINT [TimeWeekValidation_EmployeeId_WeekStart_key] UNIQUE NONCLUSTERED ([EmployeeId],[WeekStart])
    );
    CREATE NONCLUSTERED INDEX [TimeWeekValidation_WeekStart_idx] ON [dbo].[TimeWeekValidation]([WeekStart]);
END;

IF OBJECT_ID(N'dbo.TimeWeekHistory', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[TimeWeekHistory] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [EmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [WeekStart] DATE NOT NULL,
        [Action] NVARCHAR(20) NOT NULL,
        [ActorId] UNIQUEIDENTIFIER NOT NULL,
        [Comment] NVARCHAR(500),
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT [TimeWeekHistory_CreatedAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [TimeWeekHistory_pkey] PRIMARY KEY CLUSTERED ([Id])
    );
    CREATE NONCLUSTERED INDEX [TimeWeekHistory_EmployeeId_WeekStart_idx] ON [dbo].[TimeWeekHistory]([EmployeeId], [WeekStart]);
END;

IF NOT EXISTS (SELECT 1 FROM dbo.TimeSetting WHERE [Key] = N'require_week_validation')
    INSERT INTO dbo.TimeSetting ([Id], [Key], [Value], [Label])
    VALUES (NEWID(), N'require_week_validation', 0, N'Payer seulement les semaines validées (1 = oui)');

COMMIT TRAN;
PRINT N'Script (validation hebdomadaire) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO

-- ============================================================================
-- Sites de travail : minutes de trajet et de changement retirees de la presence
-- sur site (a l'arrivee et au depart) des employes non cadres. Aucun site n'est
-- cree : les saisir dans Temps de travail > Configuration > Sites, puis y
-- rattacher les employes. Rejouable.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRAN;

IF OBJECT_ID(N'dbo.TimeSite', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[TimeSite] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [Code] NVARCHAR(20) NOT NULL,
        [Name] NVARCHAR(100) NOT NULL,
        [DeductionMinutes] INT NOT NULL CONSTRAINT [TimeSite_DeductionMinutes_df] DEFAULT 0,
        CONSTRAINT [TimeSite_pkey] PRIMARY KEY CLUSTERED ([Id]),
        CONSTRAINT [TimeSite_Code_key] UNIQUE NONCLUSTERED ([Code]),
        CONSTRAINT [TimeSite_Name_key] UNIQUE NONCLUSTERED ([Name])
    );
END;

IF COL_LENGTH('dbo.Employee', 'TimeSiteId') IS NULL
    ALTER TABLE [dbo].[Employee] ADD [TimeSiteId] UNIQUEIDENTIFIER NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'Employee_TimeSiteId_idx' AND object_id = OBJECT_ID(N'dbo.Employee'))
    EXEC(N'CREATE NONCLUSTERED INDEX [Employee_TimeSiteId_idx] ON [dbo].[Employee]([TimeSiteId]);');

IF OBJECT_ID(N'dbo.Employee_TimeSiteId_fkey', N'F') IS NULL
    EXEC(N'ALTER TABLE [dbo].[Employee] ADD CONSTRAINT [Employee_TimeSiteId_fkey]
        FOREIGN KEY ([TimeSiteId]) REFERENCES [dbo].[TimeSite]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;');

COMMIT TRAN;
PRINT N'Script (sites de travail) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO

-- ============================================================================
-- Alerte heures supplementaires au manager et a la RH : une seule par employe et
-- par mois (table TimeOvertimeAlert). Seuil d'alerte et seuil legal mensuels a
-- 20 h, modifiables ensuite dans Temps de travail > Configuration > Reglages.
-- ============================================================================
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
BEGIN TRY
BEGIN TRAN;

IF OBJECT_ID(N'dbo.TimeOvertimeAlert', N'U') IS NULL
    CREATE TABLE [dbo].[TimeOvertimeAlert] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [EmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [Month] NVARCHAR(7) NOT NULL,
        [Hours] DECIMAL(6,2) NOT NULL,
        [Threshold] DECIMAL(6,2) NOT NULL,
        [TriggeredById] UNIQUEIDENTIFIER NOT NULL,
        [SentAt] DATETIME2 NOT NULL CONSTRAINT [TimeOvertimeAlert_SentAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [TimeOvertimeAlert_pkey] PRIMARY KEY CLUSTERED ([Id]),
        CONSTRAINT [TimeOvertimeAlert_EmployeeId_Month_key] UNIQUE NONCLUSTERED ([EmployeeId],[Month])
    );

UPDATE dbo.TimeSetting SET [Value] = 20 WHERE [Key] IN (N'overtime_alert_hours', N'overtime_legal_cap_hours');
IF NOT EXISTS (SELECT 1 FROM dbo.TimeSetting WHERE [Key] = N'overtime_alert_hours')
    INSERT INTO dbo.TimeSetting ([Id], [Key], [Value], [Label])
    VALUES (NEWID(), N'overtime_alert_hours', 20, N'Alerte heures sup. : seuil mensuel (heures)');
IF NOT EXISTS (SELECT 1 FROM dbo.TimeSetting WHERE [Key] = N'overtime_legal_cap_hours')
    INSERT INTO dbo.TimeSetting ([Id], [Key], [Value], [Label])
    VALUES (NEWID(), N'overtime_legal_cap_hours', 20, N'Plafond légal mensuel d''heures supplémentaires');

COMMIT TRAN;
PRINT N'Script (alerte heures supplementaires) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO
-- Calendrier propre a un employe. La contrainte unique sur Calendar.EmployeeCategoryId
-- n'accepte sous SQL Server qu'UNE ligne sans categorie : celle du calendrier global.
-- Tout calendrier d'employe etait donc refuse. L'unicite par categorie est desormais
-- verifiee par le backend, comme l'unicite par employe.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
GO
BEGIN TRY

BEGIN TRAN;

IF EXISTS (SELECT 1 FROM sys.key_constraints
           WHERE [name] = N'Calendar_EmployeeCategoryId_key' AND parent_object_id = OBJECT_ID(N'dbo.Calendar'))
    ALTER TABLE [dbo].[Calendar] DROP CONSTRAINT [Calendar_EmployeeCategoryId_key];
IF EXISTS (SELECT 1 FROM sys.indexes
           WHERE [name] = N'Calendar_EmployeeCategoryId_key' AND object_id = OBJECT_ID(N'dbo.Calendar'))
    DROP INDEX [Calendar_EmployeeCategoryId_key] ON [dbo].[Calendar];

IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE [name] = N'Calendar_EmployeeCategoryId_idx' AND object_id = OBJECT_ID(N'dbo.Calendar'))
    CREATE NONCLUSTERED INDEX [Calendar_EmployeeCategoryId_idx] ON [dbo].[Calendar]([EmployeeCategoryId]);

UPDATE dbo.TimeSetting SET [Label] = N'Retirer la pause quand les pointages la couvrent (1 = oui)'
WHERE [Key] = N'deduct_break';

COMMIT TRAN;
PRINT N'Script (calendriers par employe) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO
