import { fileTypeFromBuffer } from "file-type";
import { AppError } from "../helpers/errorHandler.utils.js";

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024;
const imageLimit = 5 * 1024 * 1024;
export const MEDIA_TYPES = {
  "image/jpeg": { type: "image", extensions: ["jpg", "jpeg"] },
  "image/png": { type: "image", extensions: ["png"] },
  "image/webp": { type: "image", extensions: ["webp"] },
  "application/pdf": { type: "document", extensions: ["pdf"] },
  "text/plain": { type: "document", extensions: ["txt"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { type: "document", extensions: ["docx"] },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { type: "document", extensions: ["xlsx"] },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { type: "document", extensions: ["pptx"] },
  "audio/mpeg": { type: "audio", extensions: ["mp3"] },
  "audio/mp4": { type: "audio", extensions: ["m4a", "mp4"] },
  "audio/ogg": { type: "audio", extensions: ["ogg", "opus"] },
  "audio/aac": { type: "audio", extensions: ["aac"] },
  "audio/amr": { type: "audio", extensions: ["amr"] },
};
export const canonicalMime = value => {
  const mime = String(value || "").split(";")[0].trim().toLowerCase();
  return ({ "image/jpg": "image/jpeg", "audio/mp3": "audio/mpeg", "audio/x-m4a": "audio/mp4" })[mime] || mime;
};
export const safeMediaFilename = (name, fallback = "attachment") => {
  const result = String(name || "").split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "").replace(/^\.+/, "").trim();
  return (result || fallback).slice(-160);
};

export async function inspectMedia(buffer, { mimeType, filename, incoming = false } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new AppError("Choose a non-empty file.", 422);
  const cap = incoming ? MAX_DOWNLOAD_BYTES : MAX_UPLOAD_BYTES;
  if (buffer.length > cap) throw new AppError(`Attachment exceeds the ${incoming ? 16 : 8} MB limit.`, 413);
  let detected;
  try { detected = await fileTypeFromBuffer(buffer); } catch { throw new AppError("The file is invalid or damaged.", 422); }
  const declared = canonicalMime(mimeType);
  let actual = canonicalMime(detected?.mime);
  if (!actual && declared === "text/plain") {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || /^\s*(?:MZ|#!|<\s*(?:!doctype|html|script|svg))/i.test(text)) throw new Error();
      actual = "text/plain";
    } catch { throw new AppError("Use a valid UTF-8 text file.", 422); }
  }
  // Native voice notes use Ogg/Opus. Do not accept an arbitrary Ogg video as audio.
  if (actual === "audio/ogg" && !buffer.subarray(0, 512).includes(Buffer.from("OpusHead"))) throw new AppError("OGG audio must use the Opus codec.", 422);
  if (actual === "image/webp" && buffer.toString("ascii", 12, 16) === "VP8X" && (buffer[20] & 0x02)) throw new AppError("Animated WebP is not supported. Use a static image.", 422);
  const policy = MEDIA_TYPES[actual];
  if (!policy) throw new AppError("Unsupported file type. Use an image, PDF, modern Office document, text or supported audio file.", 422);
  if (policy.type === "image" && buffer.length > imageLimit) throw new AppError("Images cannot exceed 5 MB.", 413);
  if (declared && declared !== "application/octet-stream" && declared !== actual) throw new AppError("The file contents do not match its declared type.", 422);
  let safeName = safeMediaFilename(filename, `attachment.${policy.extensions[0]}`);
  const extension = safeName.includes(".") ? safeName.split(".").at(-1).toLowerCase() : "";
  if (!incoming && extension && !policy.extensions.includes(extension)) throw new AppError("The filename extension does not match the file contents.", 422);
  if (!extension || !policy.extensions.includes(extension)) safeName = `attachment.${policy.extensions[0]}`;
  return { type: policy.type, mimeType: actual, filename: safeName, size: buffer.length };
}

export function inboundMedia(message) {
  if (!["image", "audio", "document", "video", "sticker"].includes(message.type)) return undefined;
  const payload = message[message.type] || {};
  return {
    type: message.type,
    providerId: /^\d{1,64}$/.test(String(payload.id || "")) ? String(payload.id) : undefined,
    mimeType: canonicalMime(payload.mime_type).slice(0, 200),
    filename: safeMediaFilename(payload.filename, message.type === "audio" ? "Voice message" : `${message.type} attachment`),
    voice: payload.voice === true,
    sha256: typeof payload.sha256 === "string" ? payload.sha256.slice(0, 128) : undefined,
  };
}
