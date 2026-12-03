import { Logger } from '@nestjs/common';
import { ClientFile, readClientFile } from '../../config/client-file';

// Role de CETTE instance de l'application. Le meme code peut etre deploye deux
// fois sur la meme base de donnees (memes identifiants de connexion : meme
// DATABASE_URL, meme JWT_SECRET) :
//
//   full  (defaut)  une seule application qui fait tout, comme avant
//   core            application principale : conges, employes, structure. Le temps de
//                   travail (T&A) est cache ET ferme (404), meme pour un appel direct a l'API
//   ta              application Temps de travail : le temps de travail est actif, la
//                   structure, les employes et les conges sont VISIBLES mais en lecture seule
//                   (403 sur toute ecriture), et les taches des conges ne tournent pas
//
// Le role se lit dans `APP_ROLE` (.env) ou, a defaut, dans `appRole` de
// brand/client.json. Une valeur inconnue est ignoree (role full) avec un avertissement.
export type AppRole = 'full' | 'core' | 'ta';

const ROLES: readonly AppRole[] = ['full', 'core', 'ta'];
const logger = new Logger('AppRole');
let warned = false;

export function getAppRole(file: ClientFile = readClientFile(), env: NodeJS.ProcessEnv = process.env): AppRole {
  const raw = String(env.APP_ROLE ?? file.appRole ?? '').trim().toLowerCase();
  if (!raw) return 'full';
  if ((ROLES as readonly string[]).includes(raw)) return raw as AppRole;
  if (!warned) {
    warned = true;
    logger.warn(`Role d'application inconnu "${raw}" ignore (valeurs possibles : ${ROLES.join(', ')})`);
  }
  return 'full';
}

// Chemins (sans le prefixe /api) ou une instance `ta` accepte encore les ecritures :
// son propre module (temps de travail), la connexion et le mot de passe, les
// notifications de la personne connectee. Tout le reste appartient a l'application principale.
export const TA_WRITABLE_PREFIXES = ['/auth', '/time', '/notifications'];

export const APP_READ_ONLY_MESSAGE =
  "Cette application est en lecture seule pour cette donnée : faites la modification dans l'application principale.";
