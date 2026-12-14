import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { RequireModule } from '../../common/modules/require-module.decorator';
import { CurrentPermissions } from '../../common/decorators/current-permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AchievementDto, SaveEvaluationDto } from './competency.dto';
import { EvaluationService } from './evaluation.service';
import { ProfileService } from './profile.service';

// Cote collaborateur et manager, sans COMPETENCE_ACCES : chacun voit son
// profil et ses evaluations ; un manager voit et confirme ceux de son equipe
// (controle fait dans les services).
@RequireModule('competencies')
@Controller('competencies/my')
export class MySkillsController {
  constructor(
    private readonly profiles: ProfileService,
    private readonly evaluations: EvaluationService,
  ) {}

  @Get('profile')
  profile(@CurrentUser('employeeId') me: string) {
    return this.profiles.profile(me);
  }

  // Les competences qu'on peut citer dans une experience ou un diplome.
  @Get('competencies')
  competencies() {
    return this.profiles.activeCompetencies();
  }

  @Post('achievements')
  addAchievement(@Body() dto: AchievementDto, @CurrentUser('employeeId') me: string) {
    return this.profiles.addAchievement(me, dto);
  }

  @Patch('achievements/:id')
  updateAchievement(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AchievementDto,
    @CurrentUser('employeeId') me: string,
  ) {
    return this.profiles.updateAchievement(id, me, dto);
  }

  @Delete('achievements/:id')
  removeAchievement(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('employeeId') me: string) {
    return this.profiles.removeAchievement(id, me);
  }

  @Get('evaluations')
  myEvaluations(@CurrentUser('employeeId') me: string) {
    return this.evaluations.mine(me);
  }

  @Get('evaluations/:id')
  evaluation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('employeeId') me: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.evaluations.get(id, me, permissions);
  }

  @Put('evaluations/:id')
  saveSelf(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveEvaluationDto,
    @CurrentUser('employeeId') me: string,
  ) {
    return this.evaluations.saveSelf(id, me, dto);
  }

  @Put('evaluations/:id/confirm')
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveEvaluationDto,
    @CurrentUser('employeeId') me: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.evaluations.confirm(id, me, permissions, dto);
  }

  @Get('team')
  team(@CurrentUser('employeeId') me: string) {
    return this.profiles.team(me);
  }

  @Get('team/:employeeId/profile')
  teamProfile(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentUser('employeeId') me: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.profiles.profileFor(employeeId, me, permissions);
  }

  // Entretien professionnel : ouvre une revue du profil du collaborateur.
  @Post('team/:employeeId/review')
  review(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @CurrentUser('employeeId') me: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.evaluations.openReview(employeeId, me, permissions);
  }
}
