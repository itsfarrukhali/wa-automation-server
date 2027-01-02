import crypto from "node:crypto";
import Business from "../models/business/business.model.js";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";
import { inboundMedia } from "../utils/whatsapp/mediaPolicy.utils.js";
import { env } from "../lib/env.js";
import { processInboundAutomations } from "./automation.service.js";
import { reopenResolvedConversation } from "./conversation.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import {
  buildMessageEventData,
  publishBusinessEvent,
} from "./realtime.service.js";
import {
  normalizeWhatsAppPhone,
  toE164PakistanPhone,
} from "../utils/whatsapp/sendMessage.utils.js";

const STATUS_MAP = {
  sent: "sent",
  delivered: "delivered",
  read: "read",
  failed: "failed",
};

const OPT_OUT_KEYWORDS = new Set([
  "stop",
  "unsubscribe",
  "opt out",
  "optout",
  "cancel",
  "band",
  "band karo",
  "ruk jao",
]);

const OPT_IN_KEYWORDS = new Set([
  "start",
  "subscribe",
  "opt in",
  "optin",
  "resume",
]);

const normalizeInboundText = (text = "") =>
  String(text).trim().replace(/\s+/g, " ").toLowerCase();

export const verifyWhatsAppWebhookSignature = ({ signature, rawBody }) => {
  if (env.WEBHOOK_SIGNATURE_REQUIRED !== "true") return true;
  if (!env.META_APP_SECRET) {
    throw new AppError("WhatsApp webhook signature is not configured.", 500);
  }
  if (!signature || !rawBody) {
    throw new AppError("Missing WhatsApp webhook signature.", 401);
  }

  const expected = `sha256=${crypto
    .createHmac("sha256", env.META_APP_SECRET)
    .update(rawBody)
    .digest("hex")}`;
  const suppliedBuffer = Buffer.from(String(signature));
  const expectedBuffer = Buffer.from(expected);

  if (
    suppliedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)
  ) {
    throw new AppError("Invalid WhatsApp webhook signature.", 401);
  }

  return true;
};

export const verifyWhatsAppWebhook = (query = {}) => {
  const mode = query["hub.mode"];
  const token = query["hub.verify_token"];
  const challenge = query["hub.challenge"];
  const expectedToken = env.WEBHOOK_VERIFY_TOKEN;

  if (mode === "subscribe" && token && token === expectedToken) {
    return challenge;
  }

  throw new AppError("Invalid WhatsApp webhook verification token.", 403);
};

const extractTextContent = (message) => {
  if (message.type === "text") return message.text?.body || "";
  if (message.type === "button") return message.button?.text || "";
  if (message.type === "interactive") {
    return (
      message.interactive?.button_reply?.title ||
      message.interactive?.list_reply?.title ||
      ""
    );
  }
  if (message.type === "image") return message.image?.caption || "[image]";
  if (message.type === "video") return message.video?.caption || "[video]";
  if (message.type === "audio") return "[audio]";
  if (message.type === "document") {
    return message.document?.caption || "[document]";
  }
  if (message.type === "location") return "[location]";
  if (message.type === "contacts") return "[contact]";
  return `[${message.type || "message"}]`;
};

const contentTypeForInbound = (type) => {
  if (type === "text") return "text";
  if (["image", "video", "audio", "document", "sticker"].includes(type)) {
    return "media";
  }
  if (type === "interactive" || type === "button") return "interactive";
  if (type === "location") return "location";
  if (type === "contacts") return "contact";
  return "text";
};

const findBusinessesFromChange = async (change) => {
  const phoneNumberId = change?.value?.metadata?.phone_number_id;
  if (!phoneNumberId) return [];

  return Business.find({
    "whatsapp.phoneNumberId": String(phoneNumberId),
    isActive: true,
  }).select("+whatsapp.accessToken +whatsapp.wabaId");
};

const recordWebhookEvent = async (businessId, event, data = {}) => {
  await Business.updateOne(
    { _id: businessId },
    {
      $push: {
        "whatsapp.webhookEvents": {
          $each: [
            {
              event,
              timestamp: new Date(),
              data,
            },
          ],
          $slice: -50,
        },
      },
    },
  );
};

