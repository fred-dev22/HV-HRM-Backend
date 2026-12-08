import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentPermissions } from '../../common/decorators/current-permissions.decorator';
import { RequireModule } from '../../common/modules/require-module.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CompetencyService } from './competency.service';
import { CompetencySubmissionService } from './competency-submission.service';
import { CreateCompetencyDto, DecideSubmissionDto, UpdateCompetencyDto } from './competency.dto';

const VALIDATE = 'COMPETENCE_VALIDER';

@RequireModule('competencies')
@Controller('competencies')
@RequirePermission('COMPETENCE_ACCES')
export class CompetencyController {
  constructor(
    private readonly service: CompetencyService,
    private readonly submissions: CompetencySubmissionService,
  ) {}

  @Get()
  findAll() {
    return this.service.findAll();
  }

  @Get('submission')
  pendingSubmission(
    @CurrentUser('employeeId') employeeId: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.submissions.pending(employeeId, permissions.has(VALIDATE));
  }

  @Post('submission')
  submit(@CurrentUser('employeeId') employeeId: string) {
    return this.submissions.submit(employeeId);
  }

  @Post('submission/:id/decision')
  @RequirePermission(VALIDATE)
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideSubmissionDto,
    @CurrentUser('employeeId') employeeId: string,
  ) {
    return this.submissions.decide(id, dto, employeeId);
  }

  @Delete('submission/:id')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('employeeId') employeeId: string) {
    return this.submissions.cancel(id, employeeId);
  }

  @Post()
  create(@Body() dto: CreateCompetencyDto, @CurrentUser('employeeId') employeeId: string) {
    return this.service.create(dto, employeeId);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCompetencyDto,
    @CurrentUser('employeeId') employeeId: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.service.update(id, dto, employeeId, permissions.has(VALIDATE));
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentPermissions() permissions: Set<string>) {
    return this.service.remove(id, permissions.has(VALIDATE));
  }
}
