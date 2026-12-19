export const PHOTO_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const PHOTO_HASH = /^[a-f0-9]{64}$/;
export const photoKey = (recordId, imageId) => `images/v1/${recordId}/${imageId}`;
export const imageTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic', 'image/heif']);

export function imageSignature(bytes, mime) {
  const match = (at, expected) => expected.every((value, index) => bytes[at + index] === value);
  const ascii = (at, text) => match(at, Array.from(text, character => character.charCodeAt(0)));
  if (mime === 'image/jpeg') return match(0, [255, 216, 255]);
  if (mime === 'image/png') return match(0, [137, 80, 78, 71, 13, 10, 26, 10]);
  if (mime === 'image/gif') return ascii(0, 'GIF87a') || ascii(0, 'GIF89a');
  if (mime === 'image/webp') return ascii(0, 'RIFF') && ascii(8, 'WEBP');
  if (!ascii(4, 'ftyp')) return false;
  const brands = mime === 'image/avif' ? ['avif', 'avis'] : ['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'];
  return brands.some(brand => ascii(8, brand));
}

export function matchesImage(object, { bytes, sha256, mime }) {
  const checksum = object?.checksums?.sha256;
  if (!checksum || object.size !== bytes || object.httpMetadata?.contentType !== mime) return false;
  return Array.from(new Uint8Array(checksum), value => value.toString(16).padStart(2, '0')).join('') === sha256;
}

export async function copyImage(source, destination, key, facts) {
  let existing = await destination.head(key);
  if (!existing) {
    const object = await source.get(key);
    if (!matchesImage(object, facts)) throw new Error('ImageSourceMismatch');
    await destination.put(key, object.body, {
      onlyIf: { etagDoesNotMatch: '*' },
      sha256: facts.sha256,
      httpMetadata: { contentType: facts.mime }
    });
    existing = await destination.head(key);
  }
  if (!matchesImage(existing, facts)) throw new Error('ImageBackupMismatch');
}
