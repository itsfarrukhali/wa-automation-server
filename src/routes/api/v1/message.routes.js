import { Router } from "express";
import { body, param, query } from "express-validator";
import * as Notes from "../../../services/conversationNote.service.js";
import * as Macros from "../../../services/macro.service.js";
import { asyncHandler } from "../../../utils/helpers/errorHandler.utils.js";
import ApiResponseUtil from "../../../utils/helpers/apiResponse.utils.js";
import { mediaRequestSlot, parseMessageUpload } from "../../../middlewares/messageUpload.middleware.js";
import {
  getConversationThread,
  listConversationAssignees,
  updateConversation,
  getInbox,
  getMessage,
  getMessageAnalytics,
  listMessages,
  markMessageRead,
  markConversationRead,
  sendTemplateMessage,
  sendTextMessage,
  streamMessageEvents,
  pinConversation,
  sendMediaMessage,
  getMessageMedia,
} from "../../../controllers/message.controller.js";
import {
  analyticsValidator,
  conversationValidator,
  inboxValidator,
  listMessagesValidator,
  messageIdValidator,
  sendTemplateValidator,
  sendTextValidator,
  validate,
} from "../../../utils/validators/message.validator.js";
import {
  requireStaff,
  requireOwner,
  requireVerifiedEmail,
  verifyToken,
} from "../../../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyToken, requireVerifiedEmail, requireStaff);
router.get("/macros", asyncHandler(async (req, res) => ApiResponseUtil.success(res, { macros: await Macros.listMacros(req.user.userId) })));
router.post("/macros", requireOwner, asyncHandler(async (req, res) => ApiResponseUtil.created(res, { macro: await Macros.saveMacro(req.user.userId, req.user.role, req.body) })));
router.put("/macros/:id", requireOwner, asyncHandler(async (req, res) => ApiResponseUtil.success(res, { macro: await Macros.saveMacro(req.user.userId, req.user.role, req.body, req.params.id) })));
router.delete("/macros/:id", requireOwner, asyncHandler(async (req, res) => ApiResponseUtil.success(res, await Macros.deleteMacro(req.user.userId, req.user.role, req.params.id))));
router.post("/macros/:id/apply", asyncHandler(async (req, res) => ApiResponseUtil.success(res, await Macros.applyMacro(req.user.userId, req.user.role, req.params.id, req.body.customerId))));

router.get("/analytics", analyticsValidator, validate, getMessageAnalytics);
router.get("/events", streamMessageEvents);
router.get("/inbox", inboxValidator, validate, getInbox);
router.get("/conversations/assignees", requireOwner, listConversationAssignees);
router.patch("/conversations/:customerId/pin", param("customerId").isMongoId(), body("pinned").isBoolean(), validate, pinConversation);
router.get("/conversations/:customerId/notes", param("customerId").isMongoId(), query("before").optional().isMongoId(), validate, asyncHandler(async (req, res) => ApiResponseUtil.success(res, await Notes.listNotes(req.user.userId, req.params.customerId, req.query.before))));
router.post("/conversations/:customerId/notes", param("customerId").isMongoId(), body("text").isString().trim().isLength({ min: 1, max: 4096 }), validate, asyncHandler(async (req, res) => ApiResponseUtil.created(res, { note: await Notes.addNote(req.user.userId, req.params.customerId, req.body.text) })));
router.get(
  "/conversations/:customerId",
  conversationValidator,
  validate,
  getConversationThread,
);
router.patch(
  "/conversations/:customerId/read",
  conversationValidator,
  validate,
  markConversationRead,
);
router.patch(
  "/conversations/:customerId",
  conversationValidator,
  body("status").optional().isIn(["open", "pending", "resolved"]),
  body("assignedTo").optional({ nullable: true }).isMongoId(),
  validate,
  updateConversation,
);
router.get("/", listMessagesValidator, validate, listMessages);
router.post("/text", sendTextValidator, validate, sendTextMessage);
router.post("/template", sendTemplateValidator, validate, sendTemplateMessage);
router.post("/media", mediaRequestSlot, parseMessageUpload, body("customerId").isMongoId(), body("caption").optional().isString().isLength({ max: 1024 }), body("replyToMessageId").optional().isMongoId(), validate, sendMediaMessage);
router.get("/:messageId/media", messageIdValidator, validate, mediaRequestSlot, getMessageMedia);
router.get("/:messageId", messageIdValidator, validate, getMessage);
router.patch("/:messageId/read", messageIdValidator, validate, markMessageRead);

export default router;
