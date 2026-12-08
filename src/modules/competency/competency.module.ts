import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationModule } from '../notification/notification.module';
import { CompetencySubmissionService } from './competency-submission.service';
import { CompetencyController } from './competency.controller';
import { CompetencyService } from './competency.service';
import { RequirementController } from './requirement.controller';
import { RequirementService } from './requirement.service';

// Module Competences et carrieres. Un seul droit, COMPETENCE_ACCES, ouvre tout
// le module (meme principe que le Recrutement et la Formation).
@Module({
  imports: [NotificationModule, MailModule],
  controllers: [CompetencyController, RequirementController],
  providers: [CompetencyService, CompetencySubmissionService, RequirementService],
})
export class CompetencyModule {}
