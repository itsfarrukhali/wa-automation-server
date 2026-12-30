import mongoose from "mongoose";
import Macro from "../models/macro.model.js";
import Conversation from "../models/conversation.model.js";
import Note from "../models/conversationNote.model.js";
import Customer from "../models/customer.model.js";
import User from "../models/user.model.js";
import { getMyBusiness } from "./business.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";
import { publishBusinessEvent } from "./realtime.service.js";

const owner = (role) => ["owner", "admin", "superadmin"].includes(role);
async function validateMember(business, id) {
  if (!mongoose.isValidObjectId(id) || !await User.exists({ _id: id, isActive: true, $or: [{ _id: business.ownerId, role: "owner" }, { businessId: business._id, role: "staff" }] })) throw new AppError("Select an active team member from this business.", 422);
}
function validId(id) { if (!mongoose.isValidObjectId(id)) throw new AppError("Invalid ID", 422); }

export async function listMacros(userId) {
  const business = await getMyBusiness(userId);
  return Macro.find({ businessId: business._id }).sort({ name: 1 }).populate("assignedTo", "name").lean();
}

export async function saveMacro(userId, role, data = {}, id) {
  if (!owner(role)) throw new AppError("Only the business owner can manage macros.", 403);
  const business = await getMyBusiness(userId);
  if (id) validId(id);
  const fields = { name: typeof data.name === "string" ? data.name.trim() : "", note: typeof data.note === "string" ? data.note.trim() : "", status: data.status ?? "", assignment: data.assignment ?? "unchanged", assignedTo: data.assignment === "member" ? data.assignedTo : null };
  if (!fields.name || fields.name.length > 80 || fields.note.length > 4096 || !["", "open", "pending", "resolved"].includes(fields.status) || !["unchanged", "unassigned", "member"].includes(fields.assignment)) throw new AppError("Provide a valid macro name and actions.", 422);
  if (!fields.note && !fields.status && fields.assignment === "unchanged") throw new AppError("Choose at least one action.", 422);
  if (fields.assignment === "member") await validateMember(business, fields.assignedTo);
  try {
    if (!id) return await Macro.create({ ...fields, businessId: business._id });
    const macro = await Macro.findOneAndUpdate({ _id: id, businessId: business._id }, { $set: fields }, { returnDocument: "after", runValidators: true });
    if (!macro) throw new AppError("Macro not found", 404);
    return macro;
  } catch (error) { if (error.code === 11000) throw new AppError("A macro with this name already exists.", 409); throw error; }
}

export async function deleteMacro(userId, role, id) {
  if (!owner(role)) throw new AppError("Only the business owner can manage macros.", 403);
  validId(id);
  const business = await getMyBusiness(userId);
  if (!await Macro.findOneAndDelete({ _id: id, businessId: business._id })) throw new AppError("Macro not found", 404);
  return { deleted: true };
}

export async function applyMacro(userId, role, id, customerId) {
  validId(id); validId(customerId);
  const business = await getMyBusiness(userId);
  const macro = await Macro.findOne({ _id: id, businessId: business._id }).lean();
  if (!macro) throw new AppError("Macro not found", 404);
  if (!await Customer.exists({ _id: customerId, businessId: business._id, deletedAt: null, status: { $ne: "deleted" } })) throw new AppError("Customer not found", 404);
  if (macro.assignment !== "unchanged" && !owner(role)) throw new AppError("Only the business owner can apply assignment actions.", 403);
  if (macro.assignment === "member") await validateMember(business, macro.assignedTo);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const changes = {};
      if (macro.status) changes.status = macro.status;
      if (macro.assignment !== "unchanged") changes.assignedTo = macro.assignment === "unassigned" ? null : macro.assignedTo;
      if (Object.keys(changes).length) await Conversation.findOneAndUpdate({ businessId: business._id, customerId }, { $set: changes }, { upsert: true, runValidators: true, session, setDefaultsOnInsert: true });
      if (macro.note) await Note.create([{ businessId: business._id, customerId, authorId: userId, text: macro.note }], { session });
    });
  } finally { await session.endSession(); }
  publishBusinessEvent(business._id, "message.updated", { customerId: String(customerId), action: "macro_applied" });
  return { applied: true, name: macro.name };
}
