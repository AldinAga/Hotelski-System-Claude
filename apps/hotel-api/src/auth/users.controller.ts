import { Body, Controller, Get, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { LicensedAction } from '../licensing/licensed-action';
import { type AuthRequest, CurrentUser, RejectApiKey, Roles } from './auth.guard';
import type { AuthUser } from './sessions.service';
import { UsersService, type UserKeyListItem, type UserListItem, type UserView } from './users.service';

// Accounts, roles, e-mail addresses and TOTP are changed by a signed-in person only, never by an automation key.
// Only the list is open to a key, and then as a short view (id, name, role, active): no e-mail, TOTP or dates.
// Every route that changes an account carries @RejectApiKey itself.
@Controller('users')
@LicensedAction('hotel.core', 'user.manage')
@Roles('owner', 'manager')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** Reading: user.view (handler metadata wins over the class), in SAFE_MODE_ALLOWED like the other lists. */
  @Get()
  @LicensedAction('hotel.core', 'user.view')
  list(@Req() req: AuthRequest): Promise<UserListItem[] | UserKeyListItem[]> {
    return req.apiKey ? this.users.listForKey() : this.users.list();
  }

  @Post()
  @RejectApiKey()
  create(@CurrentUser() actor: AuthUser, @Body() body: unknown): Promise<UserView> {
    return this.users.create(actor, body);
  }

  @Patch(':id')
  @RejectApiKey()
  update(@CurrentUser() actor: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<UserView> {
    return this.users.update(actor, id, body);
  }

  @Post(':id/reset-totp')
  @RejectApiKey()
  @Roles('owner')
  @HttpCode(200)
  resetTotp(@CurrentUser() actor: AuthUser, @Param('id') id: string): Promise<{ totpUri: string }> {
    return this.users.resetTotp(actor, id);
  }
}
