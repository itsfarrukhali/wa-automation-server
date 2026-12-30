import { Router } from "express";
import {
  cancelCampaign,
  cloneCampaign,
  createCampaign,
  getCampaign,
  getCampaignAnalytics,
  getCampaignReport,
  getCampaignOutcomes,
  recordCampaignCost,
  launchCampaign,
  listCampaigns,
  pauseCampaign,
  previewCampaignRecipients,
  resumeCampaign,
  updateCampaign,
} from "../../../controllers/campaign.controller.js";
import {
  analyticsValidator,
  campaignReportValidator,
  campaignOutcomesValidator,
  campaignCostValidator,
  campaignIdValidator,
  cancelCampaignValidator,
  cloneCampaignValidator,
  createCampaignValidator,
  launchCampaignValidator,
  listCampaignsValidator,
  previewCampaignValidator,
  updateCampaignValidator,
  validate,
} from "../../../utils/validators/campaign.validator.js";
import {
  requireOwner,
  requireVerifiedEmail,
  verifyToken,
} from "../../../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyToken, requireVerifiedEmail, requireOwner);

router.get("/", listCampaignsValidator, validate, listCampaigns);
router.post("/", createCampaignValidator, validate, createCampaign);
router.get("/analytics", analyticsValidator, validate, getCampaignAnalytics);
router.post("/preview", previewCampaignValidator, validate, previewCampaignRecipients);
router.get("/:campaignId", campaignIdValidator, validate, getCampaign);
router.get("/:campaignId/report", campaignReportValidator, validate, getCampaignReport);
router.get("/:campaignId/outcomes", campaignOutcomesValidator, validate, getCampaignOutcomes);
router.patch("/:campaignId/cost", campaignCostValidator, validate, recordCampaignCost);
router.patch("/:campaignId", updateCampaignValidator, validate, updateCampaign);
router.post("/:campaignId/launch", launchCampaignValidator, validate, launchCampaign);
router.post("/:campaignId/pause", campaignIdValidator, validate, pauseCampaign);
router.post("/:campaignId/resume", campaignIdValidator, validate, resumeCampaign);
router.post("/:campaignId/cancel", cancelCampaignValidator, validate, cancelCampaign);
router.post("/:campaignId/clone", cloneCampaignValidator, validate, cloneCampaign);

export default router;
