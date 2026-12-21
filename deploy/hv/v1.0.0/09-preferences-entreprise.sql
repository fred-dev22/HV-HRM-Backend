-- Preferences communes a toute l'entreprise (devise, langue, nombres) : Parametres > Preferences.
-- A executer UNE SEULE FOIS sur la base existante, avant de demarrer le nouveau backend.
-- Rejouable sans effet : chaque ajout est conditionnel. Une transaction.
--
-- 1) Cinq colonnes sur CompanySettings, avec des valeurs d'origine qui ne changent rien
--    a l'affichage actuel (francais, 0 decimale, virgule decimale, espace des milliers).
--    La devise reste la colonne Currency existante. Le fuseau horaire (facultatif,
--    non defini = heure du serveur) devient une colonne NULL, remise a NULL.
-- 2) Droit CONFIG_PREFERENCES (Configurer les preferences de l'entreprise), donne aux
--    categories Admin RH et Directeur RH et aux comptes deja crees dans ces categories.
--    Les employes lisent ces preferences mais ne peuvent pas les modifier.

BEGIN TRY

BEGIN TRAN;

IF COL_LENGTH(N'dbo.CompanySettings', N'Language') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [Language] NVARCHAR(2) NOT NULL CONSTRAINT [CompanySettings_Language_df] DEFAULT N'fr';
IF COL_LENGTH(N'dbo.CompanySettings', N'CurrencyPosition') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [CurrencyPosition] NVARCHAR(6) NOT NULL CONSTRAINT [CompanySettings_CurrencyPosition_df] DEFAULT N'after';
IF COL_LENGTH(N'dbo.CompanySettings', N'DecimalPlaces') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [DecimalPlaces] INT NOT NULL CONSTRAINT [CompanySettings_DecimalPlaces_df] DEFAULT 0;
IF COL_LENGTH(N'dbo.CompanySettings', N'DecimalSeparator') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [DecimalSeparator] NVARCHAR(1) NOT NULL CONSTRAINT [CompanySettings_DecimalSeparator_df] DEFAULT N',';
IF COL_LENGTH(N'dbo.CompanySettings', N'ThousandsSeparator') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [ThousandsSeparator] NVARCHAR(1) NOT NULL CONSTRAINT [CompanySettings_ThousandsSeparator_df] DEFAULT N' ';

-- Fuseau horaire : reglage facultatif des preferences. NULL = non defini, l'application
-- suit l'heure du serveur sur lequel elle tourne. L'ancienne colonne (saisie a l'assistant de
-- configuration, valeur choisie sans y penser) devient facultative et est remise a NULL.
IF COL_LENGTH(N'dbo.CompanySettings', N'Timezone') IS NULL
    ALTER TABLE [dbo].[CompanySettings] ADD [Timezone] NVARCHAR(50) NULL;
ELSE
    ALTER TABLE [dbo].[CompanySettings] ALTER COLUMN [Timezone] NVARCHAR(50) NULL;
EXEC(N'UPDATE [dbo].[CompanySettings] SET [Timezone] = NULL');

INSERT INTO [dbo].[Permission] ([Id], [Code], [Label], [Module])
SELECT NEWID(), v.[Code], v.[Label], v.[Module]
FROM (VALUES
    (N'CONFIG_PREFERENCES', N'Configurer les préférences de l''entreprise (devise, langue, nombres)', N'Configuration')
) AS v([Code], [Label], [Module])
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[Permission] p WHERE p.[Code] = v.[Code]);

-- Auteur technique des lignes ajoutees : le compte administrateur systeme.
DECLARE @by UNIQUEIDENTIFIER = (SELECT TOP 1 [Id] FROM [dbo].[Employee] WHERE [IsSystem] = 1);
IF @by IS NULL THROW 50001, 'Compte administrateur systeme introuvable (Employee.IsSystem = 1).', 1;

INSERT INTO [dbo].[CategoryPermission] ([Id], [EmployeeCategoryId], [PermissionId], [CreatedBy])
SELECT NEWID(), c.[Id], p.[Id], @by
FROM [dbo].[EmployeeCategory] c
CROSS JOIN [dbo].[Permission] p
WHERE c.[Code] IN (N'ADMIN-RH', N'DIRECTEUR-RH')
  AND p.[Code] = N'CONFIG_PREFERENCES'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[CategoryPermission] cp WHERE cp.[EmployeeCategoryId] = c.[Id] AND cp.[PermissionId] = p.[Id]);

-- Comptes DEJA crees dans ces categories (leurs permissions sont une copie faite a la
-- creation du compte : elles ne suivent pas le modele).
INSERT INTO [dbo].[UserPermission] ([Id], [UserId], [PermissionId], [CreatedBy])
SELECT NEWID(), u.[Id], p.[Id], @by
FROM [dbo].[User] u
JOIN [dbo].[EmployeeCategory] c ON c.[Id] = u.[EmployeeCategoryId] AND c.[Code] IN (N'ADMIN-RH', N'DIRECTEUR-RH')
CROSS JOIN [dbo].[Permission] p
WHERE p.[Code] = N'CONFIG_PREFERENCES'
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