const findOrCreateCustomer = async ({ businessId, contact, from }) => {
  const waId = contact?.wa_id || from;
  const e164 = toE164PakistanPhone(waId);
  const profileName = contact?.profile?.name;

  let customer = await Customer.findOne({
    businessId,
    status: { $ne: "deleted" },
    deletedAt: null,
    $or: [{ phone: e164 }, { whatsappNumber: e164 }],
  });

  if (customer) {
    if (profileName && customer.waProfileName !== profileName) {
      customer.waProfileName = profileName;
      await customer.save();
    }
    return customer;
  }

  try {
    customer = await Customer.create({
      businessId,
      name: profileName || `WhatsApp ${normalizeWhatsAppPhone(waId)}`,
      phone: e164,
      whatsappNumber: e164,
      waProfileName: profileName,
      source: "whatsapp",
      whatsappOptIn: true,
      whatsappOptInAt: new Date(),
      whatsappOptInSource: "whatsapp_inbound",
      consentGiven: true,
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    customer = await Customer.findOne({
      businessId,
      status: { $ne: "deleted" },
      deletedAt: null,
      $or: [{ phone: e164 }, { whatsappNumber: e164 }],
    });
    if (!customer) throw error;
  }

  return customer;
};

const recoverInboundEffects = async ({ business, customer, log }) => {
  const text = normalizeInboundText(log.content);
  const timestamp = log.sentAt || new Date();
  await reopenResolvedConversation(business._id, customer._id);
  await Customer.updateOne(
    { _id: customer._id, businessId: business._id, "interactions.messageId": { $ne: log.waMessageId } },
    { $max: { lastInteraction: timestamp, "engagement.lastMessageAt": timestamp }, $push: { interactions: { type: "whatsapp_replied", messageId: log.waMessageId, timestamp } } },
  );
  if (OPT_OUT_KEYWORDS.has(text) || OPT_IN_KEYWORDS.has(text)) {
    const out = OPT_OUT_KEYWORDS.has(text);
    await Customer.updateOne(
      { _id: customer._id, businessId: business._id, $or: [{ whatsappConsentMessageAt: { $lt: timestamp } }, { whatsappConsentMessageAt: { $exists: false } }] },
      { $set: out ? { optedOut: true, whatsappOptIn: false, optedOutAt: timestamp, optOutReason: "user_request", whatsappConsentMessageAt: timestamp } : { optedOut: false, whatsappOptIn: true, whatsappOptInAt: timestamp, whatsappOptInSource: "whatsapp_inbound", optedOutAt: null, optOutReason: null, waOptOutCategories: [], whatsappConsentMessageAt: timestamp } },
    );
  }
  // Recover local state only. An interrupted automation may already have sent
  // externally, so replay must never automatically execute it a second time.
  await MessageLog.updateOne({ _id: log._id, businessId: business._id }, { $set: { inboundEffectsPending: false, requiredHumanIntervention: !OPT_OUT_KEYWORDS.has(text) && !OPT_IN_KEYWORDS.has(text) } });
  publishBusinessEvent(business._id, "message.updated", buildMessageEventData(log, { action: "recovered_inbound" }));
};

const processInboundMessage = async ({ business, value, message }) => {
  const contact = value.contacts?.find((item) => item.wa_id === message.from);
  const customer = await findOrCreateCustomer({
    businessId: business._id,
    contact,
    from: message.from,
  });

  const existing = await MessageLog.findOne({ waMessageId: message.id });
  if (existing) {
    if (String(existing.businessId) !== String(business._id)) throw new AppError("Inbound message belongs to a different business", 409);
    const media = inboundMedia(message);
    if (media?.providerId && !existing.media?.providerId) {
      await MessageLog.updateOne(
        { _id: existing._id, businessId: business._id, "media.providerId": { $in: [null, ""] } },
        { $set: { media, contentType: "media" } },
      );
      existing.media = media;
      existing.contentType = "media";
      publishBusinessEvent(business._id, "message.updated", buildMessageEventData(existing, { action: "recovered_media" }));
    }
    if (existing.inboundEffectsPending === true) {
      await recoverInboundEffects({ business, customer, log: existing });
      return { action: "recovered_inbound", messageId: existing._id };
    }
    await recordWebhookEvent(business._id, "inbound_duplicate", {
      waMessageId: message.id,
      from: message.from,
      type: message.type,
    });
    return { action: "duplicate_inbound", messageId: existing._id };
  }

  const timestamp = message.timestamp
    ? new Date(Number(message.timestamp) * 1000)
    : new Date();

  const content = extractTextContent(message);
  const normalizedText = normalizeInboundText(content);
  const isOptOut = OPT_OUT_KEYWORDS.has(normalizedText);
  const isOptIn = OPT_IN_KEYWORDS.has(normalizedText);

  let log;
  try {
    log = await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: message.context ? "inbound_reply" : "inbound",
      direction: "in",
      contentType: contentTypeForInbound(message.type),
      media: inboundMedia(message),
      content,
      status: "delivered",
      waMessageId: message.id,
      waBusinessPhone: value.metadata?.display_phone_number,
      waCustomerPhone: toE164PakistanPhone(message.from),
      sentAt: timestamp,
      context: message.context
        ? { replyToWaMessageId: message.context.id }
        : undefined,
      requiredHumanIntervention: !isOptOut && !isOptIn,
      isAutomated: false,
      inboundEffectsPending: true,
      aiMetadata: {
        intent: isOptOut ? "opt_out" : isOptIn ? "opt_in" : undefined,
        entities: [],
      },
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const duplicate = await MessageLog.findOne({ waMessageId: message.id });
    if (duplicate?.inboundEffectsPending === true && String(duplicate.businessId) === String(business._id)) {
      await recoverInboundEffects({ business, customer, log: duplicate });
      return { action: "recovered_inbound", messageId: duplicate._id };
    }
    return { action: "duplicate_inbound", messageId: duplicate?._id };
  }

  await reopenResolvedConversation(business._id, customer._id);

  // Make the message visible immediately; automation may call an external API
  // and should not hold up the inbox. Opt-in/out events are emitted after the
  // customer preferences have been updated below.
  if (!isOptOut && !isOptIn) {
    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(log, { action: "created_inbound" }),
    );
  }

  await Customer.updateOne(
    { _id: customer._id, "interactions.messageId": { $ne: message.id } },
    {
      $set: {
        lastInteraction: new Date(),
        "engagement.lastMessageAt": new Date(),
      },
      $push: {
        interactions: {
          type: "whatsapp_replied",
          messageId: message.id,
          timestamp,
        },
      },
    },
  );

  await recordWebhookEvent(business._id, "inbound_message", {
    waMessageId: message.id,
    from: message.from,
    type: message.type,
    customerId: customer._id,
    messageLogId: log._id,
  });

  if (isOptOut) {
    customer.optedOut = true;
    customer.whatsappOptIn = false;
    customer.optedOutAt = new Date();
    customer.optOutReason = "user_request";
    customer.whatsappConsentMessageAt = timestamp;
    await customer.save();
    await MessageLog.updateOne({ _id: log._id }, { $set: { inboundEffectsPending: false } });

    await recordWebhookEvent(business._id, "customer_opted_out", {
      customerId: customer._id,
      waMessageId: message.id,
      from: message.from,
    });

    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(log, { action: "customer_opted_out" }),
    );

    return { action: "customer_opted_out", messageId: log._id };
  }

  if (isOptIn) {
    customer.whatsappConsentMessageAt = timestamp;
    await customer.optIn();
    await MessageLog.updateOne({ _id: log._id }, { $set: { inboundEffectsPending: false } });

    await recordWebhookEvent(business._id, "customer_opted_in", {
      customerId: customer._id,
      waMessageId: message.id,
      from: message.from,
    });

    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(log, { action: "customer_opted_in" }),
    );

    return { action: "customer_opted_in", messageId: log._id };
  }

  await MessageLog.updateOne({ _id: log._id }, { $set: { inboundEffectsPending: false } });
  const automations = await processInboundAutomations({
    business,
    customer,
    inboundMessage: log,
    text: content,
  });

  return { action: "created_inbound", messageId: log._id, automations };
};

