import { existsSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';

// Identite du client : un petit fichier JSON, `brand/client.json`, range a cote du
// logo dans le dossier `brand/` du repertoire de travail du serveur (comme le
// `.env`). Le `.env` ne contient plus que l'infrastructure et les secrets ;
// l'apparence et les modules vivent ici, sans aucun secret.
//
//   {
//     "name": "HV",                      nom du client
//     "short": "HV",                     forme courte (defaut : name)
//     "productName": "Congélo",          texte du bandeau noir en haut de l'application
//                                        (defaut : "Productive 247 HRM", le nom du produit)
//     "color": "#ef463b",                couleur principale
//     "accent": "#7a1f1f",               couleur d'accent / alerte
//     "background": "#fdeae8",           fond des pages (optionnel)
//     "tint": "#fdeae8",                 surfaces claires : tableaux, selections (optionnel)
//     "logo": "logo.png",                fichier du logo, dans ce dossier (optionnel)
//     "loginLogo": "login-logo.webp",    logo des pages d'acces (connexion...), souvent avec le nom de la marque
//                                        (optionnel ; absent = le logo)
//     "theme": "congelo",                theme de couleurs predefini du frontend (optionnel ; absent = couleurs
//                                        derivees de color / accent / background / tint)
//     "favicon": "favicon.png",          icone de l'onglet du navigateur : image CARREE, 180x180 ou plus
//                                        (optionnel ; absent = le logo, a eviter s'il est tout en largeur)
//     "supportEmail": "rh@hv.com",       contact affiche (optionnel)
//     "modules": ["recruitment", "training"],   modules optionnels actifs
//     "jobDistributionUi": false         diffusion multi-plateformes des offres (optionnel)
//     "appRole": "core"                  role de l'instance : "core" (temps de travail cache et ferme),
//                                        "ta" (temps de travail seul, reste en lecture seule), absent = "full".
//                                        La variable APP_ROLE du .env l'emporte. Voir common/modules/app-role.ts
//   }
//
// Fichier absent ou illisible = application generique ("HRM", sans logo, aucun
// module optionnel). Le fichier est relu des que sa date change : modifier une
// couleur ou un module ne demande aucun redemarrage.

export interface ClientFile {
  name?: string;
  short?: string;
  productName?: string;
  color?: string;
  accent?: string;
  background?: string;
  tint?: string;
  logo?: string;
  favicon?: string;
  loginLogo?: string;
  theme?: string;
  supportEmail?: string;
  modules?: string[];
  jobDistributionUi?: boolean;
  appRole?: string;
}

const logger = new Logger('Brand');
let dirOverride: string | null = null;
let cache: { key: string; file: ClientFile } | null = null;

// Pour les tests uniquement : pointer vers un dossier temporaire.
export function setBrandDirForTests(dir: string | null): void {
  dirOverride = dir;
  cache = null;
}

export function brandDir(): string {
  // BRAND_DIR (.env) : dossier de marque propre a un deploiement (ex. l'application Temps de travail,
  // qui n'a pas la marque du client).
  const fromEnv = process.env.BRAND_DIR?.trim();
  return dirOverride ?? (fromEnv ? fromEnv : join(process.cwd(), 'brand'));
}

export function readClientFile(dir: string = brandDir()): ClientFile {
  const path = join(dir, 'client.json');
  if (!existsSync(path)) return {};
  const key = `${path}:${statSync(path).mtimeMs}`;
  if (cache && cache.key === key) return cache.file;
  let file: ClientFile = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) file = parsed as ClientFile;
    else logger.warn(`${path} : un objet JSON est attendu, application generique utilisee`);
  } catch (err) {
    logger.warn(`${path} illisible (${(err as Error).message}) : application generique utilisee`);
  }
  cache = { key, file };
  return file;
}
