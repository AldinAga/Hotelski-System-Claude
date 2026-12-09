import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';

// RED stub (Task 7): the tests come first.
export const VARIANT_SIZES = [480, 960, 1600, 2400] as const;
export type VariantSize = (typeof VARIANT_SIZES)[number];

export interface ProcessedImage {
  original: { sha256: string; width: number; height: number };
  variants: Array<{ size: VariantSize; sha256: string; bytes: number; data: Buffer }>;
}

export const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

@Injectable()
export class ImagePipeline {
  async process(_input: Buffer): Promise<ProcessedImage> {
    throw new Error('not implemented');
  }
}
