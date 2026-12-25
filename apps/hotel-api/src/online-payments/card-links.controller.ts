import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, RejectApiKey, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { LicensedAction } from '../licensing/licensed-action';
import { CARD_PAYMENTS, CardLinksService, type CardLinkView } from './card-links.service';

// Module hotel.card_payments, the front desk (owner, manager, receptionist).
// The list is card_link.view (readable after expiry, owner decision); sending is card_link.create and is blocked.
@Controller('reservations/:id')
@Roles('owner', 'manager', 'receptionist')
export class CardLinksController {
  constructor(private readonly links: CardLinksService) {}

  @Get('card-links')
  @LicensedAction(CARD_PAYMENTS, 'card_link.view')
  list(@Param('id') id: string): Promise<CardLinkView[]> {
    return this.links.list(id);
  }

  /** `{ key, expiresInHours, amountMinor?, stayId? }`: 201 a new link, 200 the same key again. */
  // A payment link is a lasting access that would outlive a revoked automation key: people only.
  @Post('card-link')
  @RejectApiKey()
  @LicensedAction(CARD_PAYMENTS, 'card_link.create')
  async create(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CardLinkView> {
    const written = await this.links.create(id, body, user);
    res.status(written.created ? 201 : 200);
    return written.view;
  }
}
