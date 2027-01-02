import mongoose from "mongoose";
import MessageLog from "../models/messagelog.model.js";
import { AppError } from "../utils/helpers/errorHandler.utils.js";

export const canReplyToMessage = message => Boolean(message?.waMessageId) && ["sent", "delivered", "read"].includes(message.status);

export async function resolveReplyContext(businessId, customerId, messageId) {
  if (messageId === undefined) return undefined;
  if (typeof messageId !== "string" || !mongoose.isValidObjectId(messageId)) throw new AppError("Choose a valid message to reply to.", 422);
  const original = await MessageLog.findOne({ _id: messageId, businessId, customerId }).select("waMessageId status");
  if (!original) throw new AppError("The original message was not found in this conversation.", 404);
  if (!canReplyToMessage(original)) throw new AppError("This message is not available for a WhatsApp reply. Choose a sent or received message.", 422);
  return { replyToMessageId: original._id, replyToWaMessageId: original.waMessageId };
}

function quoteText(message) {
  if (message.contentType === "template") return `WhatsApp template: ${message.template?.name || "approved template"}`.slice(0, 300);
  return String(message.content && !/^\[(image|audio|document|video|sticker)\]$/.test(message.content)
    ? message.content : message.media?.filename || `[${message.media?.type || message.contentType}]`).slice(0, 300);
}

// Resolve original messages even outside the loaded history page. Never resolve
// a provider context against another customer or business, including forged IDs.
export async function attachReplyPreviews(messages, businessId, customerId) {
  const ids = messages.map(message => message.context?.replyToMessageId).filter(Boolean);
  const providerIds = messages.map(message => message.context?.replyToWaMessageId).filter(id => typeof id === "string" && id.length <= 512);
  const originals = ids.length || providerIds.length ? await MessageLog.find({ businessId, customerId, status: { $ne: "deleted" }, $or: [{ _id: { $in: ids } }, { waMessageId: { $in: providerIds } }] })
    .select("_id waMessageId direction contentType content media.filename media.type template.name").lean() : [];
  return messages.map(message => {
    const result = message.toJSON ? message.toJSON() : { ...message };
    result.canReply = canReplyToMessage(message);
    const context = message.context;
    if (!context?.replyToMessageId && !context?.replyToWaMessageId) return result;
    const original = originals.find(item => context.replyToMessageId ? String(item._id) === String(context.replyToMessageId) : item.waMessageId === context.replyToWaMessageId);
    result.replyTo = original ? { available: true, messageId: String(original._id), direction: original.direction, text: quoteText(original), contentType: original.contentType }
      : { available: false, text: "Original message unavailable" };
    return result;
  });
}
