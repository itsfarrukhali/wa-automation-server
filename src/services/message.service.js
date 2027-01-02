import mongoose from "mongoose";
import { searchInbox, messageSearchFilter, conversationDateFilter } from "./inboxSearch.service.js";
import Business from "../models/business/business.model.js";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";
import Conversation from "../models/conversation.model.js";
import { inspectMedia } from "../utils/whatsapp/mediaPolicy.utils.js";
import { uploadWhatsAppMedia, downloadWhatsAppMedia } from "../utils/whatsapp/mediaHandler.utils.js";
import { getMyBusiness } from "./business.service.js";
import { resolveReplyContext, attachReplyPreviews } from "./messageReply.service.js";
import { resolveWhatsAppMessagingCredentials } from "./whatsappCredentials.service.js";
import { incrementTemplateUsageByName } from "./template.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import {
  buildMessageEventData,
  publishBusinessEvent,
} from "./realtime.service.js";
import {
  buildTemplatePayload,
  buildTextPayload,
  normalizeWhatsAppPhone,
  sendWhatsAppMessage,
} from "../utils/whatsapp/sendMessage.utils.js";

const MAX_TEXT_LENGTH = 4096;
const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PLAN_LIMITS = {
  free: 500,
  starter: 2000,
  growth: 10000,
  enterprise: -1,
};

const getBusinessWithSecrets = (userId) =>
  getMyBusiness(
    userId,
    "+whatsapp.accessToken +whatsapp.webhookVerifyToken +whatsapp.wabaId",
  );

const ensureObjectId = (id, label) => {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(`Invalid ${label}`, 422);
  }
};

const getCustomerForBusiness = async (businessId, customerId) => {
  ensureObjectId(customerId, "customer ID");

  const customer = await Customer.findOne({
    _id: customerId,
    businessId,
    status: { $ne: "deleted" },
    deletedAt: null,
  });

  if (!customer) throw new AppError("Customer not found", 404);
  if (!customer.whatsappOptIn || customer.optedOut) {
    throw new AppError("Customer has not opted in to WhatsApp messages.", 403);
  }

  return customer;
};

const assertCanSendMessage = (business) => {
  const currentPlan = business.plan?.currentPlan || "free";
  const limit =
    business.plan?.limits?.monthlyMessages ?? DEFAULT_PLAN_LIMITS[currentPlan] ?? 0;
  const used = business.plan?.usage?.messagesThisMonth ?? 0;

  if (limit !== -1 && used >= limit) {
    throw new AppError(
      `Monthly WhatsApp message limit reached for the ${business.plan?.currentPlan || "free"} plan.`,
      403,
    );
  }
};

const assertCustomerServiceWindowOpen = async (businessId, customerId) => {
  const windowOpenedAt = new Date(Date.now() - CUSTOMER_SERVICE_WINDOW_MS);
  const recentInbound = await MessageLog.exists({
    businessId,
    customerId,
    direction: "in",
    sentAt: { $gte: windowOpenedAt },
  });

  if (!recentInbound) {
    throw new AppError(
      "The 24-hour customer service window is closed. Send an approved WhatsApp template instead.",
      422,
    );
  }
};

const incrementBusinessMessageUsage = async (businessId, metric = "total") => {
  const inc = {
    "whatsapp.messages.total": 1,
    "whatsapp.messages.thisMonth": 1,
    "whatsapp.messages.today": 1,
  };

  if (metric === "total") inc["plan.usage.messagesThisMonth"] = 1;
  if (metric === "failed") inc["whatsapp.messages.failed"] = 1;
  if (metric === "delivered") inc["whatsapp.messages.delivered"] = 1;
  if (metric === "read") inc["whatsapp.messages.read"] = 1;

  await Business.updateOne({ _id: businessId }, { $inc: inc });
};

const createPendingOutboundLog = async ({
  business,
  customer,
  userId,
  type,
  contentType,
  content,
  template,
  context,
}) => {
  return MessageLog.create({
    businessId: business._id,
    customerId: customer._id,
    staffId: userId,
    type,
    direction: "out",
    contentType,
    content,
    template,
    context,
    status: "pending",
    isAutomated: type !== "manual",
    waBusinessPhone: business.whatsapp?.displayPhoneNumber,
    waCustomerPhone: customer.whatsappNumber || customer.phone,
  });
};

