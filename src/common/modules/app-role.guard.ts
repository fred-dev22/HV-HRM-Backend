import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { APP_READ_ONLY_MESSAGE, getAppRole, TA_WRITABLE_PREFIXES } from './app-role';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Garde global. Sur une instance `ta`, refuse (403) toute ecriture hors du temps de
// travail : la structure, les employes, les conges, les roles et les reglages se
// modifient dans l'application principale, qui partage la meme base. Comme
// ModuleGuard, il ne depend ni du jeton ni des permissions, et un appel direct a
// l'API est refuse comme un clic dans l'interface.
@Injectable()
export class AppRoleGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (getAppRole() !== 'ta') return true;

    const req = context.switchToHttp().getRequest<{ method?: string; path?: string; url?: string }>();
    if (SAFE_METHODS.has((req.method ?? 'GET').toUpperCase())) return true;

    // Chemin sans le prefixe /api ni la requete (?a=b).
    const path = (req.path ?? req.url ?? '').split('?')[0]!.replace(/^\/api(?=\/|$)/, '');
    const allowed = TA_WRITABLE_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
    if (allowed) return true;

    throw new ForbiddenException({ statusCode: 403, message: APP_READ_ONLY_MESSAGE, error: 'Forbidden', code: 'APP_READ_ONLY' });
  }
}
