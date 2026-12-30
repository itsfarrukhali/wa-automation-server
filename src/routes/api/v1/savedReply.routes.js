import { Router } from "express";
import { body, param } from "express-validator";
import { requireOwner, requireStaff, requireVerifiedEmail, verifyToken } from "../../../middlewares/auth.middleware.js";
import { validate } from "../../../utils/validators/message.validator.js";
import { asyncHandler } from "../../../utils/helpers/errorHandler.utils.js";
import ApiResponseUtil from "../../../utils/helpers/apiResponse.utils.js";
import * as SavedReplies from "../../../services/savedReply.service.js";

const router = Router();
const input = [
  body("shortcut").isString().trim().toLowerCase().matches(/^[a-z0-9_-]{1,30}$/).withMessage("Use 1–30 letters, numbers, hyphens or underscores."),
  body("text").isString().trim().notEmpty().isLength({ max: 4096 }).withMessage("Reply text must be 1–4096 characters."),
];
const id = [param("id").isMongoId().withMessage("Invalid saved reply ID.")];
router.use(verifyToken, requireVerifiedEmail, requireStaff);
router.get("/", asyncHandler(async (req, res) => ApiResponseUtil.success(res, { replies: await SavedReplies.listSavedReplies(req.user.userId) })));
router.post("/", requireOwner, input, validate, asyncHandler(async (req, res) => ApiResponseUtil.created(res, { reply: await SavedReplies.createSavedReply(req.user.userId, req.body) })));
router.put("/:id", requireOwner, id, input, validate, asyncHandler(async (req, res) => ApiResponseUtil.success(res, { reply: await SavedReplies.updateSavedReply(req.user.userId, req.params.id, req.body) })));
router.delete("/:id", requireOwner, id, validate, asyncHandler(async (req, res) => ApiResponseUtil.success(res, await SavedReplies.deleteSavedReply(req.user.userId, req.params.id))));
export default router;
