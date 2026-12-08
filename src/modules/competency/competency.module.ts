import { Module } from '@nestjs/common';
import { NotificationModule } from '../notification/notification.module';
import { CompetencyController } from './competency.controller';
import { CompetencyService } from './competency.service';

// Module Competences et carrieres. Un seul droit, COMPETENCE_ACCES, ouvre tout
// le module (meme principe que le Recrutement et la Formation).
@Module({
  imports: [NotificationModule],
  controllers: [CompetencyController],
  providers: [CompetencyService],
})
export class CompetencyModule {}
