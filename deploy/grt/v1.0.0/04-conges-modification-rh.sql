-- Modification et annulation d'un conge deja valide par les RH (US 13620).
-- A executer UNE SEULE FOIS sur la base existante, avant de demarrer le nouveau
-- backend. Rejouable sans effet : chaque ajout est conditionnel. Une transaction.
--
-- 1) Table LeaveRequestHistory : historique de toutes les modifications faites par
--    les RH sur une demande (annulation, raccourcissement, modification, revalidation).
-- 2) Table LeaveChangeRequest : demandes de modification ou d'annulation faites par
--    l'employe aux RH.
-- 3) Droit CONGE_MODIFIER_VALIDE (Modifier ou annuler un conge deja valide), donne aux
--    categories Admin RH et Directeur RH et aux comptes deja crees dans ces categories.
--
-- Le statut "Consomme" n'a pas besoin de migration : la colonne LeaveRequest.Status
-- est du texte. Le backend passe les conges approuves dont la derniere journee est
-- passee en "Consomme" au demarrage puis chaque nuit.

BEGIN TRY

BEGIN TRAN;

-- 1) Historique des modifications
IF OBJECT_ID(N'dbo.LeaveRequestHistory', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LeaveRequestHistory] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [LeaveRequestId] UNIQUEIDENTIFIER NOT NULL,
        [Action] NVARCHAR(20) NOT NULL,
        [Reason] NVARCHAR(500) NOT NULL,
        [Before] NVARCHAR(1000),
        [After] NVARCHAR(1000),
        [DaysRestored] DECIMAL(5,2) NOT NULL CONSTRAINT [LeaveRequestHistory_DaysRestored_df] DEFAULT 0,
        [ActorId] UNIQUEIDENTIFIER NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT [LeaveRequestHistory_CreatedAt_df] DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT [LeaveRequestHistory_pkey] PRIMARY KEY CLUSTERED ([Id])
    );
    CREATE NONCLUSTERED INDEX [LeaveRequestHistory_LeaveRequestId_idx] ON [dbo].[LeaveRequestHistory]([LeaveRequestId]);
    ALTER TABLE [dbo].[LeaveRequestHistory] ADD CONSTRAINT [LeaveRequestHistory_LeaveRequestId_fkey] FOREIGN KEY ([LeaveRequestId]) REFERENCES [dbo].[LeaveRequest]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
    ALTER TABLE [dbo].[LeaveRequestHistory] ADD CONSTRAINT [LeaveRequestHistory_ActorId_fkey] FOREIGN KEY ([ActorId]) REFERENCES [dbo].[Employee]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
END;

-- 2) Demandes de l'employe aux RH
IF OBJECT_ID(N'dbo.LeaveChangeRequest', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[LeaveChangeRequest] (
        [Id] UNIQUEIDENTIFIER NOT NULL,
        [LeaveRequestId] UNIQUEIDENTIFIER NOT NULL,
        [Kind] NVARCHAR(10) NOT NULL,
        [Message] NVARCHAR(500) NOT NULL,
        [Status] NVARCHAR(10) NOT NULL CONSTRAINT [LeaveChangeRequest_Status_df] DEFAULT 'Pending',
        [RequestedBy] UNIQUEIDENTIFIER NOT NULL,
        [CreatedAt] DATETIME2 NOT NULL CONSTRAINT [LeaveChangeRequest_CreatedAt_df] DEFAULT CURRENT_TIMESTAMP,
        [ResolvedBy] UNIQUEIDENTIFIER,
        [ResolvedAt] DATETIME2,
        [ResolutionNote] NVARCHAR(500),
        CONSTRAINT [LeaveChangeRequest_pkey] PRIMARY KEY CLUSTERED ([Id])
    );
    CREATE NONCLUSTERED INDEX [LeaveChangeRequest_LeaveRequestId_idx] ON [dbo].[LeaveChangeRequest]([LeaveRequestId]);
    CREATE NONCLUSTERED INDEX [LeaveChangeRequest_Status_idx] ON [dbo].[LeaveChangeRequest]([Status]);
    ALTER TABLE [dbo].[LeaveChangeRequest] ADD CONSTRAINT [LeaveChangeRequest_LeaveRequestId_fkey] FOREIGN KEY ([LeaveRequestId]) REFERENCES [dbo].[LeaveRequest]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
    ALTER TABLE [dbo].[LeaveChangeRequest] ADD CONSTRAINT [LeaveChangeRequest_RequestedBy_fkey] FOREIGN KEY ([RequestedBy]) REFERENCES [dbo].[Employee]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
    ALTER TABLE [dbo].[LeaveChangeRequest] ADD CONSTRAINT [LeaveChangeRequest_ResolvedBy_fkey] FOREIGN KEY ([ResolvedBy]) REFERENCES [dbo].[Employee]([Id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
END;

-- 3a) Catalogue des permissions
INSERT INTO [dbo].[Permission] ([Id], [Code], [Label], [Module])
SELECT NEWID(), v.[Code], v.[Label], v.[Module]
FROM (VALUES
    (N'CONGE_MODIFIER_VALIDE', N'Modifier ou annuler un congé déjà validé', N'Congés')
) AS v([Code], [Label], [Module])
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[Permission] p WHERE p.[Code] = v.[Code]);

-- Auteur technique des lignes ajoutees : le compte administrateur systeme.
DECLARE @by UNIQUEIDENTIFIER = (SELECT TOP 1 [Id] FROM [dbo].[Employee] WHERE [IsSystem] = 1);
IF @by IS NULL THROW 50001, 'Compte administrateur systeme introuvable (Employee.IsSystem = 1).', 1;

-- 3b) Modele des categories Admin RH et Directeur RH
INSERT INTO [dbo].[CategoryPermission] ([Id], [EmployeeCategoryId], [PermissionId], [CreatedBy])
SELECT NEWID(), c.[Id], p.[Id], @by
FROM [dbo].[EmployeeCategory] c
CROSS JOIN [dbo].[Permission] p
WHERE c.[Code] IN (N'ADMIN-RH', N'DIRECTEUR-RH')
  AND p.[Code] = N'CONGE_MODIFIER_VALIDE'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[CategoryPermission] cp WHERE cp.[EmployeeCategoryId] = c.[Id] AND cp.[PermissionId] = p.[Id]);

-- 3c) Comptes DEJA crees dans ces categories (leurs permissions sont une copie
--     faite a la creation du compte : elles ne suivent pas le modele).
INSERT INTO [dbo].[UserPermission] ([Id], [UserId], [PermissionId], [CreatedBy])
SELECT NEWID(), u.[Id], p.[Id], @by
FROM [dbo].[User] u
JOIN [dbo].[EmployeeCategory] c ON c.[Id] = u.[EmployeeCategoryId] AND c.[Code] IN (N'ADMIN-RH', N'DIRECTEUR-RH')
CROSS JOIN [dbo].[Permission] p
WHERE p.[Code] = N'CONGE_MODIFIER_VALIDE'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[UserPermission] up WHERE up.[UserId] = u.[Id] AND up.[PermissionId] = p.[Id]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
GO
