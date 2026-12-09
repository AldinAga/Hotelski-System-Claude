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
})
export class GalleryModule {}
