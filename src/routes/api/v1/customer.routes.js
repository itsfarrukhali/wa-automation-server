import { Router } from "express";
import { body, param } from "express-validator";
import * as Audience from "../../../services/customerAudience.service.js";
import { asyncHandler } from "../../../utils/helpers/errorHandler.utils.js";
import ApiResponseUtil from "../../../utils/helpers/apiResponse.utils.js";
import {
  createCustomer,
  deleteCustomer,
  getCustomer,
  getCustomerBookings,
  getInboxCustomerContext,
  importCustomers,
  listCustomers,
  updateCustomer,
} from "../../../controllers/customer.controller.js";
import {
  bookingHistoryValidator,
  createCustomerValidator,
  customerIdValidator,
  importCustomersValidator,
  listCustomersValidator,
  updateCustomerValidator,
  validate,
} from "../../../utils/validators/customer.validator.js";
import {
  requireStaff,
  requireOwner,
  requireVerifiedEmail,
  verifyToken,
} from "../../../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyToken, requireVerifiedEmail, requireStaff);
router.get("/audience", asyncHandler(async (req, res) => ApiResponseUtil.success(res, await Audience.listAudience(req.user.userId))));
for (const kind of ["labels", "segments"]) {
  router.post(`/audience/${kind}`, requireOwner, asyncHandler(async (req, res) => ApiResponseUtil.created(res, { item: await Audience.saveAudience(req.user.userId, kind, req.body) })));
  router.put(`/audience/${kind}/:id`, requireOwner, asyncHandler(async (req, res) => ApiResponseUtil.success(res, { item: await Audience.saveAudience(req.user.userId, kind, req.body, req.params.id) })));
}
router.patch("/:customerId/labels/:labelId", param("customerId").isMongoId(), param("labelId").isMongoId(), body("add").isBoolean({ strict: true }), validate, asyncHandler(async (req, res) => ApiResponseUtil.success(res, await Audience.setCustomerLabel(req.user.userId, req.params.customerId, req.params.labelId, req.body.add))));

router.post("/import", importCustomersValidator, validate, importCustomers);
router.get("/", listCustomersValidator, validate, listCustomers);
router.post("/", createCustomerValidator, validate, createCustomer);
router.get("/:customerId/inbox-context", customerIdValidator, validate, getInboxCustomerContext);
router.get(
  "/:customerId/bookings",
  bookingHistoryValidator,
  validate,
  getCustomerBookings,
);
router.get("/:customerId", customerIdValidator, validate, getCustomer);
router.patch(
  "/:customerId",
  customerIdValidator,
  updateCustomerValidator,
  validate,
  updateCustomer,
);
router.delete("/:customerId", customerIdValidator, validate, deleteCustomer);

export default router;
