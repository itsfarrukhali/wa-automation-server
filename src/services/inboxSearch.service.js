import mongoose from "mongoose";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";
import Conversation from "../models/conversation.model.js";
import InboxPreference from "../models/inboxPreference.model.js";
import User from "../models/user.model.js";
import { getMyBusiness } from "./business.service.js";
import { audienceFilter } from "./customerAudience.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import { publishBusinessEvent } from "./realtime.service.js";

export const literalSearch = (value) => {
  const text = String(value || "").trim();
  if (text.length > 100) throw new AppError("Search cannot exceed 100 characters.", 422);
  return text ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : null;
};
export const messageSearchFilter = (search, filesOnly = false) => {
  const regex = literalSearch(search);
  return {
    ...(filesOnly ? { contentType: "media" } : {}),
    ...(regex ? { $or: filesOnly
      ? [{ "media.filename": regex }, { "media.type": regex }, { content: regex }]
      : [{ content: regex }, { "media.filename": regex }, { "media.type": regex }] } : {}),
  };
};

export function conversationDateFilter({ dateFrom, dateTo }, timezone) {
  for (const date of [dateFrom, dateTo].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw new AppError("Use a valid YYYY-MM-DD date.", 422);
  }
  if (dateFrom && dateTo && dateFrom > dateTo) throw new AppError("From date must be before or equal to To date.", 422);
  const day = { $dateToString: { date: "$sentAt", format: "%Y-%m-%d", timezone } };
  const conditions = [...(dateFrom ? [{ $gte: [day, dateFrom] }] : []), ...(dateTo ? [{ $lte: [day, dateTo] }] : [])];
  return conditions.length ? { $expr: { $and: conditions } } : {};
}

export async function pinnedCustomers(businessId, userId) {
  const preference = await InboxPreference.findOne({ businessId, userId }).lean();
  const ids = preference?.pinnedCustomerIds || [];
  if (!ids.length) return [];
  const active = await Customer.find({ _id: { $in: ids }, businessId, deletedAt: null, status: { $ne: "deleted" } }).distinct("_id");
  const allowed = new Set(active.map(String));
  const stale = ids.filter(id => !allowed.has(String(id)));
  if (stale.length) await InboxPreference.updateOne({ businessId, userId }, { $pull: { pinnedCustomerIds: { $in: stale } } });
  return ids.filter(id => allowed.has(String(id)));
}

export async function setConversationPin(userId, customerId, pinned) {
  if (!mongoose.isValidObjectId(customerId) || typeof pinned !== "boolean") throw new AppError("Provide a valid customer and pin state.", 422);
  const business = await getMyBusiness(userId);
  if (!await Customer.exists({ _id: customerId, businessId: business._id, deletedAt: null, status: { $ne: "deleted" } })) throw new AppError("Customer not found", 404);
  await InboxPreference.init();
  const identity = { businessId: business._id, userId };
  await pinnedCustomers(business._id, userId);
  try { await InboxPreference.updateOne(identity, { $setOnInsert: { pinnedCustomerIds: [] } }, { upsert: true }); }
  catch (error) { if (error.code !== 11000) throw error; }
  const state = await InboxPreference.findOneAndUpdate({ ...identity, ...(pinned ? {
    $or: [{ pinnedCustomerIds: customerId }, { $expr: { $lt: [{ $size: "$pinnedCustomerIds" }, 3] } }],
  } : {}) }, pinned ? { $addToSet: { pinnedCustomerIds: customerId } } : { $pull: { pinnedCustomerIds: customerId } }, { returnDocument: "after", runValidators: true });
  if (!state) throw new AppError("You can pin up to 3 chats. Unpin one first.", 409);
  publishBusinessEvent(business._id, "message.updated", { customerId: String(customerId), action: "pins_updated" });
  return { pinnedCustomerIds: state.pinnedCustomerIds, pinLimit: 3 };
}

