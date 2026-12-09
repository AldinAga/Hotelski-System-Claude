import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/sessions.service';
import type { LocalizedText } from '../db/schema';

// RED stub (Task 7): the tests come first.
export const WEBSITE_MODULE = 'hotel.website';

export interface CategoryView {
  id: string;
  name: Partial<LocalizedText>;
  position: number;
}

export interface PhotoView {
  id: string;
}

export interface GalleryView {
  categories: CategoryView[];
  photos: PhotoView[];
  usedBytes: number;
}

const todo = (): never => {
  throw new Error('not implemented');
};

export function parseOrder(_body: unknown, _existing: readonly string[]): string[] {
  return todo();
}

export function storageGb(_bytes: number): number {
  return todo();
}

@Injectable()
export class GalleryService {
  async list(): Promise<GalleryView> {
    return todo();
  }
  async upload(_data: unknown, _categoryId: unknown, _actor: AuthUser): Promise<{ created: boolean; view: PhotoView }> {
    return todo();
  }
  async updatePhoto(_id: string, _body: unknown, _actor: AuthUser): Promise<PhotoView> {
    return todo();
  }
  async deletePhoto(_id: string, _actor: AuthUser): Promise<void> {
    return todo();
  }
  async order(_body: unknown, _actor: AuthUser): Promise<GalleryView> {
    return todo();
  }
  async createCategory(_body: unknown, _actor: AuthUser): Promise<CategoryView> {
    return todo();
  }
  async updateCategory(_id: string, _body: unknown, _actor: AuthUser): Promise<CategoryView> {
    return todo();
  }
  async variantFile(_sha: string): Promise<Buffer | null> {
    return todo();
  }
}