const processStatusUpdate = async ({ business, status, attempt = 0 }) => {
  const mappedStatus = STATUS_MAP[status.status];
  if (!mappedStatus) {
    await recordWebhookEvent(business._id, "status_ignored", {
      waMessageId: status.id,
      status: status.status,
    });
    return { action: "ignored_status", waMessageId: status.id };
  }

  const message = await MessageLog.findByWaMessageId(status.id);
  if (!message || String(message.businessId) !== String(business._id) || message.direction !== "out") {
    await recordWebhookEvent(business._id, "status_missing_message", {
      waMessageId: status.id,
      status: mappedStatus,
    });
    return { action: "missing_message", waMessageId: status.id };
  }

  const previousStatus = message.status;
  if (previousStatus === mappedStatus) {
    return {
      action: "duplicate_status",
      waMessageId: status.id,
      status: mappedStatus,
    };
  }

  const statusRank = { pending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };
  if ((statusRank[previousStatus] ?? -1) > (statusRank[mappedStatus] ?? -1) || (mappedStatus === "failed" && ["delivered", "read"].includes(previousStatus))) {
    return {
      action: "stale_status_ignored",
      waMessageId: status.id,
      status: mappedStatus,
      currentStatus: previousStatus,
    };
  }

  const updated = await message.updateFromWebhook({
    status: mappedStatus,
    timestamp: status.timestamp,
    error: status.errors?.[0],
  });
  if (updated === null) {
    if (attempt >= 3) throw new AppError("Message receipt changed concurrently. Retry the webhook.", 503);
    return processStatusUpdate({ business, status, attempt: attempt + 1 });
  }

  if (previousStatus !== mappedStatus) {
    const inc = {};
    if (mappedStatus === "delivered") inc["whatsapp.messages.delivered"] = 1;
    if (mappedStatus === "read") inc["whatsapp.messages.read"] = 1;
    if (mappedStatus === "failed") inc["whatsapp.messages.failed"] = 1;

    if (Object.keys(inc).length > 0) {
      await Business.updateOne({ _id: business._id }, { $inc: inc });
    }
  }

  await recordWebhookEvent(business._id, "status_update", {
    waMessageId: status.id,
    previousStatus,
    status: mappedStatus,
    conversationId: status.conversation?.id,
    pricingCategory: status.pricing?.category,
    billable: status.pricing?.billable,
  });

  publishBusinessEvent(
    business._id,
    "message.updated",
    buildMessageEventData(message, { action: "updated_status" }),
  );

  return {
    action: "updated_status",
    waMessageId: status.id,
    status: mappedStatus,
  };
};

