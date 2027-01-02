import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import mongoose from "mongoose";
import request from "supertest";
import { MongoMemoryServer } from "mongodb-memory-server";
import app from "../app.js";
import { env } from "../src/lib/env.js";
import User from "../src/models/user.model.js";
import Business from "../src/models/business/business.model.js";
import Category from "../src/models/common/categorySchema.js";
import Customer from "../src/models/customer.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import { processWhatsAppWebhook } from "../src/services/webhook.service.js";
import { buildMessageEventData } from "../src/services/realtime.service.js";
import { inboundMedia } from "../src/utils/whatsapp/inboundMedia.utils.js";

let mongod;
const original = { required: env.WEBHOOK_SIGNATURE_REQUIRED, secret: env.META_APP_SECRET };
before(async () => {
  mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri());
  await MessageLog.init(); await Customer.init();
  await Category.updateOne({ name: "salon" }, { $set: { name: "salon", isActive: true } }, { upsert: true });
  env.WEBHOOK_SIGNATURE_REQUIRED = "true"; env.META_APP_SECRET = "synthetic-inbound-media-secret";
});
after(async () => { env.WEBHOOK_SIGNATURE_REQUIRED = original.required; env.META_APP_SECRET = original.secret; await mongoose.disconnect(); await mongod.stop(); });
beforeEach(async () => { await Promise.all([User, Business, Customer, MessageLog].map(Model => Model.deleteMany({}))); });
async function context(tag = "a") {
  const user = await User.create({ email: `${tag}@inbound-media.test`, username: `inbound_${tag}`, password: "Password123!", name: "Synthetic QA", role: "owner", isEmailVerified: true, consentToDataProcessing: true });
  const business = await Business.create({ ownerId: user._id, name: "QA Media", type: "salon", onboardingComplete: true, whatsappVerified: true, whatsapp: { phoneNumberId: tag === "a" ? "123456789" : "987654321", connectionStatus: "connected", accessToken: "synthetic-token", tokenExpiresAt: new Date(Date.now() + 86400000) } });
  const customer = await Customer.create({ businessId: business._id, name: "QA Customer", phone: "+923001234567", whatsappOptIn: true, consentGiven: true, source: "manual" });
  return { business, customer };
}
function payload(type = "image", phoneNumberId = "123456789") {
  return { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneNumberId }, messages: [{ from: "923001234567", id: `wamid.fixture.${type}`, type, timestamp: String(Math.floor(Date.now() / 1000)), [type]: { id: "112233", mime_type: type === "audio" ? "audio/ogg; codecs=opus" : type === "image" ? "image/png" : "application/pdf", voice: type === "audio", filename: "../invoice.pdf", sha256: "f".repeat(64), caption: type === "audio" ? undefined : "A caption" } }] } }] }] };
}
describe("Deployed-version inbound media hotfix", () => {
  it("persists private media IDs, captions and voice markers from correctly signed real HTTP webhook requests", async () => {
    await context();
    for (const type of ["image", "audio", "document"]) {
      const body = JSON.stringify(payload(type));
      const signature = `sha256=${createHmac("sha256", env.META_APP_SECRET).update(body).digest("hex")}`;
      const result = await request(app).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("x-hub-signature-256", signature).send(body);
      assert.equal(result.status, 200, result.text);
      const saved = await MessageLog.findOne({ waMessageId: `wamid.fixture.${type}` });
      assert.equal(saved.contentType, "media"); assert.equal(saved.media.type, type); assert.equal(saved.media.providerId, "112233");
      assert.equal(saved.media.voice, type === "audio"); assert.equal(saved.media.filename, "invoice.pdf");
      assert.equal(saved.content, type === "audio" ? "[audio]" : "A caption");
      assert.equal(saved.toJSON().media.providerId, undefined); assert.equal(saved.toJSON().media.sha256, undefined);
      const event = buildMessageEventData(saved); assert.equal(event.message.media.type, type); assert.equal(event.message.media.providerId, undefined);
    }
  });
  it("rejects unsigned requests before persisting media", async () => {
    await context();
    assert.equal((await request(app).post("/api/v1/webhooks/whatsapp").send(payload())).status, 401);
    assert.equal(await MessageLog.countDocuments({}), 0);
  });
  it("repairs an older placeholder only on a genuine provider replay without duplicating messages or interactions", async () => {
    const c = await context(); await processWhatsAppWebhook(payload());
    const before = await Customer.findById(c.customer._id).select("+interactions");
    await MessageLog.updateOne({ waMessageId: "wamid.fixture.image" }, { $unset: { media: 1 } });
    await processWhatsAppWebhook(payload()); await processWhatsAppWebhook(payload());
    const saved = await MessageLog.findOne({ waMessageId: "wamid.fixture.image" });
    assert.equal(saved.media.providerId, "112233"); assert.equal(await MessageLog.countDocuments({}), 1);
    const after = await Customer.findById(c.customer._id).select("+interactions");
    assert.equal(after.interactions.length, before.interactions.length);
  });
  it("does not attach a foreign business's media on a duplicate provider message ID", async () => {
    await context(); await context("b"); await processWhatsAppWebhook(payload());
    await assert.rejects(processWhatsAppWebhook(payload("image", "987654321")), error => error.statusCode === 409);
    assert.equal(await MessageLog.countDocuments({}), 1);
  });
  it("normalizes voice MIME and filenames, omits untrusted IDs and never manufactures references", () => {
    const media = inboundMedia({ type: "audio", audio: { id: "https://private.test", mime_type: "audio/ogg; codecs=opus", filename: "../voice\r\n.ogg", voice: true } });
    assert.equal(media.providerId, undefined); assert.equal(media.mimeType, "audio/ogg"); assert.equal(media.filename, "voice.ogg");
    assert.equal(inboundMedia({ type: "text", text: { body: "Hello" } }), undefined);
  });
  it("forwards incoming quoted context immediately without forwarding unrelated context metadata", () => {
    const event = buildMessageEventData({ _id: new mongoose.Types.ObjectId(), customerId: new mongoose.Types.ObjectId(), waMessageId: "wamid.new-reply", status: "delivered", context: { replyToWaMessageId: "wamid.original", forwardedFrom: "private-source" } });
    assert.equal(event.message.canReply, true);
    assert.deepEqual(event.message.context, { replyToMessageId: undefined, replyToWaMessageId: "wamid.original" });
  });
});
