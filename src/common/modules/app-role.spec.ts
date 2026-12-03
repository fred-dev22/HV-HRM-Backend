import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { getAppRole } from './app-role';
import { AppRoleGuard } from './app-role.guard';
import { getEnabledModules, isModuleEnabled } from './modules.config';

const NO_ENV = {} as NodeJS.ProcessEnv;

describe('role de l instance', () => {
  it('sans rien : application complete (full)', () => {
    expect(getAppRole({}, NO_ENV)).toBe('full');
    expect(getAppRole({ appRole: '  ' }, NO_ENV)).toBe('full');
  });

  it('lit appRole de brand/client.json, casse et espaces ignores', () => {
    expect(getAppRole({ appRole: ' Core ' }, NO_ENV)).toBe('core');
    expect(getAppRole({ appRole: 'TA' }, NO_ENV)).toBe('ta');
  });

  it('APP_ROLE du .env l emporte sur le fichier', () => {
    expect(getAppRole({ appRole: 'core' }, { APP_ROLE: 'ta' } as NodeJS.ProcessEnv)).toBe('ta');
  });

  it('une valeur inconnue retombe sur full', () => {
    expect(getAppRole({ appRole: 'banane' }, NO_ENV)).toBe('full');
  });
});

describe('role et modules', () => {
  const withRole = (role: string | undefined, fn: () => void) => {
    const before = process.env.APP_ROLE;
    if (role === undefined) delete process.env.APP_ROLE;
    else process.env.APP_ROLE = role;
    try {
      fn();
    } finally {
      if (before === undefined) delete process.env.APP_ROLE;
      else process.env.APP_ROLE = before;
    }
  };

  it('core ferme le temps de travail meme si la liste du client le contient', () => {
    withRole('core', () => {
      expect(getEnabledModules({ modules: ['time', 'training'] })).toEqual(['training']);
      expect(isModuleEnabled('time', { modules: ['time'] })).toBe(false);
    });
  });

  it('ta ouvre le temps de travail meme si la liste du client ne le contient pas', () => {
    withRole('ta', () => {
      expect(getEnabledModules({ modules: [] })).toEqual(['time']);
    });
  });

  it('full suit la liste du client', () => {
    withRole('full', () => {
      expect(getEnabledModules({ modules: ['time'] })).toEqual(['time']);
      expect(getEnabledModules({ modules: [] })).toEqual([]);
    });
  });
});

describe('garde de lecture seule (instance ta)', () => {
  const guard = new AppRoleGuard();
  const ctx = (method: string, path: string) =>
    ({ switchToHttp: () => ({ getRequest: () => ({ method, path }) }) }) as unknown as ExecutionContext;

  const withRole = (role: string, fn: () => void) => {
    const before = process.env.APP_ROLE;
    process.env.APP_ROLE = role;
    try {
      fn();
    } finally {
      if (before === undefined) delete process.env.APP_ROLE;
      else process.env.APP_ROLE = before;
    }
  };

  it('hors role ta, ne bloque rien', () => {
    withRole('core', () => expect(guard.canActivate(ctx('POST', '/api/employees'))).toBe(true));
    withRole('full', () => expect(guard.canActivate(ctx('DELETE', '/api/leave-requests/x'))).toBe(true));
  });

  it('ta : la lecture reste ouverte partout', () => {
    withRole('ta', () => {
      expect(guard.canActivate(ctx('GET', '/api/employees'))).toBe(true);
      expect(guard.canActivate(ctx('GET', '/api/calendars'))).toBe(true);
      expect(guard.canActivate(ctx('HEAD', '/api/holidays'))).toBe(true);
    });
  });

  it('ta : refuse (403) l ecriture sur la structure, les employes, les conges, les calendriers et les reglages', () => {
    withRole('ta', () => {
      for (const [method, path] of [
        ['POST', '/api/employees'],
        ['PATCH', '/api/employees/abc/validator-chain'],
        ['PUT', '/api/employees/abc/validator-chain'],
        ['POST', '/api/organization-units'],
        ['DELETE', '/api/organization-units/abc'],
        ['POST', '/api/leave-requests'],
        ['PATCH', '/api/leave-requests/abc/approve'],
        ['POST', '/api/leave-types'],
        ['PATCH', '/api/calendars/abc'],
        ['POST', '/api/holidays'],
        ['PUT', '/api/mail-settings'],
        ['POST', '/api/leave-transactions/generate'],
      ] as const) {
        expect(() => guard.canActivate(ctx(method, path))).toThrow(ForbiddenException);
      }
    });
  });

  it('ta : le message dit ou faire la modification', () => {
    withRole('ta', () => {
      try {
        guard.canActivate(ctx('POST', '/api/employees'));
        throw new Error('devait refuser');
      } catch (e) {
        expect((e as ForbiddenException).getResponse()).toMatchObject({ code: 'APP_READ_ONLY', message: expect.stringContaining('application principale') });
      }
    });
  });

  it('ta : le temps de travail, la connexion et les notifications restent ecrivables', () => {
    withRole('ta', () => {
      expect(guard.canActivate(ctx('POST', '/api/time/entries'))).toBe(true);
      expect(guard.canActivate(ctx('PUT', '/api/time/weeks/abc'))).toBe(true);
      expect(guard.canActivate(ctx('POST', '/api/auth/login'))).toBe(true);
      expect(guard.canActivate(ctx('PATCH', '/api/notifications/abc/read'))).toBe(true);
    });
  });

  it('ta : un prefixe voisin n est pas confondu (timesheets-export n est pas /time)', () => {
    withRole('ta', () => {
      expect(() => guard.canActivate(ctx('POST', '/api/timeline'))).toThrow(ForbiddenException);
      expect(() => guard.canActivate(ctx('POST', '/api/authors'))).toThrow(ForbiddenException);
    });
  });
});
