import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { RequireModule } from '../../common/modules/require-module.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CampaignDto } from './competency.dto';
import { CampaignService } from './campaign.service';
import { ProfileService } from './profile.service';

@RequireModule('competencies')
@Controller('competencies/profiles')
@RequirePermission('COMPETENCE_ACCES')
export class ProfileController {
  constructor(private readonly profiles: ProfileService) {}

  @Get()
  list() {
    return this.profiles.everyone();
  }
}

@RequireModule('competencies')
@Controller('competencies/campaigns')
@RequirePermission('COMPETENCE_ACCES')
export class CampaignController {
  constructor(private readonly campaigns: CampaignService) {}

  @Get()
  list() {
    return this.campaigns.list();
  }

  // Valeurs proposees a la creation d'une campagne.
  @Get('scopes')
  scopes() {
    return this.campaigns.scopes();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.get(id);
  }

  @Post()
  create(@Body() dto: CampaignDto, @CurrentUser('employeeId') me: string) {
    return this.campaigns.create(dto, me);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CampaignDto) {
    return this.campaigns.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.remove(id);
  }

  @Post(':id/launch')
  launch(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.launch(id);
  }

  @Post(':id/remind')
  remind(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.remind(id);
  }

  @Post(':id/close')
  close(@Param('id', ParseUUIDPipe) id: string) {
    return this.campaigns.close(id);
  }
}
