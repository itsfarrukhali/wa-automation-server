import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { audienceFilter } from "./customerAudience.service.js";
import { deliveryMetrics, summarizeCampaignMessages, withDeliveryMetrics } from "./campaignReporting.service.js";
import { ATTRIBUTION_DAYS, listCampaignOutcomes, summarizeCampaignOutcomes, outcomeMetrics } from "./campaignAttribution.service.js";
import { campaignFinance } from "./campaignFinance.service.js";
import { isMoney, roundMoney } from "../utils/helpers/money.utils.js";
import { redactSecretsFromText } from "../utils/security/redactSecrets.utils.js";
import { buildMessageEventData, publishBusinessEvent } from "./realtime.service.js";
import Business from "../models/business/business.model.js";
import Campaign from "../models/campaign.model.js";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";
import { getMyBusiness } from "./business.service.js";
import { resolveWhatsAppMessagingCredentials } from "./whatsappCredentials.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import {
  buildTemplatePayload,
  buildTextPayload,
  sendWhatsAppMessage,
  normalizeWhatsAppPhone,
} from "../utils/whatsapp/sendMessage.utils.js";

const DEFAULT_LIMIT = 25;
const MAX_CAMPAIGN_MESSAGE_LENGTH = 1024;
const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

// Snapshot only approved template content; a campaign draft is never template content.
const templateContent = (campaign, template) => {
  const parts = (template?.components || []).filter((part) =>
    ["HEADER", "BODY", "FOOTER"].includes(String(part.type).toUpperCase()) && part.text,
  );
  if (!parts.length) return `WhatsApp template: ${campaign.whatsappTemplate.templateName} (${campaign.whatsappTemplate.language || "en"})`;
  return parts.map((part) => {
    const supplied = (campaign.whatsappTemplate.components || []).find(
      (item) => String(item.type).toUpperCase() === String(part.type).toUpperCase(),
    );
    return part.text.replace(/{{\s*([^{}]+?)\s*}}/g, (_match, key) => {
      const parameters = supplied?.parameters || [];
      const parameter = /^\d+$/.test(key) ? parameters[Number(key) - 1] : parameters.find((item) => item.parameter_name === key);
      if (parameter?.type !== "text" || typeof parameter.text !== "string") {
        throw new AppError("This template requires parameters. Configure its parameters or select a template without variables.", 422);
      }
      return parameter.text;
    });
  }).join("\n\n");
};

const hasOpenServiceWindow = (businessId, customerId) => MessageLog.exists({
  businessId, customerId, direction: "in",
  sentAt: { $gte: new Date(Date.now() - CUSTOMER_SERVICE_WINDOW_MS), $lte: new Date() },
});
const CAMPAIGN_TYPE_TO_MESSAGE_TYPE = {
  winback: "campaign_winback",
  birthday: "campaign_birthday",
  promo: "campaign_promo",
  review: "campaign_review",
  announcement: "campaign_announcement",
  seasonal: "campaign_announcement",
  follow_up: "campaign_review",
  reminder: "campaign_announcement",
};

const ensureObjectId = (id, label) => {
  if (!mongoose.isValidObjectId(id)) {
    throw new AppError(`Invalid ${label}`, 422);
  }
};

const getBusinessWithSecrets = (userId) =>
  getMyBusiness(userId, "+whatsapp.accessToken +whatsapp.wabaId");

const getCampaignForBusiness = async (businessId, campaignId) => {
  ensureObjectId(campaignId, "campaign ID");

  const campaign = await Campaign.findOne({ _id: campaignId, businessId });
  if (!campaign) throw new AppError("Campaign not found", 404);
  return campaign;
};

const assertCampaignPlanLimit = async (business) => {
  const limit = business.plan?.limits?.campaigns ?? 0;
  if (limit === -1) return;

  const activeCount = await Campaign.countDocuments({
    businessId: business._id,
    status: { $nin: ["cancelled", "completed", "failed"] },
  });

  if (activeCount >= limit) {
    throw new AppError(
      `Campaign limit reached for the ${business.plan?.currentPlan || "free"} plan.`,
      403,
    );
  }
};

const getRemainingMonthlyMessages = (business) => {
  const limit = business.plan?.limits?.monthlyMessages ?? 0;
  const used = business.plan?.usage?.messagesThisMonth ?? 0;
  if (limit === -1) return Number.POSITIVE_INFINITY;
  return Math.max(limit - used, 0);
};

