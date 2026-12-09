import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, Roles } from '../auth/auth.guard';
import type { AuthUser } from '../auth/sessions.service';
import { DomainError } from '../common/domain-error';
import { LicensedAction } from '../licensing/licensed-action';
import { GalleryService, WEBSITE_MODULE, type CategoryView, type GalleryView, type PhotoView } from './gallery.service';

// Module hotel.website. Every signed-in role sees the gallery (also in safe
// mode); owner and manager change it. POST /gallery/photos is the one route
// whose body is a raw image, not JSON (src/http.ts).
@Controller('gallery')
export class GalleryController {
  constructor(private readonly gallery: GalleryService) {}

  @Get()
  @LicensedAction(WEBSITE_MODULE, 'gallery.view')
  list(): Promise<GalleryView> {
    return this.gallery.list();
  }

  /** Body: the image (image/jpeg, image/png or image/webp, up to 20 MB); 201 new photo, 200 the same file again. */
  @Post('photos')
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  async upload(
    @CurrentUser() user: AuthUser,
    @Body() body: unknown,
    @Query('categoryId') categoryId: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const written = await this.gallery.upload(body, categoryId, user);
    res.status(written.created ? 201 : 200).json(written.view);
  }

  @Put('photos/:id')
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  updatePhoto(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<PhotoView> {
    return this.gallery.updatePhoto(id, body, user);
  }

  @Delete('photos/:id')
  @HttpCode(204)
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  deletePhoto(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<void> {
    return this.gallery.deletePhoto(id, user);
  }

  @Post('categories')
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  createCategory(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<CategoryView> {
    return this.gallery.createCategory(body, user);
  }

  @Put('categories/:id')
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  updateCategory(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown): Promise<CategoryView> {
    return this.gallery.updateCategory(id, body, user);
  }

  @Put('order')
  @LicensedAction(WEBSITE_MODULE, 'gallery.manage')
  @Roles('owner', 'manager')
  order(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<GalleryView> {
    return this.gallery.order(body, user);
  }
}

// The WebP sizes for the reception's own preview (session cookie, like every route).
@Controller('media')
export class MediaController {
  constructor(private readonly gallery: GalleryService) {}

  @Get(':sha256')
  @LicensedAction(WEBSITE_MODULE, 'gallery.view')
  async get(@Param('sha256') sha: string, @Res() res: Response): Promise<void> {
    const file = await this.gallery.variantFile(sha);
    if (!file) throw new DomainError('media_not_found', 'Slika ne postoji.', 404);
    // Content-addressed: the same URL never changes content.
    res.type('image/webp').set('Cache-Control', 'private, max-age=31536000, immutable').send(file);
  }
}
