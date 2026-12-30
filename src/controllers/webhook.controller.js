import ApiResponseUtil from "../utils/helpers/apiResponse.utils.js";
import { asyncHandler } from "../utils/helpers/errorHandler.utils.js";
import logger from "../lib/logger.js";
import * as WebhookService from "../services/webhook.service.js";

export const verifyWhatsAppWebhook = asyncHandler(async (req, res) => {
  const challenge = WebhookService.verifyWhatsAppWebhook(req.query);
  return res.status(200).send(challenge);
});

export const receiveWhatsAppWebhook = asyncHandler(async (req, res) => {
  WebhookService.verifyWhatsAppWebhookSignature({
    signature: req.get("x-hub-signature-256"),
    rawBody: req.rawBody,
  });
  const receivedAt = Date.now();
  const providerTimes = (req.body?.entry || []).flatMap((entry) =>
    (entry.changes || []).flatMap((change) =>
      (change.value?.messages || []).map((message) => Number(message.timestamp) * 1000),
    ),
  ).filter((timestamp) => Number.isFinite(timestamp) && timestamp > 0);
  logger.info("whatsapp_webhook_received", {
    requestId: req.requestId,
    inboundCount: providerTimes.length,
    // This includes provider delivery time and clock skew; it is not proof of
    // where a delay occurred until compared with processingDurationMs.
    oldestInboundAgeMs: providerTimes.length ? (req.receivedAt || receivedAt) - Math.min(...providerTimes) : null,
    middlewareDurationMs: receivedAt - (req.receivedAt || receivedAt),
  });
  const result = await WebhookService.processWhatsAppWebhook(req.body);
  logger.info("whatsapp_webhook_processed", {
    requestId: req.requestId,
    processed: result.processed,
    ignored: result.ignored,
    actions: result.results.map((item) => item.action),
    processingDurationMs: Date.now() - receivedAt,
  });
  return ApiResponseUtil.success(res, result, "Webhook processed");
});
