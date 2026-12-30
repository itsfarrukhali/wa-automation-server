import { roundMoney } from "../utils/helpers/money.utils.js";

export const campaignFinance = (metrics, campaign, currency = "PKR", completeCohort = true) => {
  const record = campaign.costRecord || {};
  const known = typeof record.amount === "number" && Number.isFinite(record.amount);
  const costStatus = !known ? "missing" : record.currency !== currency ? "currency_mismatch" : !completeCohort ? "partial_period" : "recorded";
  const cost = costStatus === "recorded" ? roundMoney(record.amount) : null;
  const revenue = roundMoney(metrics.revenue || 0);
  return {
    currency, bookedValue: roundMoney(metrics.bookedValue || 0),
    grossReceived: roundMoney(metrics.grossReceived || 0), refunds: roundMoney(metrics.refunds || 0),
    revenue, outstanding: roundMoney(metrics.outstanding || 0), excludedReceipts: roundMoney(metrics.excludedReceipts || 0),
    cost, costStatus, recordedCost: known ? record.amount : null, recordedCurrency: record.currency || null,
    costNotes: record.notes || "", costUpdatedAt: record.updatedAt || null,
    netAfterCampaignCost: cost === null ? null : roundMoney(revenue - cost),
    roi: cost !== null && cost > 0 ? roundMoney((revenue - cost) / cost * 100) : null,
  };
};
