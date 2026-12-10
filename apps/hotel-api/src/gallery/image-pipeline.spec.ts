import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { DomainError } from '../common/domain-error';
import { ImagePipeline, sha256 } from './image-pipeline';

// test/fixtures/photo-with-gps.jpg: 2000x1200 pixels with EXIF Orientation 6
// (shown turned, 1200x2000) and a GPS position (N 44°49', E 20°27').
const GPS_PHOTO = readFileSync(join(__dirname, '../../test/fixtures/photo-with-gps.jpg'));

const plain = (width: number, height: number, format: 'png' | 'jpeg' | 'webp' = 'png') =>
  sharp({ create: { width, height, channels: 3, background: { r: 120, g: 140, b: 160 } } })
    .toFormat(format)
    .toBuffer();

async function refusal(input: Buffer): Promise<DomainError> {
  try {
    await new ImagePipeline().process(input);
  } catch (err) {
    if (err instanceof DomainError) return err;
    throw err;
  }
  throw new Error('expected a refusal');
}

// The GPS IFD pointer tag 0x8825, in either byte order of the TIFF header.
const hasGpsTag = (exif: Buffer) => exif.includes(Buffer.from([0x88, 0x25])) || exif.includes(Buffer.from([0x25, 0x88]));

describe('ImagePipeline', () => {
  const pipeline = new ImagePipeline();

  it('the fixture really carries EXIF with a GPS position and a turn (otherwise the next test proves nothing)', async () => {
    const meta = await sharp(GPS_PHOTO).metadata();
    expect(meta.orientation).toBe(6);
    expect(meta.exif).toBeDefined();
    expect(hasGpsTag(meta.exif as Buffer)).toBe(true);
  });

  it('JPEG with GPS: no variant has EXIF, and each is turned upright by the orientation', async () => {
    const out = await pipeline.process(GPS_PHOTO);
    expect(out.original).toEqual({ sha256: sha256(GPS_PHOTO), width: 1200, height: 2000 });
    expect(out.variants.map((v) => v.size)).toEqual([480, 960]);
    for (const v of out.variants) {
      const meta = await sharp(v.data).metadata();
      expect([v.size, meta.format, meta.exif, meta.orientation]).toEqual([v.size, 'webp', undefined, undefined]);
      expect(v.data.includes(Buffer.from('Exif'))).toBe(false);
      // Portrait after the turn: 480 wide, 800 high.
      expect([meta.width, meta.height]).toEqual([v.size, (v.size * 2000) / 1200]);
      expect(v.sha256).toBe(sha256(v.data));
      expect(v.bytes).toBe(v.data.length);
    }
  });

  it('PNG 800 px: no variants 1600 and 2400 (nor 960); a width never grows', async () => {
    const out = await pipeline.process(await plain(800, 600));
    expect(out.variants.map((v) => v.size)).toEqual([480]);
    expect(out.original).toMatchObject({ width: 800, height: 600 });
  });

  it('exactly 2400 px wide makes all four sizes', async () => {
    const out = await pipeline.process(await plain(2400, 1000, 'webp'));
    expect(out.variants.map((v) => v.size)).toEqual([480, 960, 1600, 2400]);
  });

  it('the same file gives the same hashes', async () => {
    const a = await pipeline.process(GPS_PHOTO);
    const b = await pipeline.process(Buffer.from(GPS_PHOTO));
    expect(b.original.sha256).toBe(a.original.sha256);
    expect(b.variants.map((v) => v.sha256)).toEqual(a.variants.map((v) => v.sha256));
  });

  it('text is not an image: 422 not_an_image', async () => {
    const err = await refusal(Buffer.from('ovo nije slika, samo tekst'));
    expect([err.status, err.code]).toEqual([422, 'not_an_image']);
  });

  it('a format other than JPEG, PNG or WebP (GIF) is not_an_image', async () => {
    const gif = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#888' } }).gif().toBuffer();
    expect((await refusal(gif)).code).toBe('not_an_image');
  });

  it('a JPEG cut in half (header reads, pixels do not) is not_an_image', async () => {
    const jpeg = await plain(1000, 800, 'jpeg');
    expect((await refusal(jpeg.subarray(0, Math.floor(jpeg.length / 2)))).code).toBe('not_an_image');
  });

  it('narrower than 480 px after the turn: 422 image_too_small', async () => {
    const err = await refusal(await plain(479, 2000));
    expect([err.status, err.code, err.details]).toEqual([422, 'image_too_small', { width: 479, minWidth: 480 }]);
  });

  it('a small file whose header claims 8000x7000 (56 MP): 422 image_too_large before any decode', async () => {
    const huge = withPngSize(await plain(1000, 1000), 8000, 7000);
    expect(huge.length).toBeLessThan(100_000);
    expect(await sharp(huge, { limitInputPixels: false }).metadata()).toMatchObject({ width: 8000, height: 7000 });
    const err = await refusal(huge);
    expect([err.status, err.code, err.details]).toEqual([422, 'image_too_large', { pixels: 56_000_000, maxPixels: 50_000_000 }]);
  });
});

/** The PNG with the IHDR width and height rewritten (and its CRC fixed); the pixel data stays as it was. */
function withPngSize(png: Buffer, width: number, height: number): Buffer {
  const out = Buffer.from(png);
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  out.writeUInt32BE(crc32(out.subarray(12, 29)), 29); // over the chunk type and its 13 data bytes
  return out;
}

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
