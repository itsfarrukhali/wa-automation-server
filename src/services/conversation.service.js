import mongoose from "mongoose";
import Conversation from "../models/conversation.model.js";
import Customer from "../models/customer.model.js";
import User from "../models/user.model.js";
import { getMyBusiness } from "./business.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import { publishBusinessEvent } from "./realtime.service.js";

export async function listAssignees(userId) {
  const business = await getMyBusiness(userId);
  return User.find({ isActive: true, $or: [
    { _id: business.ownerId, role: "owner" },
    { businessId: business._id, role: "staff" },
  ] }).select("name role").sort({ name: 1 }).lean();
}

export async function updateConversation(userId, role, customerId, changes) {
  if (!mongoose.isValidObjectId(customerId)) throw new AppError("Invalid customer ID.", 422);
  const business = await getMyBusiness(userId);
  const customer = await Customer.exists({ _id: customerId, businessId: business._id, status: { $ne: "deleted" }, deletedAt: null });
  if (!customer) throw new AppError("Customer not found", 404);
  const updates = {};
  if (changes.status !== undefined) {
    if (!["open", "pending", "resolved"].includes(changes.status)) throw new AppError("Invalid conversation status.", 422);
    updates.status = changes.status;
  }
  if (Object.hasOwn(changes, "assignedTo")) {
    if (!["owner", "admin", "superadmin"].includes(role)) throw new AppError("Only the business owner can assign conversations.", 403);
    if (changes.assignedTo !== null) {
      if (!mongoose.isValidObjectId(changes.assignedTo)) throw new AppError("Invalid assignee ID.", 422);
      const assignee = await User.exists({ _id: changes.assignedTo, isActive: true, $or: [
        { _id: business.ownerId, role: "owner" },
        { businessId: business._id, role: "staff" },
      ] });
      if (!assignee) throw new AppError("Select an active team member from this business.", 422);
    }
    updates.assignedTo = changes.assignedTo;
  }
  if (!Object.keys(updates).length) throw new AppError("Provide a status or assignee.", 422);
  const filter = { businessId: business._id, customerId };
  let state;
  try {
    state = await Conversation.findOneAndUpdate(filter, { $set: updates }, { upsert: true, returnDocument: "after", runValidators: true, setDefaultsOnInsert: true }).populate("assignedTo", "name role");
  } catch (error) {
    if (error?.code !== 11000) throw error;
    state = await Conversation.findOneAndUpdate(filter, { $set: updates }, { returnDocument: "after", runValidators: true }).populate("assignedTo", "name role");
  }
  publishBusinessEvent(business._id, "message.updated", { customerId: String(customerId), action: "conversation_updated" });
  return state;
}

export async function reopenResolvedConversation(businessId, customerId) {
  const result = await Conversation.updateOne({ businessId, customerId, status: "resolved" }, { $set: { status: "open" } });
  if (result.modifiedCount) publishBusinessEvent(businessId, "message.updated", { customerId: String(customerId), action: "conversation_updated" });
}
