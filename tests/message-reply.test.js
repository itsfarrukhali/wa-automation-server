import assert from "node:assert/strict";
import mongoose from "mongoose";
import request from "supertest";
import { MongoMemoryServer } from "mongodb-memory-server";
import app from "../app.js";
import User from "../src/models/user.model.js";
import Business from "../src/models/business/business.model.js";
import Category from "../src/models/common/categorySchema.js";
import Customer from "../src/models/customer.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import Conversation from "../src/models/conversation.model.js";
import { getConversationThread, sendTextMessage } from "../src/services/message.service.js";
import { processWhatsAppWebhook } from "../src/services/webhook.service.js";
import { buildMessageEventData } from "../src/services/realtime.service.js";
import { setWhatsAppFetchImplementation, resetWhatsAppFetchImplementation } from "../src/utils/whatsapp/sendMessage.utils.js";

let mongod;
before(async () => {
  mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri());
  await Promise.all([MessageLog.init(), Customer.init(), Conversation.init()]);
  await Category.updateOne({ name: "salon" }, { $set: { name: "salon", isActive: true } }, { upsert: true });
});
after(async () => { resetWhatsAppFetchImplementation(); await mongoose.disconnect(); await mongod.stop(); });
beforeEach(async () => {
  await Promise.all([User, Business, Customer, MessageLog, Conversation].map(Model => Model.deleteMany({})));
  setWhatsAppFetchImplementation(() => { throw new Error("Provider should not be called"); });
});
async function context(tag = "a") {
  const user = await User.create({ email: `${tag}@reply.test`, username: `reply_${tag}`, password: "Password123!", name: "QA Owner", role: "owner", isEmailVerified: true, consentToDataProcessing: true });
  const business = await Business.create({ ownerId: user._id, name: "QA Salon", type: "salon", onboardingComplete: true, whatsappVerified: true, whatsapp: { phoneNumberId: tag === "a" ? "123456789" : "987654321", connectionStatus: "connected", accessToken: "synthetic-reply-token", tokenExpiresAt: new Date(Date.now() + 86400000) } });
  user.businessId = business._id; await user.save();
  const customer = await Customer.create({ businessId: business._id, name: "QA Customer", phone: "+923001234567", whatsappOptIn: true, consentGiven: true, source: "manual" });
  const original = await log({ business, customer }, { waMessageId: `wamid.source.${tag}`, content: "Can I book tomorrow?", sentAt: new Date(Date.now() - 3600000) });
  return { user, business, customer, original, token: user.generateAuthToken() };
}
function log(c, extra = {}) {
  return MessageLog.create({ businessId: c.business._id, customerId: c.customer._id, type: "inbound", direction: "in", contentType: "text", content: "Source", status: "delivered", ...extra });
}
function provider() {
  const payloads = [];
  setWhatsAppFetchImplementation(async (url, options) => {
    if (url.endsWith("/media")) return Response.json({ id: "112233" });
    payloads.push(JSON.parse(options.body)); return Response.json({ messages: [{ id: `wamid.reply.${payloads.length}` }] });
  });
  return payloads;
}
function text(c, replyToMessageId = String(c.original._id), extra = {}) {
  return request(app).post("/api/v1/messages/text").set("Authorization", `Bearer ${c.token}`).send({ customerId: String(c.customer._id), text: "Yes, certainly", ...(replyToMessageId === undefined ? {} : { replyToMessageId }), ...extra });
}
describe("Quoted WhatsApp replies", () => {
  it("sends the server-resolved text context, persists it and resolves a quote outside the loaded history page", async () => {
    const c = await context(); const payloads = provider();
    const result = await text(c, String(c.original._id), { context: { message_id: "forged-client-reference" } });
    assert.equal(result.status, 201, result.text); assert.deepEqual(payloads[0].context, { message_id: "wamid.source.a" });
    assert.equal(result.body.data.message.context.replyToMessageId, String(c.original._id));
    const thread = await getConversationThread(String(c.user._id), String(c.customer._id), { limit: 1 });
    assert.equal(thread.messages.length, 1); assert.equal(thread.messages[0].replyTo.text, "Can I book tomorrow?");
    assert.equal(thread.messages[0].replyTo.messageId, String(c.original._id)); assert.equal(thread.messages[0].canReply, true);
    await MessageLog.updateOne({ _id: c.original._id }, { $set: { status: "deleted" } });
    const afterDelete = await getConversationThread(String(c.user._id), String(c.customer._id), { limit: 1 });
    assert.equal(afterDelete.messages[0].replyTo.available, false);
  });

  it("preserves reply context in the complete multipart attachment path including caption", async () => {
    const c = await context(); const payloads = provider();
    const result = await request(app).post("/api/v1/messages/media").set("Authorization", `Bearer ${c.token}`)
      .field("customerId", String(c.customer._id)).field("caption", "Details").field("replyToMessageId", String(c.original._id))
      .attach("file", Buffer.from("Safe text attachment"), { filename: "details.txt", contentType: "text/plain" });
    assert.equal(result.status, 201, result.text); assert.deepEqual(payloads[0].context, { message_id: "wamid.source.a" });
    assert.equal(payloads[0].document.caption, "Details"); assert.equal(result.body.data.message.context.replyToMessageId, String(c.original._id));
  });

  it("rejects foreign-business, other-customer, missing and invalid reply targets before provider calls", async () => {
    const a = await context(), b = await context("b");
    assert.equal((await text(a, String(b.original._id))).status, 404);
    const second = await Customer.create({ businessId: a.business._id, name: "Other Customer", phone: "+923001234568", whatsappOptIn: true });
    const other = await log({ ...a, customer: second }, { waMessageId: "wamid.other" });
    assert.equal((await text(a, String(other._id))).status, 404);
    assert.equal((await text(a, String(new mongoose.Types.ObjectId()))).status, 404);
    assert.equal((await text(a, "bad-target")).status, 422);
    await assert.rejects(sendTextMessage(String(a.user._id), { customerId: String(a.customer._id), text: "Hello", replyToMessageId: [] }), error => error.statusCode === 422);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });

  it("rejects pending, failed/deleted and untracked messages as reply targets", async () => {
    const c = await context();
    for (const status of ["pending", "failed", "deleted"]) {
      await MessageLog.updateOne({ _id: c.original._id }, { $set: { status } });
      assert.equal((await text(c)).status, 422);
    }
    await MessageLog.updateOne({ _id: c.original._id }, { $set: { status: "sent" }, $unset: { waMessageId: 1 } });
    assert.equal((await text(c)).status, 422);
  });

  it("does not bypass consent, quotas or the customer-service window and refuses template quote requests", async () => {
    const c = await context();
    await Customer.updateOne({ _id: c.customer._id }, { $set: { optedOut: true } }); assert.equal((await text(c)).status, 403);
    await Customer.updateOne({ _id: c.customer._id }, { $set: { optedOut: false } });
    await Business.updateOne({ _id: c.business._id }, { $set: { "plan.usage.messagesThisMonth": 500, "plan.limits.monthlyMessages": 500 } }); assert.equal((await text(c)).status, 403);
    await Business.updateOne({ _id: c.business._id }, { $set: { "plan.usage.messagesThisMonth": 0 } });
    await MessageLog.updateOne({ _id: c.original._id }, { $set: { direction: "out", type: "manual", status: "sent" } }); assert.equal((await text(c)).status, 422);
    const template = await request(app).post("/api/v1/messages/template").set("Authorization", `Bearer ${c.token}`).send({ customerId: String(c.customer._id), templateName: "approved", replyToMessageId: String(c.original._id) });
    assert.equal(template.status, 422);
  });

  it("retains the quoted target on provider failure without marking the reply sent", async () => {
    const c = await context();
    setWhatsAppFetchImplementation(async () => Response.json({ error: { message: "Synthetic provider failure" } }, { status: 500 }));
    assert.equal((await text(c)).status, 502);
    const failed = await MessageLog.findOne({ direction: "out" }); assert.equal(failed.status, "failed");
    assert.equal(String(failed.context.replyToMessageId), String(c.original._id));
  });

  it("does not claim a quoted reply was sent without the provider's message confirmation", async () => {
    const c = await context(); setWhatsAppFetchImplementation(async () => Response.json({ messages: [] }));
    assert.equal((await text(c)).status, 502);
    assert.equal((await MessageLog.findOne({ direction: "out" })).status, "failed");
  });

  it("resolves incoming WhatsApp quoted context and safely marks foreign/missing originals unavailable", async () => {
    const a = await context(), b = await context("b");
    const payload = waId => ({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "123456789" }, messages: [{ from: "923001234567", id: `wamid.in.reply.${waId}`, type: "text", text: { body: "Customer quoted this" }, timestamp: String(Math.floor(Date.now() / 1000)), context: { id: waId } }] } }] }] });
    await processWhatsAppWebhook(payload("wamid.source.a"));
    let thread = await getConversationThread(String(a.user._id), String(a.customer._id), { limit: 1 });
    assert.equal(thread.messages[0].replyTo.available, true); assert.equal(thread.messages[0].replyTo.text, "Can I book tomorrow?");
    const saved = await MessageLog.findById(thread.messages[0]._id); assert.equal(buildMessageEventData(saved).message.context.replyToWaMessageId, "wamid.source.a");
    await processWhatsAppWebhook(payload(b.original.waMessageId));
    thread = await getConversationThread(String(a.user._id), String(a.customer._id), { limit: 1 });
    assert.deepEqual(thread.messages[0].replyTo, { available: false, text: "Original message unavailable" });
  });

  it("keeps ordinary text unquoted even if a client supplies raw provider context", async () => {
    const c = await context(); const payloads = provider();
    const result = await request(app).post("/api/v1/messages/text").set("Authorization", `Bearer ${c.token}`).send({ customerId: String(c.customer._id), text: "Ordinary text", context: { message_id: "forged" } });
    assert.equal(result.status, 201); assert.equal(payloads[0].context, undefined);
  });
});
