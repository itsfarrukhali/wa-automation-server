import { Router } from "express";

import {
  getMyBusiness,
  getOnboardingStatus,
  getDashboard,
  getWhatsAppConnectionStatus,
  onboardStep1,
  onboardStep2,
  onboardStep3,
  onboardStep4,
  onboardStep5,
  finishWorkspaceSetup,
  updateProfile,
  updateSettings,
  reconnectWhatsApp,
  updateWorkingHoursDay,
  updateEngagement,
  getPlan,
  upgradePlan,
  listBusinesses,
} from "../../../controllers/business.controller.js";

import {
  step1Validator,
  step2Validator,
  step3Validator,
  step4Validator,
  step5Validator,
  finishWorkspaceValidator,
  profileUpdateValidator,
  settingsValidator,
  whatsappReconnectValidator,
  workingHoursDayValidator,
  engagementValidator,
  planUpgradeValidator,
  listBusinessesValidator,
  validate,
} from "../../../utils/validators/business.validator.js";

import {
  verifyToken,
  requireVerifiedEmail,
  requireOwner,
  requireAdmin,
} from "../../../middlewares/auth.middleware.js";

// ─── Business Router (owner/staff) ────────────────────────────────────────────

const router = Router();

// All routes in this router require a verified email + access token
router.use(verifyToken, requireVerifiedEmail);

// ── Read ─────────────────────────────────────────────────────────────────────

router.get("/me", getMyBusiness);
router.get("/dashboard", getDashboard);
router.get("/plan", requireOwner, getPlan);
router.get("/whatsapp/status", requireOwner, getWhatsAppConnectionStatus);

// ── Onboarding ────────────────────────────────────────────────────────────────

router.get("/onboarding/status", getOnboardingStatus);
router.post("/onboarding/finish", requireOwner, finishWorkspaceValidator, validate, finishWorkspaceSetup);

router.patch(
  "/onboarding/step-1",
  requireOwner,
  step1Validator,
  validate,
  onboardStep1,
);
router.patch(
  "/onboarding/step-2",
  requireOwner,
  step2Validator,
  validate,
  onboardStep2,
);
router.patch(
  "/onboarding/step-3",
  requireOwner,
  step3Validator,
  validate,
  onboardStep3,
);
router.patch(
  "/onboarding/step-4",
  requireOwner,
  step4Validator,
  validate,
  onboardStep4,
);
router.patch(
  "/onboarding/step-5",
  requireOwner,
  step5Validator,
  validate,
  onboardStep5,
);

// ── Post-Onboarding Updates ───────────────────────────────────────────────────

router.patch(
  "/profile",
  requireOwner,
  profileUpdateValidator,
  validate,
  updateProfile,
);
router.patch(
  "/settings",
  requireOwner,
  settingsValidator,
  validate,
  updateSettings,
);
router.patch(
  "/whatsapp/reconnect",
  requireOwner,
  whatsappReconnectValidator,
  validate,
  reconnectWhatsApp,
);

router.patch(
  "/working-hours/:day",
  requireOwner,
  workingHoursDayValidator,
  validate,
  updateWorkingHoursDay,
);

router.patch(
  "/engagement",
  requireOwner,
  engagementValidator,
  validate,
  updateEngagement,
);

export default router;
