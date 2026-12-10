import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { SiteContentController } from './site-content.controller';
import { SiteContentService } from './site-content.service';

// The website's content, package and publishing (phase 3: content Task 8, publishing Task 11).
@Module({
  imports: [LicensingModule],
  controllers: [SiteContentController],
  providers: [SiteContentService],
})
export class WebsiteModule {}
