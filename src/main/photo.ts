// Your profile photo: a picture or a GIF of your own, or your GitHub photo.
// Kept as one file in the data folder and handed to the window as a data URL,
// so GIFs animate like any picture and nothing loads from outside the app.

/** The pictures Chromium draws, with the extension each is saved under. */
export const PHOTO_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
} as const;
export type PhotoType = keyof typeof PHOTO_TYPES;

/** Room for a long GIF, small enough to keep in memory and send to the window. */
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const TOO_BIG = "That picture is over 10 MB. Try a smaller one.";

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) =>
  signature.every((byte, index) => bytes[at + index] === byte);

/** A picture's type from its first bytes, not its name, so a renamed file can't pass for one. */
export function photoType(bytes: Uint8Array): PhotoType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return "image/png";
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg";
  }
  // GIF87a and GIF89a.
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) {
    return "image/gif";
  }
  // RIFF, then the size, then WEBP.
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  return null;
}

/** Why these bytes can't be the photo, or the photo as a data URL. */
export function photoFrom(
  bytes: Uint8Array
): { error: string } | { type: PhotoType; url: string } {
  if (bytes.length > MAX_PHOTO_BYTES) {
    return { error: TOO_BIG };
  }
  const type = photoType(bytes);
  if (!type) {
    return {
      error:
        "That isn't a picture the app can show: use a PNG, JPEG, GIF or WebP.",
    };
  }
  return {
    type,
    url: `data:${type};base64,${Buffer.from(bytes).toString("base64")}`,
  };
}
