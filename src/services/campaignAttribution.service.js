import Booking from "../models/booking.model.js";
import Customer from "../models/customer.model.js";
import MessageLog from "../models/messagelog.model.js";

export const ATTRIBUTION_DAYS = 7;
const WINDOW_MS = ATTRIBUTION_DAYS * 86400000;
const SUCCESS_STATUSES = ["sent", "delivered", "read"];
const CONVERTED_STATUSES = ["pending", "confirmed", "arrived", "in_progress", "completed"];
const CONTROL_MESSAGE = /^\s*(?:stop|unsubscribe|opt\s*out|cancel|band(?:\s+karo)?|ruk\s+jao|start|subscribe|opt\s*in|resume)\s*$/i;

export const outcomeMetrics = (counts = {}) => {
  const result = { recipientsReached: 0, responded: 0, replyMessages: 0, appointmentsBooked: 0, convertedCustomers: 0, completedBookings: 0, bookedValue: 0, grossReceived: 0, refunds: 0, revenue: 0, outstanding: 0, excludedReceipts: 0, ...counts };
  return { ...result,
    responseRate: result.recipientsReached ? result.responded / result.recipientsReached * 100 : 0,
    conversionRate: result.recipientsReached ? result.convertedCustomers / result.recipientsReached * 100 : 0,
  };
};

// Select a send cohort first, but select the winning touch against ALL campaigns.
// Filtering competitors out before attribution would count one event twice.
const loadCohort = async (match) => {
  const sends = await MessageLog.find({ ...match, direction: "out", status: { $in: SUCCESS_STATUSES }, sentAt: { $lte: new Date() } })
    .select("_id campaignId customerId sentAt").lean();
  if (!sends.length) return null;
  const bounds = sends.reduce((range, send) => {
    const time = new Date(send.sentAt).getTime();
    return { from: Math.min(range.from, time), to: Math.max(range.to, time) };
  }, { from: Infinity, to: -Infinity });
  return {
    sends, messageIds: sends.map((send) => send._id),
    customerIds: [...new Map(sends.map((send) => [String(send.customerId), send.customerId])).values()],
    from: new Date(bounds.from), to: new Date(Math.min(Date.now(), bounds.to + WINDOW_MS)),
  };
};

const touchLookup = (eventTime, directReply = false) => [
  { $lookup: {
    from: MessageLog.collection.name,
    let: { tenant: "$businessId", customer: "$customerId", at: eventTime, replyTo: directReply ? { $ifNull: ["$context.replyToWaMessageId", null] } : null },
    pipeline: [
      { $match: { direction: "out", campaignId: { $ne: null }, status: { $in: SUCCESS_STATUSES }, $expr: { $and: [
        { $eq: ["$businessId", "$$tenant"] }, { $eq: ["$customerId", "$$customer"] },
        { $lte: ["$sentAt", "$$at"] }, { $gte: ["$sentAt", { $subtract: ["$$at", WINDOW_MS] }] },
        // A quoted non-campaign message must not fall back to another campaign.
        { $or: [{ $eq: ["$$replyTo", null] }, { $eq: ["$waMessageId", "$$replyTo"] }] },
      ] } } },
      { $sort: { sentAt: -1, _id: -1 } }, { $limit: 1 },
      { $project: { _id: 1, campaignId: 1, sentAt: 1 } },
    ], as: "touch",
  } },
  { $unwind: "$touch" },
];

const replyPipeline = (businessId, cohort) => [
  { $match: { businessId, customerId: { $in: cohort.customerIds }, direction: "in", sentAt: { $gte: cohort.from, $lte: cohort.to }, "aiMetadata.intent": { $nin: ["opt_out", "opt_in"] }, content: { $not: CONTROL_MESSAGE } } },
  ...touchLookup("$sentAt", true),
  { $match: { "touch._id": { $in: cohort.messageIds } } },
];

const bookingPipeline = (businessId, cohort) => [
  { $match: { businessId, customerId: { $in: cohort.customerIds }, createdAt: { $gte: cohort.from } } },
  // Follow the original booking, so rescheduling cannot create another
  // conversion or turn a pre-campaign booking into a campaign conversion.
  { $graphLookup: { from: Booking.collection.name, startWith: "$rescheduledFrom", connectFromField: "rescheduledFrom", connectToField: "_id", as: "ancestors", maxDepth: 30, restrictSearchWithMatch: { businessId } } },
  { $match: { $expr: { $and: [
    { $eq: [{ $size: "$ancestors" }, { $size: { $filter: { input: "$ancestors", as: "parent", cond: { $eq: ["$$parent.customerId", "$customerId"] } } } }] },
    { $or: [{ $eq: [{ $ifNull: ["$rescheduledFrom", null] }, null] }, { $in: ["$rescheduledFrom", "$ancestors._id"] }] },
  ] } } },
  { $set: { origin: { $reduce: { input: "$ancestors", initialValue: { _id: "$_id", createdAt: "$createdAt", rescheduledFrom: "$rescheduledFrom" }, in: { $cond: [{ $or: [{ $eq: [{ $ifNull: ["$$this.rescheduledFrom", null] }, null] }, { $lt: ["$$this.createdAt", "$$value.createdAt"] }] }, "$$this", "$$value"] } } } } },
  { $match: { "origin.createdAt": { $gte: cohort.from, $lte: cohort.to }, "origin.rescheduledFrom": null } },
  { $sort: { createdAt: -1, _id: -1 } },
  { $group: { _id: "$origin._id", booking: { $first: "$$ROOT" } } },
  { $replaceWith: "$booking" },
  { $match: { deletedAt: null } },
  ...touchLookup("$origin.createdAt"),
  { $match: { "touch._id": { $in: cohort.messageIds } } },
  { $set: { converted: { $in: ["$status", CONVERTED_STATUSES] } } },
  { $set: {
    gross: { $round: [{ $max: [0, { $ifNull: ["$amountPaid", 0] }] }, 2] },
    bookingValue: { $round: [{ $max: [0, { $ifNull: ["$totalAmount", 0] }] }, 2] },
  } },
  { $set: { refunded: { $round: [{ $min: ["$gross", { $max: [0, { $cond: [{ $eq: ["$paymentStatus", "refunded"] }, "$gross", { $sum: { $ifNull: ["$refunds.amount", []] } }] }] }] }, 2] } } },
  { $set: {
    netReceived: { $round: [{ $subtract: ["$gross", "$refunded"] }, 2] },
    revenueEligible: { $and: ["$converted", { $ne: ["$paymentStatus", "waived"] }] },
  } },
  { $set: {
    revenue: { $cond: ["$revenueEligible", "$netReceived", 0] },
    bookedValue: { $cond: ["$converted", "$bookingValue", 0] },
    grossReceived: { $cond: ["$revenueEligible", "$gross", 0] },
    refundTotal: { $cond: ["$revenueEligible", "$refunded", 0] },
    outstanding: { $cond: [{ $and: ["$revenueEligible", { $not: [{ $in: ["$paymentStatus", ["refunded", "waived"]] }] }] }, { $max: [0, { $subtract: ["$bookingValue", "$gross"] }] }, 0] },
    excludedReceipts: { $cond: ["$revenueEligible", 0, "$netReceived"] },
  } },
];

