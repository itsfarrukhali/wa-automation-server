import mongoose from "mongoose";
import { CustomerLabel, CustomerSegment } from "../models/customerAudience.model.js";
import Customer from "../models/customer.model.js";
import { getMyBusiness } from "./business.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import { publishBusinessEvent } from "./realtime.service.js";

const idCheck = (id) => { if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid audience ID", 422); };
async function labelCheck(businessId, id) { idCheck(id); if (!await CustomerLabel.exists({ _id: id, businessId })) throw new AppError("Label not found", 404); }
export async function listAudience(userId) {
  const business = await getMyBusiness(userId);
  const [labels, segments] = await Promise.all([CustomerLabel.find({ businessId: business._id }).sort({ name: 1 }).lean(), CustomerSegment.find({ businessId: business._id }).sort({ name: 1 }).lean()]);
  return { labels, segments };
}
export async function saveAudience(userId, kind, data, id) {
  const business = await getMyBusiness(userId);
  if (id) idCheck(id);
  const name = typeof data?.name === "string" ? data.name.trim() : "";
  if (!name || name.length > (kind === "labels" ? 50 : 80)) throw new AppError("Provide a valid name.", 422);
  let fields = { name };
  if (kind === "labels") {
    if (!["green", "blue", "amber", "purple", "slate"].includes(data.color)) throw new AppError("Choose a label color.", 422);
    fields.color = data.color;
  } else {
    const f = data.filters || {};
    if (f.labelId) await labelCheck(business._id, f.labelId);
    if (!["", "active", "inactive", "blocked"].includes(f.status || "") || !["", "opted_in", "opted_out"].includes(f.consent || "")) throw new AppError("Invalid segment filters.", 422);
    const filters = { labelId: f.labelId || null, status: f.status || "", consent: f.consent || "" };
    for (const key of ["minVisits", "minSpent", "inactiveDays"]) {
      const value = f[key];
      if (value === null || value === undefined || value === "") filters[key] = null;
      else {
        if (typeof value !== "number" || !Number.isFinite(value) || value < (key === "inactiveDays" ? 1 : 0) || (key !== "minSpent" && !Number.isInteger(value)) || value > (key === "inactiveDays" ? 3650 : 1e12)) throw new AppError("Invalid numeric segment filter.", 422);
        filters[key] = value;
      }
    }
    if (!filters.labelId && !filters.status && !filters.consent && filters.minVisits === null && filters.minSpent === null && filters.inactiveDays === null) throw new AppError("Choose at least one segment filter.", 422);
    fields.filters = filters;
  }
  const Model = kind === "labels" ? CustomerLabel : CustomerSegment;
  try {
    if (!id) return await Model.create({ businessId: business._id, ...fields });
    const result = await Model.findOneAndUpdate({ _id: id, businessId: business._id }, { $set: fields }, { returnDocument: "after", runValidators: true });
    if (!result) throw new AppError("Audience item not found", 404);
    return result;
  } catch (error) { if (error.code === 11000) throw new AppError("This name is already in use.", 409); throw error; }
}

export async function setCustomerLabel(userId, customerId, labelId, add) {
  idCheck(customerId);
  const business = await getMyBusiness(userId);
  await labelCheck(business._id, labelId);
  const customer = await Customer.findOneAndUpdate({ _id: customerId, businessId: business._id, deletedAt: null, status: { $ne: "deleted" } }, add ? { $addToSet: { labelIds: labelId } } : { $pull: { labelIds: labelId } }, { returnDocument: "after" });
  if (!customer) throw new AppError("Customer not found", 404);
  publishBusinessEvent(business._id, "message.updated", { customerId: String(customerId), action: "customer_labels_updated" });
  return { labelIds: customer.labelIds };
}

export async function audienceFilter(businessId, { labelId, segmentId } = {}) {
  const filters = [];
  if (labelId) { await labelCheck(businessId, labelId); filters.push({ labelIds: new mongoose.Types.ObjectId(labelId) }); }
  if (segmentId) {
    idCheck(segmentId);
    const segment = await CustomerSegment.findOne({ _id: segmentId, businessId }).lean();
    if (!segment) throw new AppError("Segment not found", 404);
    const f = segment.filters;
    if (f.labelId) filters.push({ labelIds: f.labelId });
    if (f.status) filters.push({ status: f.status });
    if (f.consent === "opted_in") filters.push({ whatsappOptIn: true, optedOut: { $ne: true } });
    if (f.consent === "opted_out") filters.push({ optedOut: true });
    if (f.minVisits !== null && f.minVisits !== undefined) filters.push({ totalVisits: { $gte: f.minVisits } });
    if (f.minSpent !== null && f.minSpent !== undefined) filters.push({ totalSpent: { $gte: f.minSpent } });
    if (f.inactiveDays) filters.push({ lastVisit: { $ne: null, $lte: new Date(Date.now() - f.inactiveDays * 86400000) } });
  }
  return filters.length ? { $and: filters } : {};
}
