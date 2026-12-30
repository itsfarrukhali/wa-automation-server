import mongoose from "mongoose";
import { audienceFilter } from "./customerAudience.service.js";
import Business from "../models/business/business.model.js";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";
import Conversation from "../models/conversation.model.js";
import User from "../models/user.model.js";
import { getMyBusiness } from "./business.service.js";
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
  if (!customer.whatsappOptIn) {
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

  const message = await createPendingOutboundLog({
    business,
    customer,
    userId,
    type: data.type || "manual",
    contentType: "text",
    content: text,
  });

  try {
    const response = await sendWhatsAppMessage({
      ...resolveWhatsAppMessagingCredentials(business),
      payload: buildTextPayload({
        to: recipient,
        text,
        previewUrl: data.previewUrl,
      }),
    });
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

export const getInbox = async (
  userId,
  { limit = 50, status = "all", search, conversationStatus = "all", assignment = "all", labelId, segmentId } = {},
) => {
  const business = await getMyBusiness(userId);
  const safeLimit = Number(limit);
  const filter = { businessId: business._id };
  if (labelId || segmentId) filter.customerId = { $in: await Customer.find({ businessId: business._id, deletedAt: null, status: { $ne: "deleted" }, ...await audienceFilter(business._id, { labelId, segmentId }) }).distinct("_id") };

  if (search) {
    filter.$text = { $search: search };
  }

  const match = {};
  if (status === "unread") match.unreadCount = { $gt: 0 };
  if (status === "needs_human") match.needsHuman = true;
  if (conversationStatus !== "all") match["conversation.status"] = conversationStatus;
  if (assignment === "mine") match["conversation.assignedTo"] = new mongoose.Types.ObjectId(userId);
  if (assignment === "unassigned") match["conversation.assignedTo"] = null;

  const [result] = await MessageLog.aggregate([
    { $match: filter },
    { $sort: { sentAt: -1, _id: -1 } },
    { $group: {
      _id: "$customerId",
      lastMessage: { $first: "$$ROOT" },
      unreadCount: { $sum: { $cond: [{ $and: [
        { $eq: ["$direction", "in"] },
        { $eq: [{ $size: { $filter: { input: { $ifNull: ["$readReceipts", []] }, as: "receipt", cond: { $eq: ["$$receipt.readerType", "staff"] } } } }, 0] },
      ] }, 1, 0] } },
    } },
    { $lookup: { from: Customer.collection.name, localField: "_id", foreignField: "_id", as: "customer" } },
    { $unwind: "$customer" },
    { $lookup: { from: Conversation.collection.name, let: { customer: "$_id" }, pipeline: [
      { $match: { $expr: { $and: [{ $eq: ["$businessId", business._id] }, { $eq: ["$customerId", "$$customer"] }] } } },
      { $limit: 1 },
    ], as: "conversation" } },
    { $set: {
      conversation: { $ifNull: [{ $first: "$conversation" }, { status: "open", assignedTo: null }] },
      lastMessageAt: { $ifNull: ["$lastMessage.sentAt", "$lastMessage.createdAt"] },
      needsHuman: { $and: [{ $eq: ["$lastMessage.direction", "in"] }, { $eq: ["$lastMessage.requiredHumanIntervention", true] }] },
    } },
    { $match: match },
    { $sort: { lastMessageAt: -1, _id: -1 } },
    { $facet: { total: [{ $count: "count" }], items: [
      { $limit: safeLimit },
      { $lookup: { from: User.collection.name, localField: "conversation.assignedTo", foreignField: "_id", as: "assignee" } },
      { $set: { conversation: {
        status: "$conversation.status",
        assignedTo: { $cond: [{ $gt: [{ $size: "$assignee" }, 0] }, {
          _id: { $first: "$assignee._id" }, name: { $first: "$assignee.name" }, role: { $first: "$assignee.role" },
        }, null] },
      } } },
      { $project: {
        customer: { _id: 1, name: 1, phone: 1, whatsappNumber: 1, waProfileName: 1, optedOut: 1, whatsappOptIn: 1 },
        lastMessage: 1, lastMessageAt: 1, unreadCount: 1, needsHuman: 1,
        conversation: 1,
      } },
    ] } },
  ]);
  return { conversations: result.items, total: result.total[0]?.count || 0 };
};

export const getConversationThread = async (
  userId,
  customerId,
  { before, limit = 50 } = {},
) => {
  ensureObjectId(customerId, "customer ID");
  const business = await getMyBusiness(userId);
  const safeLimit = Number(limit);
  const filter = {
    businessId: business._id,
    customerId,
  };

  if (before) {
    filter.sentAt = { $lt: new Date(before) };
  }

  const customerFilter = {
    _id: customerId,
    businessId: business._id,
    status: { $ne: "deleted" },
    deletedAt: null,
  };
  const windowOpenedAt = new Date(Date.now() - CUSTOMER_SERVICE_WINDOW_MS);
  const [customer, messages, recentInbound, conversation] = await Promise.all([
    Customer.findOne(customerFilter).select(
      "name phone whatsappNumber waProfileName optedOut whatsappOptIn whatsappOptInAt whatsappOptInSource",
    ),
    MessageLog.find(filter)
      .sort({ sentAt: -1, _id: -1 })
      .limit(safeLimit)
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
  ]);

  if (!customer) throw new AppError("Customer not found", 404);

  return {
    customerId,
    customer,
    customerServiceWindowOpen: Boolean(recentInbound),
    conversation: conversation || { status: "open", assignedTo: null },
    messages,
    nextBefore: messages.at(-1)?.sentAt || null,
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
