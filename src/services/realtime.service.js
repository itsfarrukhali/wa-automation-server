import crypto from "node:crypto";
import { env } from "../lib/env.js";
import { getRedisClient } from "../lib/redis.js";
import logger from "../lib/logger.js";
import { createRealtimeBridge } from "./realtimeBridge.service.js";

const clientsByBusiness = new Map();
let bridge;

const getBridge = () => {
  if (bridge) return bridge;
  // Tests must not connect to Redis credentials from a developer's .env.
  if (env.NODE_ENV === "test") return null;
  const publisher = getRedisClient();
  if (!publisher) return null;
  bridge = createRealtimeBridge({
    publisher,
    subscriber: publisher.duplicate(),
    channel: `${env.REDIS_KEY_PREFIX}:realtime:messages`,
    instanceId: crypto.randomUUID(),
    deliver: deliverLocal,
    onError: (error) => logger.warn("realtime_redis_error", { message: error.message }),
  });
  return bridge;
};

const serializeEvent = (event, data) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

const toIsoString = (value) =>
  value instanceof Date ? value.toISOString() : value;

export const buildMessageEventData = (message, extra = {}) => {
  const source = message?.toObject ? message.toObject() : message;
  const customerId = String(source?.customerId?._id || source?.customerId || "");

  return {
    customerId,
    messageId: String(source?._id || ""),
    message: {
      _id: String(source?._id || ""),
      direction: source?.direction,
      contentType: source?.contentType,
      content: source?.content,
      canReply: Boolean(source?.waMessageId) && ["sent", "delivered", "read"].includes(source?.status),
      context: source?.context ? { replyToMessageId: source.context.replyToMessageId, replyToWaMessageId: source.context.replyToWaMessageId } : undefined,
      media: source?.media ? { type: source.media.type, mimeType: source.media.mimeType, filename: source.media.filename, size: source.media.size, voice: source.media.voice } : undefined,
      campaignId: source?.campaignId ? String(source.campaignId) : undefined,
      template: source?.template?.name ? {
        name: source.template.name,
        language: source.template.language,
        contentVerified: source.template.contentVerified,
      } : undefined,
      status: source?.status,
      type: source?.type,
      waCustomerPhone: source?.waCustomerPhone,
      customerId,
      staffId: source?.staffId,
      sentAt: toIsoString(source?.sentAt),
      createdAt: toIsoString(source?.createdAt),
    },
    ...extra,
  };
};

export const subscribeToBusinessEvents = ({ businessId, req, res }) => {
  getBridge()?.start();
  const key = String(businessId);
  const clients = clientsByBusiness.get(key) || new Set();

  res.status(200);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const client = { res };
  clients.add(client);
  clientsByBusiness.set(key, clients);
  res.write(
    serializeEvent("connected", {
      connectedAt: new Date().toISOString(),
    }),
  );

  const heartbeat = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(": heartbeat\n\n");
    }
  }, 25_000);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(client);
    if (clients.size === 0) clientsByBusiness.delete(key);
  };

  req.once("close", cleanup);
  res.once("close", cleanup);
};

const deliverLocal = (businessId, event, data = {}) => {
  const clients = clientsByBusiness.get(String(businessId));
  if (!clients?.size) return 0;

  const payload = serializeEvent(event, {
    ...data,
    occurredAt: new Date().toISOString(),
  });
  let delivered = 0;

  for (const client of clients) {
    if (client.res.writableEnded || client.res.destroyed) continue;
    client.res.write(payload);
    delivered += 1;
  }

  return delivered;
};

export const publishBusinessEvent = (businessId, event, data = {}) => {
  const delivered = deliverLocal(businessId, event, data);
  getBridge()?.publish(businessId, event, data);
  return delivered;
};

export const closeRealtimeBridge = () => {
  bridge?.stop();
  bridge = null;
  for (const clients of clientsByBusiness.values()) {
    for (const client of clients) {
      if (!client.res.writableEnded && !client.res.destroyed) client.res.end();
    }
  }
  clientsByBusiness.clear();
};

export const getRealtimeClientCount = (businessId) =>
  clientsByBusiness.get(String(businessId))?.size || 0;
