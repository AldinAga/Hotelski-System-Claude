import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { CallbackRequest } from '../http';
import { type PaymentLinkView, PaymentsService } from './payments.service';

// Card payment routes. The page routes take the guest's token (tenant = the
// token's row, like the portal); the callback takes the provider's signed raw
// body (req.rawBody, src/http.ts exception 3); the mock routes exist only with
// HUB_PAYMENT_PROVIDER=mock and are 404 otherwise.
@Controller('v1/payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('links/:token')
  view(@Param('token') token: string): Promise<PaymentLinkView> {
    return this.payments.view(token);
  }

  @Post('links/:token/start')
  @HttpCode(200)
  start(@Param('token') token: string): Promise<{ redirectUrl: string }> {
    return this.payments.start(token);
  }

  @Post('callback/:provider')
  @HttpCode(200)
  async callback(@Param('provider') provider: string, @Req() req: CallbackRequest): Promise<{ ok: true }> {
    await this.payments.callback(provider, req.headers, req.rawBody ?? Buffer.alloc(0));
    return { ok: true };
  }

  @Get('mock/:ref')
  mockView(@Param('ref') ref: string) {
    return this.payments.mockView(ref);
  }

  @Post('mock/:ref')
  @HttpCode(200)
  async simulate(@Param('ref') ref: string, @Body() body: unknown): Promise<{ ok: true }> {
    await this.payments.simulate(ref, (body as { outcome?: unknown } | null)?.outcome);
    return { ok: true };
  }
}