export const processWhatsAppWebhook = async (payload = {}) => {
  if (payload.object !== "whatsapp_business_account") {
    return { processed: 0, ignored: 1, results: [] };
  }

  const results = [];
  let ignored = 0;

  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "messages") {
        ignored += 1;
        continue;
      }

      const businesses = await findBusinessesFromChange(change);
      if (!businesses.length) {
        ignored += 1;
        results.push({ action: "business_not_found" });
        continue;
      }

      const value = change.value || {};
      for (const status of value.statuses || []) {
        const message = await MessageLog.findByWaMessageId(status.id);
        const business = message && businesses.find(
          (item) => String(item._id) === String(message.businessId),
        );
        if (business) {
          results.push(await processStatusUpdate({ business, status }));
        } else if (!message && businesses.length === 1) {
          results.push(await processStatusUpdate({ business: businesses[0], status }));
        } else {
          results.push({ action: "missing_message", waMessageId: status.id });
        }
      }
      if ((value.messages || []).length && businesses.length > 1) {
        throw new AppError("WhatsApp phone number is connected to multiple businesses. Resolve the duplicate connection before processing inbound messages.", 409);
      }
      for (const message of value.messages || []) {
        results.push(await processInboundMessage({ business: businesses[0], value, message }));
      }
    }
  }

  return {
    processed: results.length,
    ignored,
    results,
  };
};
