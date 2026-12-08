import { Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { RequireModule } from '../../common/modules/require-module.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SessionService } from './session/session.service';
import { EnrollmentService } from './enrollment/enrollment.service';

// Cote employe/manager du module Formation : voir les formations lancees
// (sessions planifiees) et demander a y participer. Volontairement sans
// FORMATION_ACCES (reserve a la RH) : seules des informations non sensibles
// sont exposees, et une demande reste soumise a l'approbation de la RH.
@RequireModule('training')
@Controller('training/my')
export class MyTrainingController {
  constructor(
    private readonly sessions: SessionService,
    private readonly enrollments: EnrollmentService,
  ) {}

  @Get('sessions')
  upcoming(@CurrentUser('employeeId') employeeId: string) {
    return this.sessions.findUpcomingForEmployee(employeeId);
  }

  @Post('sessions/:id/request')
  request(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('employeeId') employeeId: string) {
    return this.enrollments.create({ sessionId: id, employeeId }, employeeId);
  }
}
