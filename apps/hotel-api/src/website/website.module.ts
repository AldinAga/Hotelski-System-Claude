import { Module } from '@nestjs/common';
import { MediaStore } from '../gallery/media-store';
import { HubLinkModule } from '../hub-link/hub-link.module';
import { LicensingModule } from '../licensing/licensing.module';
import { SiteContentController } from './site-content.controller';
import { SiteContentService } from './site-content.service';
import { SitePublishController } from './site-publish.controller';
import { SitePublishService } from './site-publish.service';

// The website's content, package and publishing (phase 3: content Task 8, publishing Task 11).
@Module({
  imports: [LicensingModule, HubLinkModule],
  controllers: [SiteContentController, SitePublishController],
  // MediaStore holds no state (a directory from the environment), so a second instance here reads the same files.
  providers: [SiteContentService, SitePublishService, MediaStore],
})
export class WebsiteModule {}
