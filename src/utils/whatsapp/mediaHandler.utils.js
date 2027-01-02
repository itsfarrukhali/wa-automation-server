import { createHash } from "node:crypto";
import { env } from "../../lib/env.js";
import { AppError } from "../helpers/errorHandler.utils.js";
import { whatsappFetch } from "./sendMessage.utils.js";
import { inspectMedia, MAX_DOWNLOAD_BYTES } from "./mediaPolicy.utils.js";

const identifier = value => /^\d{1,64}$/.test(String(value || ""));
const failure = (response, action) => new AppError(
  [404, 410].includes(response.status) ? "This media has expired or is unavailable. Ask the customer to resend it."
    : `WhatsApp media ${action} failed. Check your connection and try again.`,
  [404, 410].includes(response.status) ? 410 : 502,
);
export function trustedMediaUrl(value) {
  let url; try { url = new URL(value); } catch { throw new AppError("Invalid provider media URL.", 502); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443") || url.hash ||
      !(url.hostname === "lookaside.fbsbx.com" || url.hostname.endsWith(".fbcdn.net") || url.hostname.endsWith(".whatsapp.net"))) throw new AppError("Untrusted provider media URL.", 502);
  return url.href;
}
async function boundedBytes(response, limit) {
  if (Number(response.headers.get("content-length")) > limit) { await response.body?.cancel(); throw new AppError("This media exceeds the preview/download size limit.", 413); }
  const chunks = []; let size = 0;
  const reader = response.body?.getReader();
  if (!reader) throw new AppError("The provider returned empty media.", 502);
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) { await reader.cancel(); throw new AppError("This media exceeds the preview/download size limit.", 413); } chunks.push(Buffer.from(value)); }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
export async function uploadWhatsAppMedia({ phoneNumberId, accessToken, buffer, media }) {
  if (!identifier(phoneNumberId) || !accessToken) throw new AppError("Connect a valid WhatsApp business number first.", 422);
  try {
    const form = new FormData(); form.set("messaging_product", "whatsapp"); form.set("type", media.mimeType);
    form.set("file", new Blob([buffer], { type: media.mimeType }), media.filename);
    const response = await whatsappFetch(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${phoneNumberId}/media`, { method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body: form, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) { await response.body?.cancel(); throw failure(response, "upload"); }
    const data = JSON.parse((await boundedBytes(response, 64 * 1024)).toString("utf8"));
    if (!identifier(data.id)) throw new AppError("WhatsApp did not confirm the media upload.", 502);
    return String(data.id);
  } catch (error) { if (error instanceof AppError) throw error; throw new AppError("Media upload could not be completed. Please try again.", 502); }
}
export async function downloadWhatsAppMedia({ phoneNumberId, accessToken, media }) {
  if (!identifier(media?.providerId)) throw new AppError("This older message has no available media reference. Ask the customer to resend it.", 410);
  if (!identifier(phoneNumberId) || !accessToken) throw new AppError("Reconnect WhatsApp to access this media.", 422);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const metadataResponse = await whatsappFetch(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION}/${media.providerId}?phone_number_id=${phoneNumberId}`, { headers: { Authorization: `Bearer ${accessToken}` }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      if (!metadataResponse.ok) { await metadataResponse.body?.cancel(); throw failure(metadataResponse, "lookup"); }
      const metadata = JSON.parse((await boundedBytes(metadataResponse, 64 * 1024)).toString("utf8"));
      if (String(metadata.id) !== media.providerId) throw new AppError("The provider returned an invalid media reference.", 502);
      if (Number(metadata.file_size) > MAX_DOWNLOAD_BYTES) throw new AppError("This media exceeds the 16 MB preview/download limit.", 413);
      const url = trustedMediaUrl(metadata.url);
      const response = await whatsappFetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, redirect: "manual", signal: AbortSignal.timeout(30_000) });
      if (response.status === 404 && attempt === 0) { await response.body?.cancel(); continue; }
      if (!response.ok) { await response.body?.cancel(); throw failure(response, "download"); }
      const buffer = await boundedBytes(response, MAX_DOWNLOAD_BYTES);
      const digest = String(metadata.sha256 || media.sha256 || "");
      const expected = /^[a-f0-9]{64}$/i.test(digest) ? digest.toLowerCase() : Buffer.from(digest, "base64").toString("hex");
      if (expected.length !== 64 || createHash("sha256").update(buffer).digest("hex") !== expected) throw new AppError("Media integrity verification failed. Please try again.", 502);
      const inspected = await inspectMedia(buffer, { mimeType: metadata.mime_type, filename: media.filename, incoming: true });
      return { buffer, ...inspected };
    }
  } catch (error) { if (error instanceof AppError) throw error; throw new AppError("Media could not be downloaded. Please try again.", 502); }
}
