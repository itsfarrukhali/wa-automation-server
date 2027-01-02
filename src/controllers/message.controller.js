import ApiResponseUtil from "../utils/helpers/apiResponse.utils.js";
import { asyncHandler } from "../utils/helpers/errorHandler.utils.js";
import * as MessageService from "../services/message.service.js";
import { getMyBusiness } from "../services/business.service.js";
import { subscribeToBusinessEvents } from "../services/realtime.service.js";
import * as ConversationService from "../services/conversation.service.js";
import { setConversationPin } from "../services/inboxSearch.service.js";

export const pinConversation = asyncHandler(async (req, res) =>
  ApiResponseUtil.success(res, await setConversationPin(req.user.userId, req.params.customerId, req.body.pinned)));

export const sendMediaMessage = asyncHandler(async (req, res) => {
  res.locals.mediaWorking = true;
  try {
    const message = await MessageService.sendMediaMessage(req.user.userId, req.body, req.file);
    return ApiResponseUtil.created(res, { message }, "WhatsApp attachment sent");
  } finally {
    res.locals.mediaWorking = false;
    if (res.destroyed || !res.headersSent) req.releaseMediaSlot?.();
  }
});

export const getMessageMedia = asyncHandler(async (req, res) => {
  res.locals.mediaWorking = true;
  try {
    const media = await MessageService.getMessageMedia(req.user.userId, req.params.messageId);
    const filename = encodeURIComponent(media.filename).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16)}`);
    res.set({ "Content-Type": media.mimeType, "Content-Length": String(media.buffer.length), "Content-Disposition": `${media.type === "document" ? "attachment" : "inline"}; filename="attachment"; filename*=UTF-8''${filename}`, "Cache-Control": "private, no-store", "Content-Security-Policy": "sandbox; default-src 'none'" });
    return res.send(media.buffer);
  } finally {
    res.locals.mediaWorking = false;
    if (res.destroyed || !res.headersSent) req.releaseMediaSlot?.();
  }
});

export const listConversationAssignees = asyncHandler(async (req, res) =>
  ApiResponseUtil.success(res, { assignees: await ConversationService.listAssignees(req.user.userId) }));

export const updateConversation = asyncHandler(async (req, res) =>
  ApiResponseUtil.success(res, { conversation: await ConversationService.updateConversation(req.user.userId, req.user.role, req.params.customerId, req.body) }));

export const streamMessageEvents = asyncHandler(async (req, res) => {
  const business = await getMyBusiness(req.user.userId);
  subscribeToBusinessEvents({ businessId: business._id, req, res });
});

export const sendTextMessage = asyncHandler(async (req, res) => {
  const message = await MessageService.sendTextMessage(req.user.userId, req.body);
  return ApiResponseUtil.created(
    res,
    { message },
    "WhatsApp text message sent",
  );
});

export const sendTemplateMessage = asyncHandler(async (req, res) => {
  const message = await MessageService.sendTemplateMessage(
    req.user.userId,
    req.body,
  );
  return ApiResponseUtil.created(
    res,
    { message },
    "WhatsApp template message sent",
  );
});

export const listMessages = asyncHandler(async (req, res) => {
  const result = await MessageService.listMessages(req.user.userId, req.query);
  return ApiResponseUtil.success(res, result);
});

export const getInbox = asyncHandler(async (req, res) => {
  const result = await MessageService.getInbox(req.user.userId, req.query);
  return ApiResponseUtil.success(res, result);
});

export const getConversationThread = asyncHandler(async (req, res) => {
  const result = await MessageService.getConversationThread(
    req.user.userId,
    req.params.customerId,
    req.query,
  );
  return ApiResponseUtil.success(res, result);
});

export const getMessage = asyncHandler(async (req, res) => {
  const message = await MessageService.getMessage(
    req.user.userId,
    req.params.messageId,
  );
  return ApiResponseUtil.success(res, { message });
});

export const markMessageRead = asyncHandler(async (req, res) => {
  const message = await MessageService.markMessageRead(
    req.user.userId,
    req.params.messageId,
  );
  return ApiResponseUtil.success(res, { message }, "Message marked as read");
});

export const markConversationRead = asyncHandler(async (req, res) => {
  const result = await MessageService.markConversationRead(
    req.user.userId,
    req.params.customerId,
  );
  return ApiResponseUtil.success(res, result, "Conversation marked as read");
});

export const getMessageAnalytics = asyncHandler(async (req, res) => {
  const result = await MessageService.getMessageAnalytics(
    req.user.userId,
    req.query,
  );
  return ApiResponseUtil.success(res, result);
});
