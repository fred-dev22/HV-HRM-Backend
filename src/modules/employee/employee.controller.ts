import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { parseListQuery } from '../../common/utils/list-query.util';
import { EmployeeService } from './employee.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { AssignDirectValidatorDto } from './dto/assign-direct-validator.dto';
import { SetValidatorChainDto } from './dto/set-validator-chain.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { CurrentPermissions } from '../../common/decorators/current-permissions.decorator';
import { BulkImportDto } from '../../common/dto/bulk-import.dto';

@Controller('employees')
export class EmployeeController {
  constructor(private readonly service: EmployeeService) {}

  @Post()
  @RequirePermission('EMPLOYE_CREER')
  create(@Body() dto: CreateEmployeeDto, @CurrentUser('employeeId') employeeId: string) {
    return this.service.create(dto, employeeId);
  }

  // Doit rester avant ':id' — sinon Nest matcherait POST /employees/bulk.
  @Post('bulk')
  @RequirePermission('EMPLOYE_CREER')
  bulkCreate(@Body() dto: BulkImportDto, @CurrentUser('employeeId') employeeId: string) {
    return this.service.bulkCreate(dto.items, employeeId);
  }

  // Assignation du validateur direct — utilise par l'import CSV en masse
  // (Configuration, voir AssignDirectValidatorDto). Delegue a update() (meme
  // permission, meme logique/audit) plutot qu'une methode dediee — un DTO
  // separe existe seulement parce que le wizard d'import generique appelle
  // toujours un POST une fois par ligne, jamais un PATCH parametre par id.
  @Post('assign-direct-validator')
  @RequirePermission('EMPLOYE_MODIFIER')
  assignDirectValidator(
    @Body() dto: AssignDirectValidatorDto,
    @CurrentUser('employeeId') employeeId: string,
  ) {
    return this.service.update(
      dto.EmployeeId,
      { DirectValidatorId: dto.DirectValidatorId },
      employeeId,
    );
  }

  // Chaines de validation de tous les employes (ou d'une entite), pour l'ecran des
  // pools : { idEmploye: [N+1, N+2...] }, seuls ceux qui ont au moins un validateur.
  // Doit rester avant ':id'.
  @Get('validator-chains')
  @RequirePermission('EMPLOYE_VOIR_TOUT')
  getValidatorChains(@Query('entity') entity?: string) {
    return this.service.getValidatorChains(entity);
  }

  // Chaine de validation des conges portee par la fiche (N+1 a N+4).
  @Get(':id/validator-chain')
  @RequirePermission('EMPLOYE_VOIR_TOUT')
  getValidatorChain(@Param('id') id: string) {
    return this.service.getValidatorChain(id);
  }

  @Put(':id/validator-chain')
  @RequirePermission('EMPLOYE_MODIFIER')
  setValidatorChain(
    @Param('id') id: string,
    @Body() dto: SetValidatorChainDto,
    @CurrentUser('employeeId') employeeId: string,
  ) {
    return this.service.setValidatorChain(id, dto.ValidatorIds, employeeId);
  }

  // Liste paginee, filtree et triee cote serveur (ecran Employes).
  @Get('page')
  @RequirePermission('EMPLOYE_VOIR_TOUT')
  findPage(
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
    @Query('search') search?: string,
    @Query('sort') sort?: string,
    @Query('dir') dir?: string,
    @Query('status') status?: string,
    @Query('entity') entity?: string,
    @Query('category') category?: string,
    @Query('contract') contract?: string,
  ) {
    return this.service.findPage(parseListQuery({ page, pageSize, search, sort, dir }), { status, entity, category, contract });
  }

  @Get()
  @RequirePermission('EMPLOYE_VOIR_TOUT')
  findAll() {
    return this.service.findAll();
  }

  // Doivent être déclarées avant ':id' — sinon Nest matcherait GET
  // /employees/team ou /employees/next-number comme findOne('team'/...).
  @Get('team')
  @RequirePermission('EMPLOYE_VOIR_EQUIPE')
  findTeam(@CurrentUser('employeeId') employeeId: string) {
    return this.service.findTeam(employeeId);
  }

  // Collaborateurs du manager (entites dirigees + validateur direct) : onglet
  // "Mes collaborateurs". Meme permission que "Membres".
  @Get('collaborators')
  @RequirePermission('EMPLOYE_VOIR_EQUIPE')
  findCollaborators(@CurrentUser('employeeId') employeeId: string) {
    return this.service.findCollaborators(employeeId);
  }

  // Pas de @RequirePermission ici, volontairement — voir doc de
  // findDirectory() : accessible à tout compte authentifié.
  @Get('directory')
  findDirectory() {
    return this.service.findDirectory();
  }

  @Get('next-number')
  @RequirePermission('EMPLOYE_CREER')
  async nextNumber() {
    return { EmployeeNumber: await this.service.generateEmployeeNumber() };
  }

  @Get(':id')
  findOne(
    @Param('id') id: string,
    @CurrentUser('employeeId') requesterEmployeeId: string,
    @CurrentPermissions() permissions: Set<string>,
  ) {
    return this.service.findOneForRequester(id, requesterEmployeeId, permissions);
  }

  @Patch(':id')
  @RequirePermission('EMPLOYE_MODIFIER')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateEmployeeDto,
    @CurrentUser('employeeId') employeeId: string,
  ) {
    return this.service.update(id, dto, employeeId);
  }

  @Delete(':id')
  @RequirePermission('EMPLOYE_DESACTIVER')
  remove(@Param('id') id: string, @CurrentUser('employeeId') requesterId: string) {
    return this.service.remove(id, requesterId);
  }

  // Suppression definitive (Lot I) — distincte de DELETE /:id ci-dessus (qui
  // desactive). Route separee : DELETE /:id est deja pris par la
  // desactivation et ne doit pas changer de sens pour ne pas casser
  // l'existant.
  @Delete(':id/permanent')
  @RequirePermission('EMPLOYE_SUPPRIMER')
  softDelete(@Param('id') id: string, @CurrentUser('employeeId') employeeId: string) {
    return this.service.softDelete(id, employeeId);
  }
}
