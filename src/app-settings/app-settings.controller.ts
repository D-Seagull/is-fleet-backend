import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { JwtGuard } from 'src/auth/guards/jwt.guard';
import { RolesGuard } from 'src/auth/guards/roles.guard';
import { Roles } from 'src/auth/decorators/roles.decorator';
import { AppSettingsService } from './app-settings.service';
import { LOGO_THEMES, type LogoTheme } from './app-settings.types';

class UpdateAppSettingsDto {
  @IsOptional()
  @IsIn(LOGO_THEMES)
  logoTheme?: LogoTheme;
}

@ApiTags('app-settings')
@Controller()
export class AppSettingsController {
  constructor(private settings: AppSettingsService) {}

  /** Public — the login page reads the logo theme before sign-in. */
  @Get('app-settings')
  get() {
    return this.settings.get();
  }

  @ApiBearerAuth()
  @UseGuards(JwtGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('admin/app-settings')
  update(@Body() dto: UpdateAppSettingsDto) {
    return this.settings.update(dto);
  }
}
