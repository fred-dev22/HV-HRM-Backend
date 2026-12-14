import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { LeaveRequestService } from './leave-request.service';

// Delai avant la verification de demarrage : laisse la base finir de s'initialiser.
const STARTUP_CHECK_DELAY_MS = 30_000;

// Passe en "Consommé" les congés approuvés dont la fin est passée. Même principe
// que la génération des acquisitions : sur IIS le processus Node s'endort, donc
// la vérification tourne chaque nuit ET au démarrage, et elle rattrape tout ce
// qui est échu (pas seulement la veille). Sans effet si rien n'est à faire.
@Injectable()
export class LeaveConsumptionSchedulerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LeaveConsumptionSchedulerService.name);
  private running = false;

  constructor(private readonly leaveRequestService: LeaveRequestService) {}

  onApplicationBootstrap() {
    const timer = setTimeout(() => {
      this.handleCheck().catch(() => undefined);
    }, STARTUP_CHECK_DELAY_MS);
    timer.unref();
  }

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async handleCheck() {
    if (this.running) return;
    this.running = true;
    try {
      const count = await this.leaveRequestService.consumeEnded();
      if (count > 0) this.logger.log(`${count} congé(s) passé(s) au statut Consommé`);
    } catch (err) {
      this.logger.error(
        'Passage automatique des congés en Consommé interrompu',
        err instanceof Error ? err.stack : String(err),
      );
    } finally {
      this.running = false;
    }
  }
}
