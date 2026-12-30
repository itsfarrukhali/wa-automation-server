import mongoose from "mongoose";
import Note from "../models/conversationNote.model.js";
import Customer from "../models/customer.model.js";
import { getMyBusiness } from "./business.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";

async function scope(userId, customerId) {
  if (!mongoose.isValidObjectId(customerId)) throw new AppError("Invalid customer ID", 422);
  const business = await getMyBusiness(userId);
  if (!await Customer.exists({ _id: customerId, businessId: business._id, deletedAt: null, status: { $ne: "deleted" } })) throw new AppError("Customer not found", 404);
  return { businessId: business._id, customerId };
}

export async function listNotes(userId, customerId, before) {
  const filter = await scope(userId, customerId);
  if (before) {
    if (!mongoose.isValidObjectId(before)) throw new AppError("Invalid notes cursor", 422);
    filter._id = { $lt: before };
  }
  const notes = await Note.find(filter).sort({ _id: -1 }).limit(21).populate("authorId", "name").lean();
  const hasMore = notes.length > 20;
  notes.splice(20);
  return { notes, nextCursor: hasMore ? String(notes.at(-1)._id) : null };
}

export async function addNote(userId, customerId, text) {
  const filter = await scope(userId, customerId);
  if (typeof text !== "string" || !text.trim() || text.trim().length > 4096) throw new AppError("Note must contain 1–4096 characters", 422);
  const note = await Note.create({ ...filter, authorId: userId, text: text.trim() });
  return note.populate("authorId", "name");
}