const markOutboundFailed = async (message, error) => {
  message.status = "failed";
  message.errorCode = error?.meta?.code ? String(error.meta.code) : undefined;
  message.errorMessage = error.message;
  message.failureReason = error.message;
  await message.save();
  await incrementBusinessMessageUsage(message.businessId, "failed");
};

const markOutboundSent = async (message, response) => {
  const waMessageId = response?.messages?.[0]?.id;
  if (waMessageId) message.waMessageId = waMessageId;
  message.status = "sent";
  message.sentAt = new Date();
  await message.save();
  await incrementBusinessMessageUsage(message.businessId);
};

export const sendTextMessage = async (userId, data) => {
  const business = await getBusinessWithSecrets(userId);
  assertCanSendMessage(business);

  const customer = await getCustomerForBusiness(business._id, data.customerId);
  const recipient = customer.whatsappNumber || customer.phone;
  const text = String(data.text || "").trim();

  if (!text) throw new AppError("text is required.", 422);
  if (text.length > MAX_TEXT_LENGTH) {
    throw new AppError(`text cannot exceed ${MAX_TEXT_LENGTH} characters.`, 422);
  }

  await assertCustomerServiceWindowOpen(business._id, customer._id);

  const context = await resolveReplyContext(business._id, customer._id, data.replyToMessageId);

  const message = await createPendingOutboundLog({
    business,
    customer,
    userId,
    type: data.type || "manual",
    contentType: "text",
    content: text,
    context,
  });

  try {
    const response = await sendWhatsAppMessage({
      ...resolveWhatsAppMessagingCredentials(business),
      payload: buildTextPayload({
        to: recipient,
        text,
        previewUrl: data.previewUrl,
        replyToWaMessageId: context?.replyToWaMessageId,
      }),
    });
    if (context && !response?.messages?.[0]?.id) throw new AppError("WhatsApp did not confirm this quoted reply. Check the conversation before retrying.", 502);
    await markOutboundSent(message, response);
    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(message),
    );
    return message;
  } catch (error) {
    await markOutboundFailed(message, error);
    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(message),
    );
    throw error;
  }
};

export const sendTemplateMessage = async (userId, data) => {
  if (data.replyToMessageId !== undefined) throw new AppError("Quoted replies use text or attachments inside the customer service window.", 422);
  const business = await getBusinessWithSecrets(userId);
  assertCanSendMessage(business);

  const customer = await getCustomerForBusiness(business._id, data.customerId);
  const recipient = customer.whatsappNumber || customer.phone;
  const language = data.language || "en_US";
  const approvedTemplate = business.whatsapp?.templates?.find(
    (template) =>
      template.name === data.templateName &&
      template.language === language &&
      template.status === "APPROVED",
  );

  if (!approvedTemplate) {
    throw new AppError(
      "Select a WhatsApp template that is approved in Meta and synced to Zario.",
      422,
    );
  }

  const message = await createPendingOutboundLog({
    business,
    customer,
    userId,
    type: data.type || "manual",
    contentType: "template",
    content: data.templateName,
    template: {
      name: data.templateName,
      language,
      components: data.components || [],
    },
  });

  try {
    const response = await sendWhatsAppMessage({
      ...resolveWhatsAppMessagingCredentials(business),
      payload: buildTemplatePayload({
        to: recipient,
        templateName: data.templateName,
        language,
        components: data.components,
      }),
    });
    await markOutboundSent(message, response);
    await incrementTemplateUsageByName({
      businessId: business._id,
      name: data.templateName,
      language,
    });
    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(message),
    );
    return message;
  } catch (error) {
    await markOutboundFailed(message, error);
    publishBusinessEvent(
      business._id,
      "message.updated",
      buildMessageEventData(message),
    );
    throw error;
  }
};

