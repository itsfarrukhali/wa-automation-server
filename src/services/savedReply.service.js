import mongoose from "mongoose";
import SavedReply from "../models/savedReply.model.js";
import { getMyBusiness } from "./business.service.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";

const fields = (data) => ({ shortcut: data.shortcut, text: data.text });
const translate = (error) => {
  if (error?.code === 11000) throw new AppError("This shortcut already exists.", 409);
  throw error;
};
const scope = async (userId, id) => {
  if (id && !mongoose.isValidObjectId(id)) throw new AppError("Invalid saved reply ID.", 422);
  const business = await getMyBusiness(userId);
  return { businessId: business._id, ...(id ? { _id: id } : {}) };
};

export const listSavedReplies = async (userId) => SavedReply.find(await scope(userId)).sort({ shortcut: 1 });
export const createSavedReply = async (userId, data) => {
  try { return await SavedReply.create({ ...await scope(userId), ...fields(data) }); }
  catch (error) { return translate(error); }
};
export const updateSavedReply = async (userId, id, data) => {
  try {
    const reply = await SavedReply.findOneAndUpdate(await scope(userId, id), { $set: fields(data) }, { returnDocument: "after", runValidators: true });
    if (!reply) throw new AppError("Saved reply not found.", 404);
    return reply;
  } catch (error) { return translate(error); }
};
export const deleteSavedReply = async (userId, id) => {
  const reply = await SavedReply.findOneAndDelete(await scope(userId, id));
  if (!reply) throw new AppError("Saved reply not found.", 404);
  return { id: reply._id };
};