export async function searchInbox(userId, { limit = 50, page = 1, status = "all", search, searchScope = "all", conversationStatus = "all", assignment = "all", labelId, segmentId } = {}) {
  const business = await getMyBusiness(userId);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 50));
  const safePage = Math.max(1, Number(page) || 1);
  if (!["all", "contacts", "messages", "files"].includes(searchScope)) throw new AppError("Invalid search scope.", 422);
  const regex = literalSearch(search);
  const pins = await pinnedCustomers(business._id, userId);
  const customerFilter = { businessId: business._id, deletedAt: null, status: { $ne: "deleted" }, ...await audienceFilter(business._id, { labelId, segmentId }) };
  const contacts = regex ? [{ name: regex }, { waProfileName: regex }, { phone: regex }, { whatsappNumber: regex }] : [];
  if (regex && /^[+\d\s().-]+$/.test(String(search).trim())) {
    let digits = String(search).replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `92${digits.slice(1)}`;
    if (digits.length >= 3) {
      const phone = new RegExp(digits.split("").join("[\\s().+-]*"));
      contacts.push({ phone }, { whatsappNumber: phone });
    }
  }
  if (searchScope === "contacts" && regex) customerFilter.$or = contacts;
  const messageOwner = { $expr: { $and: [{ $eq: ["$businessId", business._id] }, { $eq: ["$customerId", "$$customer"] }] } };
  const match = {};
  if (status === "unread") match.unreadCount = { $gt: 0 };
  if (status === "needs_human") match.needsHuman = true;
  if (conversationStatus !== "all") match["conversation.status"] = conversationStatus;
  if (assignment === "mine") match["conversation.assignedTo"] = new mongoose.Types.ObjectId(userId);
  if (assignment === "unassigned") match["conversation.assignedTo"] = null;
  const historySearch = (regex && searchScope !== "contacts") || searchScope === "files";
  const pipeline = [
    { $match: customerFilter },
    { $lookup: { from: MessageLog.collection.name, let: { customer: "$_id" }, pipeline: [
      { $match: messageOwner }, { $sort: { sentAt: -1, _id: -1 } }, { $limit: 1 },
      { $project: { _id: 1, direction: 1, contentType: 1, content: 1, template: 1, status: 1, type: 1, campaignId: 1, sentAt: 1, createdAt: 1, customerId: 1, requiredHumanIntervention: 1, "media.type": 1, "media.filename": 1 } },
    ], as: "latest" } },
    { $lookup: { from: MessageLog.collection.name, let: { customer: "$_id" }, pipeline: [
      { $match: { ...messageOwner, direction: "in", readReceipts: { $not: { $elemMatch: { readerType: "staff" } } } } }, { $count: "count" },
    ], as: "unread" } },
    { $lookup: { from: Conversation.collection.name, let: { customer: "$_id" }, pipeline: [{ $match: messageOwner }, { $limit: 1 }], as: "state" } },
    { $set: {
      lastMessage: { $ifNull: [{ $first: "$latest" }, null] },
      conversation: { $ifNull: [{ $first: "$state" }, { status: "open", assignedTo: null }] },
      unreadCount: { $ifNull: [{ $first: "$unread.count" }, 0] },
      pinRank: { $indexOfArray: [pins, "$_id"] },
    } },
    { $set: { lastMessageAt: { $ifNull: ["$lastMessage.sentAt", "$createdAt"] }, isPinned: { $gte: ["$pinRank", 0] } } },
    { $set: { needsHuman: { $and: [{ $eq: ["$lastMessage.direction", "in"] }, { $eq: ["$lastMessage.requiredHumanIntervention", true] }] } } },
    ...(historySearch ? [{ $lookup: { from: MessageLog.collection.name, let: { customer: "$_id" }, pipeline: [
      { $match: { ...messageOwner, ...messageSearchFilter(search, searchScope === "files") } }, { $sort: { sentAt: -1, _id: -1 } }, { $limit: 1 },
      { $project: { _id: 1, content: 1, sentAt: 1, contentType: 1, "media.filename": 1, "media.type": 1 } },
    ], as: "matches" } }] : []),
    ...(regex && searchScope === "all" ? [{ $match: { $or: [...contacts, { "matches.0": { $exists: true } }] } }]
      : historySearch ? [{ $match: { "matches.0": { $exists: true } } }] : []),
    ...(!regex && searchScope !== "contacts" ? [{ $match: { $or: [{ lastMessage: { $ne: null } }, { isPinned: true }] } }] : []),
    { $match: match },
    { $sort: { isPinned: -1, pinRank: 1, lastMessageAt: -1, _id: -1 } },
    { $facet: { total: [{ $count: "count" }], items: [
      { $skip: (safePage - 1) * safeLimit }, { $limit: safeLimit },
      { $lookup: { from: User.collection.name, let: { assignee: "$conversation.assignedTo" }, pipeline: [
        { $match: { $expr: { $and: [{ $eq: ["$_id", "$$assignee"] }, { $or: [{ $eq: ["$businessId", business._id] }, { $eq: ["$_id", business.ownerId] }] }] } } },
        { $project: { name: 1, role: 1 } },
      ], as: "assignee" } },
      { $project: {
        _id: 0, customer: { _id: "$_id", name: "$name", phone: "$phone", whatsappNumber: "$whatsappNumber", waProfileName: "$waProfileName", optedOut: "$optedOut", whatsappOptIn: "$whatsappOptIn" },
        lastMessage: 1, lastMessageAt: 1, unreadCount: 1, needsHuman: 1, isPinned: 1,
        searchMatch: { $ifNull: [{ $first: "$matches" }, null] },
        conversation: { status: "$conversation.status", assignedTo: { $ifNull: [{ $first: "$assignee" }, null] } },
      } },
    ] } },
  ];
  const [result] = await Customer.aggregate(pipeline);
  const total = result.total[0]?.count || 0;
  return { conversations: result.items, total, pinnedCustomerIds: pins, pinLimit: 3, pagination: { page: safePage, limit: safeLimit, total, pages: Math.ceil(total / safeLimit), hasMore: safePage * safeLimit < total } };
}
