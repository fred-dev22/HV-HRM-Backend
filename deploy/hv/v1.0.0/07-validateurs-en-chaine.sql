-- Chaine de validateurs de conge par employe (reunion du 01/12/2026). Pour une entite en
-- mode "Validateur direct", la fiche de l'employe porte jusqu'a quatre niveaux : le N+1
-- reste dans Employee.DirectValidatorId, les niveaux N+2 a N+4 vont dans cette nouvelle
-- table. A executer APRES 01 a 06, une seule fois, avant de demarrer le backend.
-- Rejouable sans effet : chaque ajout est conditionnel. Une seule transaction.
--
-- Aucune donnee a reprendre (hors retrait du compte systeme des validateurs, voir la fin) : un employe qui n'avait qu'un validateur direct garde sa
-- chaine d'un niveau, et ses demandes continuent de passer par ce seul validateur.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
GO
BEGIN TRY

BEGIN TRAN;

IF OBJECT_ID(N'dbo.EmployeeValidatorLevel', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[EmployeeValidatorLevel] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [EmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [StepOrder] INT NOT NULL,
        [ValidatorEmployeeId] UNIQUEIDENTIFIER NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT [EmployeeValidatorLevel_CreatedAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [EmployeeValidatorLevel_pkey] PRIMARY KEY CLUSTERED ([Id]),
        CONSTRAINT [EmployeeValidatorLevel_EmployeeId_StepOrder_key] UNIQUE NONCLUSTERED ([EmployeeId], [StepOrder])
    );
END;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE [name] = N'EmployeeValidatorLevel_ValidatorEmployeeId_idx' AND object_id = OBJECT_ID(N'dbo.EmployeeValidatorLevel'))
    CREATE NONCLUSTERED INDEX [EmployeeValidatorLevel_ValidatorEmployeeId_idx] ON [dbo].[EmployeeValidatorLevel]([ValidatorEmployeeId]);

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE [name] = N'EmployeeValidatorLevel_EmployeeId_fkey')
    ALTER TABLE [dbo].[EmployeeValidatorLevel] ADD CONSTRAINT [EmployeeValidatorLevel_EmployeeId_fkey] FOREIGN KEY ([EmployeeId]) REFERENCES [dbo].[Employee]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE [name] = N'EmployeeValidatorLevel_ValidatorEmployeeId_fkey')
    ALTER TABLE [dbo].[EmployeeValidatorLevel] ADD CONSTRAINT [EmployeeValidatorLevel_ValidatorEmployeeId_fkey] FOREIGN KEY ([ValidatorEmployeeId]) REFERENCES [dbo].[Employee]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Le compte systeme (administrateur d'amorcage) n'est validateur de personne : on le retire des
-- fiches ou il avait ete choisi (validateur direct, intérimaire, niveaux N+2 a N+4). Les employes
-- concernes n'ont plus de validateur : leurs demandes sont bloquees tant qu'on ne leur en choisit pas.
UPDATE e SET e.[DirectValidatorId] = NULL
FROM [dbo].[Employee] e JOIN [dbo].[Employee] s ON s.[Id] = e.[DirectValidatorId]
WHERE s.[IsSystem] = 1;

UPDATE e SET e.[ValidatorInterimId] = NULL
FROM [dbo].[Employee] e JOIN [dbo].[Employee] s ON s.[Id] = e.[ValidatorInterimId]
WHERE s.[IsSystem] = 1;

DELETE l
FROM [dbo].[EmployeeValidatorLevel] l JOIN [dbo].[Employee] s ON s.[Id] = l.[ValidatorEmployeeId]
WHERE s.[IsSystem] = 1;

COMMIT TRAN;
PRINT N'Script (chaine de validateurs par employe) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO
