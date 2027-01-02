// Metadata only: the public webhook never downloads or publishes customer files.
export function inboundMedia(message) {
  if (!["image", "audio", "document", "video", "sticker"].includes(message.type)) return undefined;
  const payload = message[message.type] || {};
  const rawMime = String(payload.mime_type || "").split(";")[0].trim().toLowerCase();
  const mimeType = ({ "image/jpg": "image/jpeg", "audio/mp3": "audio/mpeg", "audio/x-m4a": "audio/mp4" })[rawMime] || rawMime;
  const filename = String(payload.filename || "").split(/[\\/]/).at(-1)
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, "").replace(/^\.+/, "").trim();
  return {
    type: message.type,
    providerId: /^\d{1,64}$/.test(String(payload.id || "")) ? String(payload.id) : undefined,
    mimeType: mimeType.slice(0, 200),
    filename: (filename || (message.type === "audio" ? "Voice message" : `${message.type} attachment`)).slice(-160),
    voice: payload.voice === true,
    sha256: typeof payload.sha256 === "string" ? payload.sha256.slice(0, 128) : undefined,
  };
}
