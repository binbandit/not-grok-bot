import { expect, test } from "bun:test";
import { MAX_PHOTO_BYTES } from "@/shared/photo";
import { photoFrom, photoType } from "./photo";

const bytes = (...values: number[]) => new Uint8Array(values);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

test("a photo's type comes from its bytes, not its name", () => {
  expect(photoType(bytes(0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a))).toBe(
    "image/png"
  );
  expect(photoType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
  expect(photoType(bytes(...ascii("GIF89a")))).toBe("image/gif");
  expect(photoType(bytes(...ascii("GIF87a")))).toBe("image/gif");
  expect(photoType(bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")))).toBe(
    "image/webp"
  );
  // A WAV is RIFF too, and SVG or HEIC aren't pictures the window takes.
  expect(photoType(bytes(...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")))).toBe(
    null
  );
  expect(photoType(bytes(...ascii("<svg xmlns")))).toBe(null);
  expect(photoType(bytes())).toBe(null);
});

test("a photo becomes a data URL the window can show as is", () => {
  const gif = bytes(...ascii("GIF89a"), 1, 2, 3);
  expect(photoFrom(gif)).toEqual({
    type: "image/gif",
    url: `data:image/gif;base64,${Buffer.from(gif).toString("base64")}`,
  });
  expect(photoFrom(bytes(...ascii("%PDF")))).toHaveProperty("error");
  const huge = new Uint8Array(MAX_PHOTO_BYTES + 1);
  huge.set(ascii("GIF89a"));
  expect(photoFrom(huge)).toEqual({
    error: "That picture is over 10 MB. Try a smaller one.",
  });
});