export const sendMediaMessage = async (userId, data, file) => {
  const business = await getBusinessWithSecrets(userId);
  assertCanSendMessage(business);
  const customer = await getCustomerForBusiness(business._id, data.customerId);
  await assertCustomerServiceWindowOpen(business._id, customer._id);
  const caption = String(data.caption || "").trim();
  if (caption.length > 1024) throw new AppError("Attachment captions cannot exceed 1024 characters.", 422);
  const media = await inspectMedia(file?.buffer, { mimeType: file?.mimetype, filename: file?.originalname });
  if (media.type === "audio" && caption) throw new AppError("Audio attachments do not support captions. Send the text separately.", 422);
  const credentials = resolveWhatsAppMessagingCredentials(business);
  const context = await resolveReplyContext(business._id, customer._id, data.replyToMessageId);
  const message = await createPendingOutboundLog({ business, customer, userId, type: "manual", contentType: "media", content: caption, context });
  message.media = media;
  await message.save();
  try {
    message.media.providerId = await uploadWhatsAppMedia({ ...credentials, buffer: file.buffer, media });
    await message.save();
    const attachment = { id: message.media.providerId, ...(media.type === "document" ? { filename: media.filename } : {}), ...(caption ? { caption } : {}) };
    const response = await sendWhatsAppMessage({ ...credentials, payload: { messaging_product: "whatsapp", recipient_type: "individual", to: normalizeWhatsAppPhone(customer.whatsappNumber || customer.phone), type: media.type, [media.type]: attachment, ...(context ? { context: { message_id: context.replyToWaMessageId } } : {}) } });
    if (!response?.messages?.[0]?.id) throw new AppError("WhatsApp did not confirm this attachment message. Check the conversation before retrying.", 502);
    await markOutboundSent(message, response);
    publishBusinessEvent(business._id, "message.updated", buildMessageEventData(message));
    return message;
  } catch (error) {
    await markOutboundFailed(message, error);
    publishBusinessEvent(business._id, "message.updated", buildMessageEventData(message));
    throw error;
  }
};

export const getMessageMedia = async (userId, messageId) => {
  ensureObjectId(messageId, "message ID");
  const business = await getBusinessWithSecrets(userId);
  const message = await MessageLog.findOne({ _id: messageId, businessId: business._id, contentType: "media" });
  if (!message || !await Customer.exists({ _id: message.customerId, businessId: business._id, deletedAt: null, status: { $ne: "deleted" } })) throw new AppError("Message not found", 404);
  return downloadWhatsAppMedia({ ...resolveWhatsAppMessagingCredentials(business), media: message.media });
};

