import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { NotificationModule } from '../notification/notification.module';
import { CompetencySubmissionService } from './competency-submission.service';
import { CompetencyController } from './competency.controller';
import { CompetencyService } from './competency.service';
import { RequirementController } from './requirement.controller';
import { RequirementService } from './requirement.service';
import { CampaignController, ProfileController } from './skills-hr.controller';
import { MySkillsController } from './my-skills.controller';
import { AttachmentModule } from '../attachment/attachment.module';
import { CampaignService } from './campaign.service';
import { EvaluationService } from './evaluation.service';
import { ProfileService } from './profile.service';

// Module Competences et carrieres. Un seul droit, COMPETENCE_ACCES, ouvre tout
// le module (meme principe que le Recrutement et la Formation).
@Module({
  imports: [NotificationModule, MailModule, AttachmentModule],
  controllers: [
    CompetencyController,
    RequirementController,
    MySkillsController,
    ProfileController,
    CampaignController,
  ],
  providers: [
    CompetencyService,
    CompetencySubmissionService,
    RequirementService,
    ProfileService,
    EvaluationService,
    CampaignService,
  ],
})
export class CompetencyModule {}
