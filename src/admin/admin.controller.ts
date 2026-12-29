import {
  Controller,
  Post,
  Get,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateBillingDto } from './dto/update-billing.dto';
import { HardDeleteCompanyDto } from './dto/hard-delete-company.dto';
import { CompanyPurgeService } from './company-purge.service';
import { UserPurgeService } from './user-purge.service';
import { HardDeleteUserDto } from './dto/hard-delete-user.dto';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtGuard, RolesGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private adminService: AdminService,
    private purge: CompanyPurgeService,
    private userPurge: UserPurgeService,
  ) {}

  @Roles('ADMIN')
  @Post('companies')
  createCompany(@Body() dto: CreateCompanyDto) {
    return this.adminService.createCompany(dto);
  }

  @Roles('ADMIN')
  @Get('companies')
  findAllCompanies(@GetUser('id') adminId: string) {
    return this.adminService.findAllCompanies(adminId);
  }

  @Roles('ADMIN')
  @Get('stats')
  getStats(@GetUser('id') adminId: string) {
    return this.adminService.getStats(adminId);
  }

  @Roles('ADMIN')
  @Get('login-issues')
  getLoginIssues(
    @Query('days') days?: string,
    @Query('companyId') companyId?: string,
  ) {
    return this.adminService.getLoginIssues({
      days: days ? Number(days) || undefined : undefined,
      companyId: companyId || undefined,
    });
  }

  @Roles('ADMIN')
  @Get('companies/:id/usage')
  getCompanyUsage(@Param('id') id: string, @Query('days') days?: string) {
    return this.adminService.getCompanyUsage(
      id,
      days ? Number(days) || 30 : 30,
    );
  }

  @Roles('ADMIN')
  @Get('companies/:id/trucks')
  getCompanyTrucks(
    @Param('id') id: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.adminService.getCompanyTrucks(id, from, to);
  }

  @Roles('ADMIN')
  @Get('billing')
  getBilling(@Query('month') month: string, @GetUser('id') adminId: string) {
    return this.adminService.getBilling(month, adminId);
  }

  /** Monthly AI report: requests, AI trips, tokens, cost and price (USD). */
  @Roles('ADMIN')
  @Get('ai-usage')
  getAiUsage(@Query('month') month: string) {
    return this.adminService.getAiUsage(month);
  }

  @Roles('ADMIN')
  @Patch('companies/:id/billing')
  updateBilling(@Param('id') id: string, @Body() dto: UpdateBillingDto) {
    return this.adminService.updateBilling(id, dto);
  }

  @Roles('ADMIN')
  @Get('online-users')
  getOnlineUsers(@GetUser('id') adminId: string) {
    return this.adminService.getOnlineUsers(adminId);
  }

  @Roles('ADMIN')
  @Get('companies/:id')
  findCompanyById(@Param('id') id: string, @GetUser('id') adminId: string) {
    return this.adminService.findCompanyById(id, adminId);
  }

  @Roles('ADMIN')
  @Patch('companies/:id/deactivate')
  deactivateCompany(@Param('id') id: string) {
    return this.adminService.deactivateCompany(id);
  }

  @Roles('ADMIN')
  @Patch('companies/:id/activate')
  reactivateCompany(@Param('id') id: string) {
    return this.adminService.reactivateCompany(id);
  }

  @Roles('ADMIN')
  @Post('companies/:id/resend-invite')
  resendInvite(@Param('id') id: string, @Body('email') email: string) {
    return this.adminService.resendInvite(id, email);
  }

  /** Dry run of the hard delete: what would go and what blocks it. */
  @Roles('ADMIN')
  @Get('companies/:id/delete-preview')
  deletePreview(@Param('id') id: string, @GetUser('id') adminId: string) {
    return this.purge.preview(id, adminId);
  }

  /** Irreversible: removes a deactivated (demo) company from the database. */
  @Roles('ADMIN')
  @Post('companies/:id/hard-delete')
  hardDelete(
    @Param('id') id: string,
    @Body() dto: HardDeleteCompanyDto,
    @GetUser('id') adminId: string,
  ) {
    return this.purge.hardDelete(id, adminId, dto.confirmName);
  }

  /** Dry run of a user's hard delete: everything that would go with them. */
  @Roles('ADMIN')
  @Get('users/:id/delete-preview')
  userDeletePreview(@Param('id') id: string, @GetUser('id') adminId: string) {
    return this.userPurge.preview(id, adminId);
  }

  /** Irreversible: removes one (test) person and all that hangs on them. */
  @Roles('ADMIN')
  @Post('users/:id/hard-delete')
  hardDeleteUser(
    @Param('id') id: string,
    @Body() dto: HardDeleteUserDto,
    @GetUser('id') adminId: string,
  ) {
    return this.userPurge.hardDelete(id, adminId, dto.confirmName);
  }
}