export const summarizeCampaignOutcomes = async (match) => {
  const cohort = await loadCohort(match);
  if (!cohort) return new Map();
  const recipients = new Map();
  for (const send of cohort.sends) {
    const key = String(send.campaignId);
    if (!recipients.has(key)) recipients.set(key, new Set());
    recipients.get(key).add(String(send.customerId));
  }
  const [replies, bookings] = await Promise.all([
    MessageLog.aggregate([...replyPipeline(match.businessId, cohort), { $group: { _id: "$touch.campaignId", replyMessages: { $sum: 1 }, customers: { $addToSet: "$customerId" } } }]),
    Booking.aggregate([...bookingPipeline(match.businessId, cohort), { $group: { _id: "$touch.campaignId", appointmentsBooked: { $sum: { $cond: ["$converted", 1, 0] } }, completedBookings: { $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] } }, customers: { $addToSet: { $cond: ["$converted", "$customerId", null] } }, ...Object.fromEntries(["bookedValue", "grossReceived", "refundTotal", "revenue", "outstanding", "excludedReceipts"].map((key) => [key, { $sum: `$${key}` }])) } }]),
  ]);
  const outcomes = new Map([...recipients].map(([id, customers]) => [id, { recipientsReached: customers.size }]));
  for (const row of replies) Object.assign(outcomes.get(String(row._id)), { responded: row.customers.length, replyMessages: row.replyMessages });
  for (const row of bookings) Object.assign(outcomes.get(String(row._id)), { appointmentsBooked: row.appointmentsBooked, completedBookings: row.completedBookings, convertedCustomers: row.customers.filter(Boolean).length, ...Object.fromEntries(["bookedValue", "grossReceived", "revenue", "outstanding", "excludedReceipts"].map((key) => [key, row[key]])), refunds: row.refundTotal });
  return new Map([...outcomes].map(([id, counts]) => [id, outcomeMetrics(counts)]));
};

export const listCampaignOutcomes = async (businessId, campaignId, { kind = "replies", page = 1, limit = 10 } = {}) => {
  const cohort = await loadCohort({ businessId, campaignId });
  if (!cohort) return { items: [], pagination: { page, limit, total: 0, pages: 0 } };
  const model = kind === "bookings" ? Booking : MessageLog;
  const pipeline = kind === "bookings" ? bookingPipeline(businessId, cohort) : replyPipeline(businessId, cohort);
  const [result] = await model.aggregate([...pipeline,
    { $sort: kind === "bookings" ? { "origin.createdAt": -1, _id: -1 } : { sentAt: -1, _id: -1 } },
    { $facet: {
      total: [{ $count: "count" }],
      items: [{ $skip: (page - 1) * limit }, { $limit: limit },
        { $lookup: { from: Customer.collection.name, localField: "customerId", foreignField: "_id", pipeline: [{ $match: { businessId } }, { $project: { name: 1 } }], as: "customer" } },
        { $set: { customer: { $first: "$customer" } } },
        { $project: {
          _id: 1, customerId: { $ifNull: ["$customer._id", null] }, customerName: { $ifNull: ["$customer.name", "Unavailable customer"] },
          sourceMessageId: "$touch._id", campaignSentAt: "$touch.sentAt",
          ...(kind === "bookings" ? { scheduledAt: 1, status: 1, converted: 1, serviceName: "$serviceDetails.name", bookedAt: "$origin.createdAt", totalAmount: "$bookingValue", grossReceived: "$gross", refunded: 1, netReceived: 1, revenue: 1, paymentStatus: 1 }
            : { content: { $substrCP: [{ $ifNull: ["$content", ""] }, 0, 500] }, contentType: 1, sentAt: 1, attributionMethod: { $cond: [{ $ne: [{ $ifNull: ["$context.replyToWaMessageId", null] }, null] }, "direct_reply", "last_touch"] } }),
        } },
      ],
    } },
  ]);
  const total = result.total[0]?.count || 0;
  return { items: result.items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
};
