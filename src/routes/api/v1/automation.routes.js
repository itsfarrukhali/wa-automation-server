import { Router } from "express";
import { body } from "express-validator";
import { previewAutomations } from "../../../services/automation.service.js";
import { asyncHandler } from "../../../utils/helpers/errorHandler.utils.js";
import ApiResponseUtil from "../../../utils/helpers/apiResponse.utils.js";
import {
  createAutomationRule,
  deleteAutomationRule,
  getAutomationRule,
  listAutomationRules,
  updateAutomationRule,
} from "../../../controllers/automation.controller.js";
import {
  createAutomationRuleValidator,
  listAutomationRulesValidator,
  ruleIdValidator,
  updateAutomationRuleValidator,
  validate,
} from "../../../utils/validators/automation.validator.js";
import {
  requireStaff,
  requireOwner,
  requireVerifiedEmail,
  verifyToken,
} from "../../../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyToken, requireVerifiedEmail, requireStaff);

router.get("/", listAutomationRulesValidator, validate, listAutomationRules);
router.post("/preview", body("text").isString().isLength({ min: 1, max: 4096 }), validate, asyncHandler(async (req, res) => ApiResponseUtil.success(res, await previewAutomations(req.user.userId, req.body.text))));
router.post("/", requireOwner, createAutomationRuleValidator, validate, createAutomationRule);
router.get("/:ruleId", ruleIdValidator, validate, getAutomationRule);
router.patch(
  "/:ruleId",
  requireOwner,
  ruleIdValidator,
  updateAutomationRuleValidator,
  validate,
  updateAutomationRule,
);
router.delete("/:ruleId", requireOwner, ruleIdValidator, validate, deleteAutomationRule);

export default router;
