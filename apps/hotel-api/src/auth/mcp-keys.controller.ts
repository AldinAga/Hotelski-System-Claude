import { Body, Controller, Delete, Get, Header, Param, Post } from '@nestjs/common';
import { LicensedAction } from '../licensing/licensed-action';
import { CurrentUser, RejectApiKey, Roles } from './auth.guard';
import { McpKeysService, type CreatedMcpKey, type McpKeyView } from './mcp-keys.service';
import type { AuthUser } from './sessions.service';

// Automation keys (docs/contracts/mcp-keys.md): the owner only, signed in with a session; a key cannot manage
// keys (@RejectApiKey). The property is the session user's, never a header, query or body field. Making a key
// is blocked once the licence expires (mcp_key.manage); the list and revoking stay in safe mode (mcp_key.view,
// mcp_key.revoke in SAFE_MODE_ALLOWED), like cleaner.link.revoke: cutting access is always worth allowing.
@Controller('mcp-keys')
@Roles('owner')
@RejectApiKey()
export class McpKeysController {
  constructor(private readonly keys: McpKeysService) {}

  /** `{ name, scope: 'read' | 'write', expiresInDays? }`. The full key is in this answer only, so it is never cached. */
  @Post()
  @LicensedAction('hotel.core', 'mcp_key.manage')
  @Header('Cache-Control', 'no-store')
  create(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<CreatedMcpKey> {
    return this.keys.create(user, body);
  }

  @Get()
  @LicensedAction('hotel.core', 'mcp_key.view')
  list(@CurrentUser() user: AuthUser): Promise<McpKeyView[]> {
    return this.keys.list(user);
  }

  @Delete(':id')
  @LicensedAction('hotel.core', 'mcp_key.revoke')
  revoke(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<McpKeyView> {
    return this.keys.revoke(user, id);
  }
}