export const listMessages = async (
  userId,
  { page = 1, limit = 20, customerId, direction, status, search } = {},
) => {
  const business = await getMyBusiness(userId);
  const safePage = Number(page);
  const safeLimit = Number(limit);

  const filter = { businessId: business._id };
  if (customerId) {
    ensureObjectId(customerId, "customer ID");
    filter.customerId = customerId;
  }
  if (direction) filter.direction = direction;
  if (status) filter.status = status;
  if (search) filter.$text = { $search: search };

  const [messages, total, unread] = await Promise.all([
    MessageLog.find(filter)
      .sort({ sentAt: -1, _id: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate("customerId", "name phone whatsappNumber")
      .populate("staffId", "name"),
    MessageLog.countDocuments(filter),
    MessageLog.getUnreadCount(business._id),
  ]);

  return {
    messages,
    unread,
    pagination: {
      total,
      page: safePage,
      limit: safeLimit,
      pages: Math.ceil(total / safeLimit),
    },
  };
};

export const getInbox = searchInbox;

export const getConversationThread = async (
  userId,
  customerId,
  { before, beforeId, limit = 50, search, dateFrom, dateTo, anchorId } = {},
) => {
  ensureObjectId(customerId, "customer ID");
  const business = await getMyBusiness(userId);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  let timezone = business.timezone || "Asia/Karachi";
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { timezone = "UTC"; }
  const filter = {
    businessId: business._id,
    customerId,
    ...messageSearchFilter(search),
    ...conversationDateFilter({ dateFrom, dateTo }, timezone),
  };

  if (beforeId && !before) throw new AppError("A message cursor requires its timestamp.", 422);

  if (before) {
    if (beforeId) {
      ensureObjectId(beforeId, "message cursor");
      filter.$and = [{ $or: [{ sentAt: { $lt: new Date(before) } }, { sentAt: new Date(before), _id: { $lt: new mongoose.Types.ObjectId(beforeId) } }] }];
    } else filter.sentAt = { $lt: new Date(before) };
  }
  if (anchorId) {
    ensureObjectId(anchorId, "message anchor");
    if (before || search || dateFrom || dateTo) throw new AppError("Open a message anchor separately from search filters.", 422);
    filter._id = anchorId;
  }

  const customerFilter = {
    _id: customerId,
    businessId: business._id,
    status: { $ne: "deleted" },
    deletedAt: null,
  };
  const windowOpenedAt = new Date(Date.now() - CUSTOMER_SERVICE_WINDOW_MS);
  const [customer, results, recentInbound, conversation, totalMatched] = await Promise.all([
    Customer.findOne(customerFilter).select(
      "name phone whatsappNumber waProfileName optedOut whatsappOptIn whatsappOptInAt whatsappOptInSource",
    ),
    MessageLog.find(filter)
      .sort({ sentAt: -1, _id: -1 })
      .limit(safeLimit + 1)
      .populate(
        "customerId",
        "name phone whatsappNumber waProfileName optedOut whatsappOptIn",
      )
      .populate("staffId", "name"),
    MessageLog.exists({
      businessId: business._id,
      customerId,
      direction: "in",
      sentAt: { $gte: windowOpenedAt },
    }),
    Conversation.findOne({ businessId: business._id, customerId }).select("status assignedTo").populate("assignedTo", "name role").lean(),
    MessageLog.countDocuments({ businessId: business._id, customerId, ...messageSearchFilter(search), ...conversationDateFilter({ dateFrom, dateTo }, timezone), ...(anchorId ? { _id: anchorId } : {}) }),
  ]);

  if (!customer) throw new AppError("Customer not found", 404);
  if (anchorId && !results.length) throw new AppError("Message not found", 404);
  const messages = results.slice(0, safeLimit);

  return {
    customerId,
    customer,
    customerServiceWindowOpen: Boolean(recentInbound),
    conversation: conversation || { status: "open", assignedTo: null },
    messages: await attachReplyPreviews(messages, business._id, customerId),
    searchTimezone: timezone,
    totalMatched,
    hasMore: results.length > safeLimit,
    nextBefore: messages.at(-1)?.sentAt || null,
    nextBeforeId: messages.at(-1)?._id || null,
  };
};

export const getMessage = async (userId, messageId) => {
  ensureObjectId(messageId, "message ID");
  const business = await getMyBusiness(userId);

  const message = await MessageLog.findOne({
    _id: messageId,
    businessId: business._id,
  })
    .populate("customerId", "name phone whatsappNumber")
    .populate("staffId", "name");

  if (!message) throw new AppError("Message not found", 404);
  return message;
};

export const markMessageRead = async (userId, messageId) => {
  const message = await getMessage(userId, messageId);
  return message.markAsRead(userId);
};

export const markConversationRead = async (userId, customerId) => {
  ensureObjectId(customerId, "customer ID");
  const business = await getMyBusiness(userId);
  const readAt = new Date();

  const result = await MessageLog.updateMany(
    {
      businessId: business._id,
      customerId,
      direction: "in",
      $or: [
        { requiredHumanIntervention: true },
        {
          readReceipts: {
            $not: { $elemMatch: { readerType: "staff" } },
          },
        },
      ],
    },
    {
      $set: {
        status: "read",
        requiredHumanIntervention: false,
      },
      $push: {
        readReceipts: {
          readAt,
          readerType: "staff",
          readerId: userId,
        },
      },
    },
  );

  return { updated: result.modifiedCount };
};

export const getMessageAnalytics = async (
  userId,
  { dateFrom, dateTo } = {},
) => {
  const business = await getMyBusiness(userId);
  const endDate = dateTo ? new Date(dateTo) : new Date();
  const startDate = dateFrom
    ? new Date(dateFrom)
    : new Date(endDate.getTime() - 30 * 24 * 60 * 60 * 1000);

  const analytics = await MessageLog.getAnalytics(
    business._id.toString(),
    startDate,
    endDate,
  );

  return {
    dateFrom: startDate,
    dateTo: endDate,
    analytics,
    normalizedTestPhoneExample: normalizeWhatsAppPhone("+92 300 1234567"),
  };
};
