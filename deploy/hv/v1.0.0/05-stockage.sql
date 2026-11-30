-- Stockage des fichiers configurable dans l'application (dossier du serveur OU
-- SharePoint), dans l'espace Parametres (engrenage de la barre noire > Stockage).
-- A executer APRES 01 a 04, avant de demarrer le nouveau backend. Rejouable sans
-- effet : chaque ajout est conditionnel. Une seule transaction. Aucune donnee
-- existante n'est modifiee.
--
-- Cree la table StorageSettings (une ligne au plus, identifiants chiffres par le
-- backend) et ajoute la colonne Attachment.StorageProvider.
--
-- Acces : reserve au compte administrateur de lancement (Employee.IsSystem). Ce
-- n'est PAS une permission : rien a accorder.
--
-- ATTENTION : les variables GRAPH_SHAREPOINT_* du .env ne sont PLUS lues. Tant que
-- l'administrateur n'a pas configure le stockage, aucun fichier ne peut etre envoye
-- (justificatifs, CV du portail de recrutement). Conserver le dossier "uploads" de
-- l'application : les fichiers qui y sont deja restent lisibles.
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
GO
BEGIN TRY

BEGIN TRAN;

IF OBJECT_ID(N'dbo.StorageSettings', N'U') IS NULL
BEGIN
    CREATE TABLE [dbo].[StorageSettings] (
        [Id] UNIQUEIDENTIFIER NOT NULL CONSTRAINT [StorageSettings_Id_df] DEFAULT NEWID(),
        [Provider] NVARCHAR(10) NOT NULL,
        [LocalPath] NVARCHAR(500) NULL,
        [GraphTenantIdEnc] NVARCHAR(1000) NULL,
        [GraphClientIdEnc] NVARCHAR(1000) NULL,
        [GraphClientSecretEnc] NVARCHAR(1000) NULL,
        [GraphSiteHost] NVARCHAR(200) NULL,
        [GraphSitePath] NVARCHAR(200) NULL,
        [GraphUploadPath] NVARCHAR(300) NULL,
        [ModifiedBy] UNIQUEIDENTIFIER NULL,
        [ModifiedAt] DATETIME2 NULL,
        CONSTRAINT [StorageSettings_pkey] PRIMARY KEY CLUSTERED ([Id])
    );
END;

IF COL_LENGTH('dbo.Attachment', 'StorageProvider') IS NULL
BEGIN
    ALTER TABLE [dbo].[Attachment] ADD [StorageProvider] NVARCHAR(10) NULL;
END;

COMMIT TRAN;
PRINT N'Script (stockage des fichiers) applique.';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRAN;
    THROW;
END CATCH;
GO
