import { Body, Controller, Get, Param, ParseEnumPipe, ParseUUIDPipe, Put } from '@nestjs/common';
import { RequireModule } from '../../common/modules/require-module.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SaveRequirementsDto } from './competency.dto';
import { RequirementService } from './requirement.service';
import type { TargetType } from './requirement.service';

const TARGETS = { job: 'job', position: 'position' } as const;

@RequireModule('competencies')
@Controller('competencies/requirements')
@RequirePermission('COMPETENCE_ACCES')
export class RequirementController {
  constructor(private readonly service: RequirementService) {}

  @Get()
  overview() {
    return this.service.overview();
  }

  @Get(':type/:id')
  get(
    @Param('type', new ParseEnumPipe(TARGETS)) type: TargetType,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.get(type, id);
  }

  @Put(':type/:id')
  save(
    @Param('type', new ParseEnumPipe(TARGETS)) type: TargetType,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveRequirementsDto,
    @CurrentUser('employeeId') employeeId: string,
  ) {
    return this.service.save(type, id, dto, employeeId);
  }
}
