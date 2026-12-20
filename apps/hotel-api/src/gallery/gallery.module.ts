import { Module } from '@nestjs/common';
import { LicensingModule } from '../licensing/licensing.module';
import { GalleryController, MediaController } from './gallery.controller';
import { GalleryService } from './gallery.service';
import { ImagePipeline } from './image-pipeline';
import { MediaStore } from './media-store';

// The property's photo gallery (phase 3, Task 7).
@Module({
  imports: [LicensingModule],
  controllers: [GalleryController, MediaController],
  providers: [GalleryService, ImagePipeline, MediaStore],
  // The website's publish uploads the same files to the hub (Task 11): one instance, so tests that spy on it see every call.
  exports: [MediaStore],
})
export class GalleryModule {}