const buildTargetQuery = async (businessId, target = {}) => {
  const query = {
    businessId,
    status: "active",
    deletedAt: null,
    whatsappOptIn: true,
    optedOut: false,
  };
  Object.assign(query, await audienceFilter(businessId, target));

  const specificCustomers = target.specificCustomers || [];
  if (specificCustomers.length > 0) {
    query._id = { $in: specificCustomers };
  }

  const excluded = target.excludeCustomers || [];
  if (excluded.length > 0) {
    query._id = query._id || {};
    query._id.$nin = excluded;
  }

  const tags = target.tags || [];
  if (tags.length > 0 && !tags.includes("all")) {
    query.tags = { $in: tags };
  }

  const filters = target.filters || {};
  if (filters.minVisits !== undefined || filters.maxVisits !== undefined) {
    query.totalVisits = {};
    if (filters.minVisits !== undefined) query.totalVisits.$gte = filters.minVisits;
    if (filters.maxVisits !== undefined) query.totalVisits.$lte = filters.maxVisits;
  }
  if (filters.minSpent !== undefined || filters.maxSpent !== undefined) {
    query.totalSpent = {};
    if (filters.minSpent !== undefined) query.totalSpent.$gte = filters.minSpent;
    if (filters.maxSpent !== undefined) query.totalSpent.$lte = filters.maxSpent;
  }
  if (filters.lastVisitBefore || filters.lastVisitAfter) {
    query.lastVisit = {};
    if (filters.lastVisitBefore) {
      query.lastVisit.$lte = new Date(filters.lastVisitBefore);
    }
    if (filters.lastVisitAfter) {
      query.lastVisit.$gte = new Date(filters.lastVisitAfter);
    }
  }
  if (filters.gender && filters.gender !== "all") query.gender = filters.gender;
  if (filters.city) {
    query["address.city"] = new RegExp(`^${String(filters.city).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  }

  return query;
};

const findEligibleRecipients = async (businessId, target, limit = 5000) => {
  const customers = await Customer.find(await buildTargetQuery(businessId, target))
    .sort({ "engagement.score": -1, _id: 1 })
    .select("name phone whatsappNumber whatsappOptIn optedOut tags totalVisits totalSpent");
  const seen = new Set();
  const unique = customers.filter((customer) => {
    const phone = normalizeWhatsAppPhone(customer.whatsappNumber || customer.phone);
    if (!/^\d{10,15}$/.test(phone) || seen.has(phone)) return false;
    seen.add(phone);
    return true;
  });
  return unique.slice(0, Number(limit));
};

const personalize = (template, customer, business) => {
  return String(template || "")
    .replace(/{{name}}/g, customer.name || "Valued Customer")
    .replace(/{{business}}/g, business.name || "our business")
    .replace(/{{date}}/g, new Date().toLocaleDateString("en-PK"))
    .replace(/{{time}}/g, new Date().toLocaleTimeString("en-PK"));
};

const incrementBusinessMessageUsage = async (businessId, metric = "sent") => {
  const inc = {
    "whatsapp.messages.total": 1,
    "whatsapp.messages.thisMonth": 1,
    "whatsapp.messages.today": 1,
  };

  if (metric === "sent") inc["plan.usage.messagesThisMonth"] = 1;
  if (metric === "failed") inc["whatsapp.messages.failed"] = 1;

  await Business.updateOne({ _id: businessId }, { $inc: inc });
};

const createCampaignMessageLog = async ({
  business,
  campaign,
  customer,
  userId,
  content,
  contentType,
}) => {
  return MessageLog.create({
    businessId: business._id,
    customerId: customer._id,
    staffId: userId,
    campaignId: campaign._id,
    type: CAMPAIGN_TYPE_TO_MESSAGE_TYPE[campaign.type] || "campaign_announcement",
    direction: "out",
    contentType,
    content,
    template:
      contentType === "template"
        ? {
            name: campaign.whatsappTemplate?.templateName,
            language: campaign.whatsappTemplate?.language || "en",
            components: campaign.whatsappTemplate?.components || [],
            contentVerified: true,
          }
        : undefined,
    status: "pending",
    isAutomated: true,
    waBusinessPhone: business.whatsapp?.displayPhoneNumber,
    waCustomerPhone: customer.whatsappNumber || customer.phone,
  });
};

export const listCampaigns = async (
  userId,
  { page = 1, limit = 20, status, type, search } = {},
) => {
  const business = await getMyBusiness(userId);
  const safePage = Number(page);
  const safeLimit = Number(limit);
  const filter = { businessId: business._id };

  if (status) filter.status = status;
  if (type) filter.type = type;
  if (search) filter.$text = { $search: search };

  const [campaigns, total] = await Promise.all([
    Campaign.find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .populate("createdBy", "name email"),
    Campaign.countDocuments(filter),
  ]);

  return {
    campaigns: await withDeliveryMetrics(business._id, campaigns, business.settings?.currency || "PKR"),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      pages: Math.ceil(total / safeLimit),
    },
  };
};

export const createCampaign = async (userId, data) => {
  const business = await getMyBusiness(userId);
  await assertCampaignPlanLimit(business);

  const message = String(data.message || "").trim();
  if (!message) throw new AppError("message is required.", 422);
  if (message.length > MAX_CAMPAIGN_MESSAGE_LENGTH) {
    throw new AppError(
      `message cannot exceed ${MAX_CAMPAIGN_MESSAGE_LENGTH} characters.`,
      422,
    );
  }

  const recipients = await findEligibleRecipients(business._id, data.target, 1);
  const estimatedRecipients = (await findEligibleRecipients(business._id, data.target, Infinity)).length;

  const campaign = await Campaign.create({
    businessId: business._id,
    name: data.name,
    description: data.description,
    type: data.type,
    target: {
      ...(data.target || {}),
      estimatedRecipients,
    },
    message,
    whatsappTemplate: data.whatsappTemplate,
    variables: data.variables || [],
    media: data.media,
    schedule: data.schedule || { frequency: "once" },
    scheduledAt: data.scheduledAt || null,
    tags: data.tags || [],
    budget: data.budget,
    status: data.scheduledAt ? "scheduled" : "draft",
    createdBy: userId,
    metrics: {
      totalTargeted: estimatedRecipients,
      eligibleRecipients: estimatedRecipients,
    },
  });

  return {
    campaign,
    preview: {
      estimatedRecipients,
      sampleRecipients: recipients.map((customer) => ({
        id: customer._id,
        name: customer.name,
        phone: customer.whatsappNumber || customer.phone,
      })),
    },
  };
};

export const previewCampaignRecipients = async (
  userId,
  { campaignId, target, limit = DEFAULT_LIMIT } = {},
) => {
  const business = await getMyBusiness(userId);
  let targetConfig = target || {};

  if (campaignId) {
    const campaign = await getCampaignForBusiness(business._id, campaignId);
    targetConfig = campaign.target || {};
  }

  const [recipients, total] = await Promise.all([
    findEligibleRecipients(business._id, targetConfig, limit),
    findEligibleRecipients(business._id, targetConfig, Infinity).then((items) => items.length),
  ]);

  return {
    total,
    recipients: recipients.map((customer) => ({
      id: customer._id,
      name: customer.name,
      phone: customer.whatsappNumber || customer.phone,
      tags: customer.tags,
      totalVisits: customer.totalVisits,
      totalSpent: customer.totalSpent,
    })),
  };
};

export const getCampaign = async (userId, campaignId) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  return (await withDeliveryMetrics(business._id, [campaign], business.settings?.currency || "PKR"))[0];
};

export const getCampaignReport = async (userId, campaignId, { page = 1, limit = 20, status = "all" } = {}) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  const match = { businessId: business._id, campaignId: campaign._id, direction: "out" };
  if (status !== "all") match.status = status === "failed" ? { $in: ["failed", "bounced"] } : status;
  const safePage = Math.max(1, Number(page));
  const safeLimit = Math.min(100, Math.max(1, Number(limit)));
  const [messages, total, enriched] = await Promise.all([
    MessageLog.find(match).sort({ createdAt: -1, _id: -1 }).skip((safePage - 1) * safeLimit).limit(safeLimit).select("customerId waCustomerPhone status waMessageId sentAt deliveredAt readAt failedAt createdAt errorCode errorMessage failureReason").populate({ path: "customerId", match: { businessId: business._id }, select: "name" }).lean(),
    MessageLog.countDocuments(match),
    withDeliveryMetrics(business._id, [campaign], business.settings?.currency || "PKR"),
  ]);
  return {
    attributionDays: ATTRIBUTION_DAYS,
    finance: enriched[0].finance,
    metrics: enriched[0].metrics,
    messages: messages.map((message) => ({
      _id: message._id, customerId: message.customerId?._id || null,
      customerName: message.customerId?.name || "Unavailable customer",
      phone: message.waCustomerPhone || "Unavailable number", status: message.status,
      sentAt: message.sentAt, deliveredAt: message.deliveredAt, readAt: message.readAt,
      failedAt: message.failedAt, createdAt: message.createdAt,
      errorCode: message.errorCode,
      failureReason: ["failed", "bounced"].includes(message.status) ? redactSecretsFromText(message.failureReason || message.errorMessage || "No failure reason was provided by WhatsApp.").slice(0, 1000) : undefined,
    })),
    pagination: { page: safePage, limit: safeLimit, total, pages: Math.ceil(total / safeLimit) },
  };
};

export const getCampaignOutcomes = async (userId, campaignId, options = {}) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  return listCampaignOutcomes(business._id, campaign._id, {
    kind: options.kind || "replies", page: Math.max(1, Number(options.page) || 1), limit: Math.min(100, Math.max(1, Number(options.limit) || 10)),
  });
};

export const recordCampaignCost = async (userId, campaignId, { amount, notes = "" }) => {
  if (amount !== null && !isMoney(amount)) throw new AppError("Cost must be a non-negative amount with at most two decimal places, or null to clear it.", 422);
  if (typeof notes !== "string" || notes.length > 500) throw new AppError("Cost notes cannot exceed 500 characters.", 422);
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  await Campaign.updateOne({ _id: campaign._id, businessId: business._id }, { $set: { costRecord: { amount, notes: notes.trim(), currency: business.settings?.currency || "PKR", updatedAt: new Date(), updatedBy: userId } } }, { runValidators: true });
  return getCampaign(userId, campaignId);
};

export const updateCampaign = async (userId, campaignId, data) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);

  if (!["draft", "scheduled", "paused"].includes(campaign.status)) {
    throw new AppError("Only draft, scheduled, or paused campaigns can be edited.", 409);
  }

  const allowed = [
    "name",
    "description",
    "type",
    "target",
    "message",
    "whatsappTemplate",
    "variables",
    "media",
    "schedule",
    "scheduledAt",
    "tags",
    "budget",
  ];

  for (const field of allowed) {
    if (data[field] !== undefined) campaign[field] = data[field];
  }

  if (data.target !== undefined) {
    const estimatedRecipients = (await findEligibleRecipients(business._id, data.target, Infinity)).length;
    campaign.target.estimatedRecipients = estimatedRecipients;
    campaign.metrics.totalTargeted = estimatedRecipients;
    campaign.metrics.eligibleRecipients = estimatedRecipients;
  }

  if (data.scheduledAt !== undefined) {
    campaign.status = data.scheduledAt ? "scheduled" : "draft";
  }

  return campaign.save();
};

export const launchCampaign = async (
  userId,
  campaignId,
  { dryRun = false, sendMode = "text", allowPartial = false, limit, audienceHash } = {},
) => {
  const business = await getBusinessWithSecrets(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  if (!["text", "template"].includes(sendMode)) throw new AppError("Invalid campaign send mode.", 422);

  if (!["draft", "scheduled"].includes(campaign.status)) {
    throw new AppError(`Cannot launch a ${campaign.status} campaign.`, 409);
  }

  let approvedContent;
  if (sendMode === "template") {
    const templateName = campaign.whatsappTemplate?.templateName;
    const selectedTemplate = business.whatsapp?.templates?.find(
      (template) => template.name === templateName && template.language === (campaign.whatsappTemplate?.language || "en"),
    );
    if (!templateName || selectedTemplate?.status !== "APPROVED") {
      throw new AppError(
        "Select an approved WhatsApp template and sync its latest Meta status before launching.",
        422,
      );
    }
    approvedContent = templateContent(campaign, selectedTemplate);
  }

  const recipients = await findEligibleRecipients(
    business._id,
    campaign.target,
    limit || 5001,
  );
  if (recipients.length > 5000) throw new AppError("This campaign exceeds 5,000 recipients. Narrow the audience before launching.", 422);
  const currentHash = createHash("sha256").update(JSON.stringify({ updatedAt: campaign.updatedAt, sendMode, approvedContent, components: campaign.whatsappTemplate?.components, quota: [business.plan?.limits?.monthlyMessages, business.plan?.usage?.messagesThisMonth], recipients: recipients.map((customer) => [String(customer._id), customer.name, normalizeWhatsAppPhone(customer.whatsappNumber || customer.phone)]) })).digest("hex");
  if (audienceHash && audienceHash !== currentHash) throw new AppError("Campaign or audience changed. Preview the launch again before sending.", 409);

  if (recipients.length === 0) {
    throw new AppError("No eligible opted-in recipients found for this campaign.", 422);
  }

  if (sendMode === "text") {
    const openCustomerIds = await MessageLog.distinct("customerId", {
      businessId: business._id, customerId: { $in: recipients.map((customer) => customer._id) },
      direction: "in", sentAt: { $gte: new Date(Date.now() - CUSTOMER_SERVICE_WINDOW_MS), $lte: new Date() },
    });
    const open = new Set(openCustomerIds.map(String));
    const closed = recipients.filter((customer) => !open.has(String(customer._id))).length;
    if (closed) throw new AppError(`${closed} recipient(s) have no open 24-hour customer service window. Use an approved template or narrow the audience to customers who messaged you in the last 24 hours. No messages were sent.`, 422);
  }

  const remainingMessages = getRemainingMonthlyMessages(business);
  if (recipients.length > remainingMessages && !allowPartial) {
    throw new AppError(
      `Campaign needs ${recipients.length} messages but only ${remainingMessages} monthly messages remain.`,
      403,
    );
  }

  const sendableRecipients = recipients.slice(0, remainingMessages);
  const preview = sendableRecipients.map((customer) => ({
    customerId: customer._id,
    name: customer.name,
    phone: customer.whatsappNumber || customer.phone,
    message: sendMode === "template" ? approvedContent : personalize(campaign.message, customer, business),
  }));

  if (dryRun === true || dryRun === "true") {
    return {
      dryRun: true,
      audienceHash: currentHash,
      totalEligible: recipients.length,
      sendable: sendableRecipients.length,
      skippedForLimit: recipients.length - sendableRecipients.length,
      preview,
    };
  }

  const credentials = resolveWhatsAppMessagingCredentials(business);
  if (await MessageLog.exists({ businessId: business._id, campaignId: campaign._id, direction: "out" })) throw new AppError("This campaign already attempted delivery. Clone it to review and send a new campaign.", 409);
  const claim = await Campaign.updateOne({ _id: campaign._id, businessId: business._id, status: campaign.status, updatedAt: campaign.updatedAt }, { $set: { status: "sending", "execution.startedAt": new Date() } });
  if (!claim.modifiedCount) throw new AppError("Campaign changed or is already launching. Refresh its details.", 409);
  campaign.status = "sending";
  campaign.execution.startedAt = new Date();
  campaign.execution.sendMode = sendMode;
  campaign.metrics.totalTargeted = recipients.length;
  campaign.metrics.eligibleRecipients = recipients.length;
  campaign.messages = [];

  const results = [];
  const eligibilityQuery = await buildTargetQuery(business._id, campaign.target);

  for (const customer of sendableRecipients) {
    if (!await Customer.exists({ $and: [eligibilityQuery, { _id: customer._id }] })) {
      results.push({ customerId: customer._id, action: "skipped", reason: "Customer is no longer eligible." });
      continue;
    }
    if (sendMode === "text" && !await hasOpenServiceWindow(business._id, customer._id)) {
      results.push({ customerId: customer._id, action: "skipped", reason: "The 24-hour customer service window expired." });
      continue;
    }
    const text = sendMode === "template" ? approvedContent : personalize(campaign.message, customer, business);
    const recipient = customer.whatsappNumber || customer.phone;
    const contentType = sendMode === "template" ? "template" : "text";
    const log = await createCampaignMessageLog({
      business,
      campaign,
      customer,
      userId,
      content: text,
      contentType,
    });
    publishBusinessEvent(business._id, "message.created", buildMessageEventData(log));

    campaign.addMessage(customer._id, recipient, customer.name);
    campaign.messages.find((item) => String(item.customerId) === String(customer._id)).personalizedMessage = text;

    try {
      const response = await sendWhatsAppMessage({
        ...credentials,
        payload:
          sendMode === "template"
            ? buildTemplatePayload({
                to: recipient,
                templateName: campaign.whatsappTemplate?.templateName,
                language: campaign.whatsappTemplate?.language || "en",
                components: campaign.whatsappTemplate?.components || [],
              })
            : buildTextPayload({ to: recipient, text }),
      });

      const waMessageId = response?.messages?.[0]?.id;
      if (waMessageId) log.waMessageId = waMessageId;
      log.status = "sent";
      log.sentAt = new Date();
      await log.save();
      publishBusinessEvent(business._id, "message.updated", buildMessageEventData(log));

      const campaignMessage = campaign.messages.find(
        (item) => item.customerId.toString() === customer._id.toString(),
      );
      campaignMessage.status = "sent";
      campaignMessage.waMessageId = waMessageId;
      campaignMessage.sentAt = new Date();

      await incrementBusinessMessageUsage(business._id, "sent");
      await Customer.updateOne(
        { _id: customer._id },
        {
          $inc: { "engagement.totalMessagesSent": 1 },
          $set: { "engagement.lastMessageSent": new Date() },
          $push: {
            campaignHistory: {
              campaignId: campaign._id,
              sentAt: new Date(),
              status: "sent",
            },
          },
        },
      );

      results.push({
        customerId: customer._id,
        action: "sent",
        messageId: log._id,
        waMessageId,
      });
    } catch (error) {
      log.status = "failed";
      log.errorCode = error?.meta?.code ? String(error.meta.code) : undefined;
      log.errorMessage = error.message;
      log.failureReason = error.message;
      await log.save();
      publishBusinessEvent(business._id, "message.updated", buildMessageEventData(log));

      const campaignMessage = campaign.messages.find(
        (item) => item.customerId.toString() === customer._id.toString(),
      );
      campaignMessage.status = "failed";
      campaignMessage.errorMessage = error.message;
      campaignMessage.failedAt = new Date();

      await incrementBusinessMessageUsage(business._id, "failed");
      results.push({
        customerId: customer._id,
        action: "failed",
        messageId: log._id,
        reason: error.message,
      });
    }
  }

  campaign.calculateMetrics();
  campaign.status = campaign.metrics.failed === sendableRecipients.length ? "failed" : "completed";
  campaign.execution.completedAt = new Date();
  campaign.execution.duration =
    campaign.execution.completedAt.getTime() - campaign.execution.startedAt.getTime();
  await campaign.save();

  return {
    dryRun: false,
    campaign,
    totalEligible: recipients.length,
    processed: results.length,
    sent: results.filter((item) => item.action === "sent").length,
    failed: results.filter((item) => item.action === "failed").length,
    skippedForLimit: recipients.length - sendableRecipients.length,
    results,
  };
};

export const pauseCampaign = async (userId, campaignId) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  if (!["scheduled", "queued", "processing", "sending"].includes(campaign.status)) {
    throw new AppError("Only active campaigns can be paused.", 409);
  }
  campaign.status = "paused";
  return campaign.save();
};

export const resumeCampaign = async (userId, campaignId) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  if (campaign.status !== "paused") {
    throw new AppError("Only paused campaigns can be resumed.", 409);
  }
  campaign.status = campaign.scheduledAt && campaign.scheduledAt > new Date()
    ? "scheduled"
    : "draft";
  return campaign.save();
};

export const cancelCampaign = async (userId, campaignId, reason) => {
  const business = await getMyBusiness(userId);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  if (["completed", "cancelled"].includes(campaign.status)) {
    throw new AppError("Cannot cancel completed or already cancelled campaign.", 409);
  }
  campaign.status = "cancelled";
  campaign.failureReason = reason || "User cancelled";
  return campaign.save();
};

export const cloneCampaign = async (userId, campaignId, name) => {
  const business = await getMyBusiness(userId);
  await assertCampaignPlanLimit(business);
  const campaign = await getCampaignForBusiness(business._id, campaignId);
  const cloned = campaign.clone(name);
  cloned.createdBy = userId;
  cloned.businessId = business._id;
  return cloned.save();
};

export const getCampaignAnalytics = async (userId, { days = 30 } = {}) => {
  const business = await getMyBusiness(userId);
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - Number(days));

  // The reporting period follows attempted messages, even for older campaigns.
  const counts = await summarizeCampaignMessages({ businessId: business._id, createdAt: { $gte: startDate } });
  const outcomes = await summarizeCampaignOutcomes({ businessId: business._id, campaignId: { $ne: null }, createdAt: { $gte: startDate } });
  const campaigns = await Campaign.find({ businessId: business._id, _id: { $in: [...counts.keys()] } }).lean();
  const lifetimeCounts = await summarizeCampaignMessages({ businessId: business._id, campaignId: { $in: campaigns.map((campaign) => campaign._id) } });
  const currency = business.settings?.currency || "PKR";
  const periodReports = campaigns.map((campaign) => {
    const metrics = { ...campaign.metrics, ...deliveryMetrics(counts.get(String(campaign._id))), ...outcomeMetrics(outcomes.get(String(campaign._id))) };
    const complete = metrics.attempted === lifetimeCounts.get(String(campaign._id))?.attempted;
    const finance = campaignFinance(metrics, campaign, currency, complete);
    return { ...campaign, metrics: { ...metrics, cost: finance.cost, roi: finance.roi }, finance };
  });
  const totals = [...counts.values()].reduce(
    (acc, campaign) => {
      acc.campaigns += 1;
      acc.targeted += campaign.attempted;
      for (const key of ["attempted", "sent", "delivered", "read", "failed", "pending"]) acc[key] += campaign[key];
      return acc;
    },
    {
      campaigns: 0,
      targeted: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      revenue: 0,
      cost: 0,
      attempted: 0,
      pending: 0,
      recipientsReached: 0, responded: 0, replyMessages: 0, appointmentsBooked: 0, convertedCustomers: 0, completedBookings: 0,
      bookedValue: 0, grossReceived: 0, refunds: 0, outstanding: 0, excludedReceipts: 0,
    },
  );
  for (const row of outcomes.values()) {
    for (const key of ["recipientsReached", "responded", "replyMessages", "appointmentsBooked", "convertedCustomers", "completedBookings", "bookedValue", "grossReceived", "refunds", "revenue", "outstanding", "excludedReceipts"]) totals[key] += row[key];
  }
  for (const key of ["bookedValue", "grossReceived", "refunds", "revenue", "outstanding", "excludedReceipts"]) totals[key] = roundMoney(totals[key]);
  const unavailableCosts = periodReports.filter((campaign) => campaign.finance.cost === null);
  totals.knownCost = roundMoney(periodReports.reduce((sum, campaign) => sum + (campaign.finance.cost || 0), 0));
  totals.cost = unavailableCosts.length ? null : totals.knownCost;
  totals.netAfterCampaignCost = totals.cost === null ? null : roundMoney(totals.revenue - totals.cost);

  return {
    days: Number(days),
    currency,
    unavailableCostCampaigns: unavailableCosts.length,
    partialPeriodCostCampaigns: unavailableCosts.filter((campaign) => campaign.finance.costStatus === "partial_period").length,
    attributionDays: ATTRIBUTION_DAYS,
    totals,
    rates: {
      deliveryRate: totals.sent ? (totals.delivered / totals.sent) * 100 : 0,
      readRate: totals.sent ? (totals.read / totals.sent) * 100 : 0,
      failureRate: totals.attempted ? (totals.failed / totals.attempted) * 100 : 0,
      responseRate: totals.recipientsReached ? totals.responded / totals.recipientsReached * 100 : 0,
      conversionRate: totals.recipientsReached ? totals.convertedCustomers / totals.recipientsReached * 100 : 0,
      roi: totals.cost !== null && totals.cost > 0 ? roundMoney((totals.revenue - totals.cost) / totals.cost * 100) : null,
    },
    byStatus: campaigns.reduce((acc, campaign) => {
      acc[campaign.status] = (acc[campaign.status] || 0) + 1;
      return acc;
    }, {}),
    bestPerforming:
      periodReports
        .slice()
        .sort((a, b) => (b.metrics?.readRate || 0) - (a.metrics?.readRate || 0))[0] ||
      null,
  };
};
