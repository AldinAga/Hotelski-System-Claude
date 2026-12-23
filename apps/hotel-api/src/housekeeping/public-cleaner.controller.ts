import { Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { Public } from '../auth/auth.guard';
import { LicensedAction } from '../licensing/licensed-action';
import { PublicCleanerService, type CleanerTaskView } from './cleaners.service';

// The cleaner's link. No session: the token in the path is the credential, and
// every failure is the same 404 (PublicCleanerService). The module licence is
// checked by the guard (403 module_not_licensed) before the token is looked at.
@Controller('public/cleaning/:token')
@Public()
@LicensedAction('hotel.housekeeping', 'cleaner.task')
export class PublicCleanerController {
  constructor(private readonly cleaning: PublicCleanerService) {}

  @Get()
  @LicensedAction('hotel.housekeeping', 'cleaner.task.view')
  @Header('Cache-Control', 'no-store')
  tasks(@Param('token') token: string): Promise<{ cleaner: string; tasks: CleanerTaskView[] }> {
    return this.cleaning.openTasks(token);
  }

  @Post('tasks/:id/done')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  done(@Param('token') token: string, @Param('id') id: string) {
    return this.cleaning.done(token, id);
  }
}
