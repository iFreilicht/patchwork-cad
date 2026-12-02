/**
 * What an image file is and how large, read from its header without decoding it (research/21,
 * "Decal"): the kernel never decodes an image, the view does. PNG, JPEG, GIF, WebP and SVG.
 */
import { parseXml } from "./svg.ts";

export type ImageType = "png" | "jpeg" | "gif" | "webp" | "svg";

export interface ImageInfo {
  type: ImageType;
  /** Its MIME type, for the view. */
  mimeType: string;
  /** Its size in pixels, an SVG's in its own units. */
  width: number;
  height: number;
}

const MIME: Record<ImageType, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

const ascii = (b: Uint8Array, at: number, text: string) => [...text].every((c, i) => b[at + i] === c.charCodeAt(0));
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const le24 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);

/** A JPEG's size from its first start-of-frame segment. */
function jpegSize(b: Uint8Array): [number, number] | undefined {
  let i = 2;
  while (i + 8 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const marker = b[i + 1]!;
    // Fill bytes, and markers without a length.
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    // SOF0 to SOF15, without DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [be16(b, i + 7), be16(b, i + 5)];
    i += 2 + be16(b, i + 2);
  }
  return undefined;
}

/** A WebP's size from its first chunk: lossy (VP8), lossless (VP8L) or extended (VP8X). */
function webpSize(b: Uint8Array): [number, number] | undefined {
  if (ascii(b, 12, "VP8 ") && b.length >= 30) return [le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff];
  if (ascii(b, 12, "VP8L") && b.length >= 25) {
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (ascii(b, 12, "VP8X") && b.length >= 30) return [le24(b, 24) + 1, le24(b, 27) + 1];
  return undefined;
}

/** An SVG's size in its own units: its viewBox's, else its width and height. */
function svgSize(text: string): [number, number] | undefined {
  const root = parseXml(text.replace(/^﻿/, ""));
  if (root.name.replace(/^svg:/, "") !== "svg") return undefined;
  const box = root.attrs["viewBox"]?.trim().split(/[\s,]+/).map(Number);
  if (box?.length === 4 && box[2]! > 0 && box[3]! > 0) return [box[2]!, box[3]!];
  const length = (v: string | undefined) => {
    const n = parseFloat(v ?? "");
    return Number.isFinite(n) && n > 0 && !/%\s*$/.test(v ?? "") ? n : undefined;
  };
  const w = length(root.attrs["width"]);
  const h = length(root.attrs["height"]);
  return w && h ? [w, h] : undefined;
}

/**
 * The type and size of an image, given as bytes, or as an SVG's text; throws with why it isn't one.
 * An SVG is read as text, also from bytes.
 */
export function imageInfo(image: Uint8Array | string): ImageInfo {
  let size: [number, number] | undefined;
  let type: ImageType | undefined;
  if (image instanceof Uint8Array) {
    const b = image;
    if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, "PNG\r\n\x1a\n") && ascii(b, 12, "IHDR")) [type, size] = ["png", [be32(b, 16), be32(b, 20)]];
    else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) [type, size] = ["jpeg", jpegSize(b)];
    else if (b.length >= 10 && (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a"))) [type, size] = ["gif", [le16(b, 6), le16(b, 8)]];
    else if (b.length >= 16 && ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) [type, size] = ["webp", webpSize(b)];
    else {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(b);
      } catch {
        throw new Error("it isn't a PNG, JPEG, GIF, WebP or SVG image");
      }
      return imageInfo(text);
    }
  } else if (typeof image === "string") {
    if (!/<svg[\s>]/.test(image)) throw new Error("it isn't a PNG, JPEG, GIF, WebP or SVG image");
    type = "svg";
    try {
      size = svgSize(image);
    } catch (error) {
      throw new Error((error as Error).message);
    }
  } else {
    throw new Error(`expected an image's bytes or an SVG's text, got ${image === undefined ? "nothing" : typeof image}`);
  }
  if (!size || !(size[0] > 0) || !(size[1] > 0)) throw new Error(`the ${type === "svg" ? "SVG" : type!.toUpperCase()} image has no size`);
  return { type: type!, mimeType: MIME[type!], width: size[0], height: size[1] };
}
