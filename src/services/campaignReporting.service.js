import MessageLog from "../models/messagelog.model.js";
import { summarizeCampaignOutcomes, outcomeMetrics } from "./campaignAttribution.service.js";
import { campaignFinance } from "./campaignFinance.service.js";

// Cumulative milestones: reading implies delivery; API acceptance implies sent.
// Count each log once, regardless of repeated status history entries/webhooks.
const reached = (statuses, timestamp) => ({ $or: [
  { $in: ["$status", statuses] },
  { $gt: [{ $size: { $setIntersection: [{ $ifNull: ["$statusHistory.status", []] }, statuses] } }, 0] },
  ...(timestamp ? [{ $ne: [{ $ifNull: [`$${timestamp}`, null] }, null] }] : []),
] });

export const summarizeCampaignMessages = async (match) => {
  const rows = await MessageLog.aggregate([
    { $match: { campaignId: { $ne: null }, ...match, direction: "out" } },
    { $group: {
      _id: "$campaignId",
      attempted: { $sum: 1 },
      sent: { $sum: { $cond: [{ $or: [reached(["sent", "delivered", "read"]), { $ne: [{ $ifNull: ["$waMessageId", null] }, null] }, reached(["delivered", "read"], "deliveredAt"), reached(["read"], "readAt")] }, 1, 0] } },
      delivered: { $sum: { $cond: [{ $or: [reached(["delivered", "read"], "deliveredAt"), reached(["read"], "readAt")] }, 1, 0] } },
      read: { $sum: { $cond: [reached(["read"], "readAt"), 1, 0] } },
      failed: { $sum: { $cond: [{ $in: ["$status", ["failed", "bounced"]] }, 1, 0] } },
      pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
    } },
  ]);
  return new Map(rows.map(({ _id, ...counts }) => [String(_id), counts]));
};

export const deliveryMetrics = (counts = {}) => {
  const result = { attempted: 0, sent: 0, delivered: 0, read: 0, failed: 0, pending: 0, ...counts };
  return { ...result,
    deliveryRate: result.sent ? result.delivered / result.sent * 100 : 0,
    readRate: result.sent ? result.read / result.sent * 100 : 0,
    failureRate: result.attempted ? result.failed / result.attempted * 100 : 0,
  };
};

export const withDeliveryMetrics = async (businessId, campaigns, currency = "PKR") => {
  const match = { businessId, campaignId: { $in: campaigns.map((campaign) => campaign._id) } };
  const [counts, outcomes] = await Promise.all([summarizeCampaignMessages(match), summarizeCampaignOutcomes(match)]);
  return campaigns.map((campaign) => {
    const data = campaign.toObject ? campaign.toObject() : campaign;
    const metrics = { ...data.metrics, ...deliveryMetrics(counts.get(String(data._id))), ...outcomeMetrics(outcomes.get(String(data._id))) };
    const finance = campaignFinance(metrics, data, currency);
    return { ...data, finance, metrics: { ...metrics, revenue: finance.revenue, cost: finance.cost, roi: finance.roi } };
  });
};
