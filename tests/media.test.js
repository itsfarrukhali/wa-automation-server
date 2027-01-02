import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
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
import { processWhatsAppWebhook } from "../src/services/webhook.service.js";
import { buildMessageEventData } from "../src/services/realtime.service.js";
import { downloadWhatsAppMedia, trustedMediaUrl } from "../src/utils/whatsapp/mediaHandler.utils.js";
import { inspectMedia, safeMediaFilename, MAX_DOWNLOAD_BYTES } from "../src/utils/whatsapp/mediaPolicy.utils.js";
import { mediaRequestSlot } from "../src/middlewares/messageUpload.middleware.js";
import { setWhatsAppFetchImplementation, resetWhatsAppFetchImplementation } from "../src/utils/whatsapp/sendMessage.utils.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aU1cAAAAASUVORK5CYII=", "base64");
const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
// A structural Ogg/Opus header fixture, no recorded voice/music or customer data.
const opus = Buffer.alloc(80); opus.write("OggS"); opus.write("OpusHead", 28);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
let mongod;
before(async () => {
  mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri());
  await Promise.all([MessageLog.init(), Customer.init(), Conversation.init()]);
  await Category.updateOne({ name: "salon" }, { $set: { name: "salon", isActive: true } }, { upsert: true });
});
after(async () => { resetWhatsAppFetchImplementation(); await mongoose.disconnect(); await mongod.stop(); });
beforeEach(async () => {
  await Promise.all([User, Business, Customer, MessageLog, Conversation].map(Model => Model.deleteMany({})));
  setWhatsAppFetchImplementation(() => { throw new Error("Unexpected provider call"); });
});
async function context(tag = "a", open = true) {
  const user = await User.create({ email: `${tag}@media.test`, username: `media_${tag}`, password: "Password123!", name: `Owner ${tag}`, role: "owner", isEmailVerified: true, consentToDataProcessing: true });
  const business = await Business.create({ ownerId: user._id, name: `Salon ${tag}`, type: "salon", onboardingComplete: true, whatsappVerified: true, whatsapp: { connectionStatus: "connected", phoneNumberId: tag === "a" ? "123456789" : "987654321", accessToken: "synthetic-media-token", tokenExpiresAt: new Date(Date.now() + 86400000) } });
  user.businessId = business._id; await user.save();
  const customer = await Customer.create({ businessId: business._id, name: "Synthetic QA", phone: "+923001234567", whatsappOptIn: true, consentGiven: true, source: "manual" });
  if (open) await MessageLog.create({ businessId: business._id, customerId: customer._id, direction: "in", type: "inbound", content: "Hello", status: "delivered" });
  return { user, business, customer, token: user.generateAuthToken() };
}
function upload(c, bytes = png, name = "photo.png", mime = "image/png", caption) {
  const req = request(app).post("/api/v1/messages/media").set("Authorization", `Bearer ${c.token}`).field("customerId", String(c.customer._id));
  if (caption !== undefined) req.field("caption", caption);
  return req.attach("file", bytes, { filename: name, contentType: mime });
}
async function stored(c, extra = {}) {
  return MessageLog.create({ businessId: c.business._id, customerId: c.customer._id, direction: "in", type: "inbound", contentType: "media", content: "[image]", status: "delivered", media: { type: "image", providerId: "112233", mimeType: "image/png", filename: "photo.png", sha256: digest(png), ...extra } });
}
function downloadProvider(bytes = png, mime = "image/png", overrides = {}) {
  const calls = [];
  setWhatsAppFetchImplementation(async (url, options) => {
    calls.push({ url, options });
    if (url.startsWith("https://graph.facebook.com/")) return json({ id: "112233", url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=112233", mime_type: mime, file_size: bytes.length, sha256: digest(bytes), ...overrides });
    return new Response(bytes, { headers: { "content-type": mime } });
  });
  return calls;
}
describe("Private WhatsApp attachments", () => {
  it("uploads the inspected binary and sends the media ID, filename and caption with normal delivery tracking", async () => {
    const c = await context(); const calls = [];
    setWhatsAppFetchImplementation(async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith("/media")) {
        assert.ok(options.body instanceof FormData); assert.equal(options.body.get("type"), "application/pdf");
        assert.deepEqual(Buffer.from(await options.body.get("file").arrayBuffer()), pdf);
        return json({ id: "112233" });
      }
      const payload = JSON.parse(options.body);
      assert.deepEqual(payload.document, { id: "112233", filename: "invoice.pdf", caption: "Invoice for your visit" });
      return json({ messages: [{ id: "wamid.media-out" }] });
    });
    const result = await upload(c, pdf, "invoice.pdf", "application/pdf", "Invoice for your visit");
    assert.equal(result.status, 201, result.text); assert.equal(calls.length, 2);
    const publicMessage = result.body.data.message;
    assert.equal(publicMessage.status, "sent"); assert.equal(publicMessage.media.filename, "invoice.pdf");
    assert.equal(publicMessage.media.providerId, undefined); assert.equal(publicMessage.media.url, undefined);
    const saved = await MessageLog.findById(publicMessage._id); assert.equal(saved.media.providerId, "112233");
    assert.equal(buildMessageEventData(saved).message.media.providerId, undefined);
    assert.equal((await Business.findById(c.business._id)).plan.usage.messagesThisMonth, 1);
    await processWhatsAppWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "123456789" }, statuses: [{ id: "wamid.media-out", status: "read", timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });
    assert.equal((await MessageLog.findById(saved._id)).status, "read");
  });

  it("sends image and Opus audio with the correct message types and no unsupported audio caption", async () => {
    const c = await context(); const payloads = [];
    setWhatsAppFetchImplementation(async (url, options) => {
      if (url.endsWith("/media")) return json({ id: "112233" });
      payloads.push(JSON.parse(options.body)); return json({ messages: [{ id: `wamid.${payloads.length}` }] });
    });
    assert.equal((await upload(c)).status, 201);
    assert.equal((await upload(c, opus, "voice.ogg", "audio/ogg")).status, 201);
    assert.equal(payloads[0].type, "image"); assert.deepEqual(payloads[1].audio, { id: "112233" });
    assert.equal((await upload(c, opus, "voice.ogg", "audio/ogg", "Invalid caption")).status, 422);
    assert.equal(payloads.length, 2);
  });

  it("blocks foreign customers, missing consent, closed windows and exhausted plans before provider calls", async () => {
    const a = await context("a", false), b = await context("b");
    assert.equal((await upload({ ...a, customer: b.customer })).status, 404);
    assert.equal((await upload(a)).status, 422);
    await Customer.updateOne({ _id: b.customer._id }, { $set: { whatsappOptIn: false } });
    assert.equal((await upload(b)).status, 403);
    await Customer.updateOne({ _id: b.customer._id }, { $set: { whatsappOptIn: true } });
    await Business.updateOne({ _id: b.business._id }, { $set: { "plan.usage.messagesThisMonth": 500, "plan.limits.monthlyMessages": 500 } });
    assert.equal((await upload(b)).status, 403);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });

  it("rejects unauthorized/malformed/multiple/oversized and disguised executable uploads", async () => {
    const c = await context();
    assert.equal((await request(app).post("/api/v1/messages/media").attach("file", png, "photo.png")).status, 401);
    assert.equal((await request(app).post("/api/v1/messages/media").set("Authorization", `Bearer ${c.token}`).send({ customerId: c.customer._id })).status, 415);
    assert.equal((await request(app).post("/api/v1/messages/media").set("Authorization", `Bearer ${c.token}`).field("customerId", String(c.customer._id))).status, 422);
    assert.equal((await upload(c, Buffer.from("<svg><script>bad()</script></svg>"), "photo.png", "image/png")).status, 422);
    assert.equal((await upload(c, png, "program.exe", "image/png")).status, 422);
    assert.equal((await upload(c, png, "photo.png", "application/pdf")).status, 422);
    assert.equal((await upload(c, Buffer.alloc(8 * 1024 * 1024 + 1), "big.pdf", "application/pdf")).status, 413);
    const bigImage = Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)]);
    assert.equal((await upload(c, bigImage)).status, 413);
    assert.equal((await upload(c).attach("file", png, "second.png")).status, 422);
  });

  it("records provider upload/send failures without a false sent result or automatic resending", async () => {
    const c = await context(); let calls = 0;
    setWhatsAppFetchImplementation(async () => { calls++; return json({ error: "synthetic-provider-detail" }, 500); });
    assert.equal((await upload(c)).status, 502); assert.equal(calls, 1);
    assert.equal((await MessageLog.findOne({ direction: "out" })).status, "failed");
    await MessageLog.deleteMany({ direction: "out" });
    setWhatsAppFetchImplementation(async url => url.endsWith("/media") ? json({ id: "112233" }) : json({ messages: [] }));
    const response = await upload(c); assert.equal(response.status, 502);
    assert.equal((await MessageLog.findOne({ direction: "out" })).status, "failed");
    assert.equal((await Business.findById(c.business._id)).plan.usage.messagesThisMonth, 0);
  });

  it("persists inbound image/document/voice metadata and captions once without downloading during webhook handling", async () => {
    const c = await context();
    for (const type of ["image", "document", "audio"]) {
      const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "123456789" }, messages: [{ from: "923001234567", id: `wamid.in.${type}`, type, timestamp: String(Math.floor(Date.now() / 1000)), [type]: { id: "112233", mime_type: type === "audio" ? "audio/ogg; codecs=opus" : type === "image" ? "image/png" : "application/pdf", filename: "../invoice.pdf", caption: type === "audio" ? undefined : "A caption", voice: type === "audio", sha256: digest(png) } }] } }] }] };
      await processWhatsAppWebhook(payload); await processWhatsAppWebhook(payload);
      const saved = await MessageLog.findOne({ waMessageId: `wamid.in.${type}` });
      assert.equal(saved.media.providerId, "112233"); assert.equal(saved.media.type, type);
      assert.equal(saved.media.voice, type === "audio"); assert.equal(saved.media.url, undefined);
      assert.equal(saved.content, type === "audio" ? "[audio]" : "A caption");
      assert.equal(saved.toJSON().media.sha256, undefined);
      assert.equal(await MessageLog.countDocuments({ waMessageId: saved.waMessageId }), 1);
    }
  });

  it("serves verified private binary only to this business, including authenticated staff", async () => {
    const a = await context(), b = await context("b"); const m = await stored(a); const calls = downloadProvider();
    assert.equal((await request(app).get(`/api/v1/messages/${m._id}/media`)).status, 401);
    assert.equal((await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${b.token}`)).status, 404);
    assert.equal(calls.length, 0);
    const result = await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${a.token}`);
    assert.equal(result.status, 200, result.text); assert.deepEqual(result.body, png);
    assert.equal(result.headers["cache-control"], "private, no-store"); assert.match(result.headers["content-disposition"], /^inline/);
    assert.ok(calls[0].url.includes("phone_number_id=123456789")); assert.equal(calls[1].options.redirect, "manual");
    const staff = await User.create({ email: "staff@media.test", username: "media_staff", name: "Staff", password: "Password123!", businessId: a.business._id, role: "staff", isEmailVerified: true, consentToDataProcessing: true });
    assert.equal((await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${staff.generateAuthToken()}`)).status, 200);
    await Customer.updateOne({ _id: a.customer._id }, { $set: { status: "deleted", deletedAt: new Date() } });
    assert.equal((await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${a.token}`)).status, 404);
  });

  it("forces documents to download with sanitized filenames and an isolated content policy", async () => {
    const c = await context(); const m = await stored(c, { type: "document", mimeType: "application/pdf", filename: 'C:\\temp\\invoice.pdf', sha256: digest(pdf) });
    downloadProvider(pdf, "application/pdf");
    const result = await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${c.token}`);
    assert.equal(result.status, 200); assert.match(result.headers["content-disposition"], /^attachment/);
    assert.match(result.headers["content-disposition"], /invoice.pdf/); assert.ok(!result.headers["content-disposition"].includes("temp"));
    assert.match(result.headers["content-security-policy"], /sandbox/);
  });

  it("reports missing and expired media clearly and never exposes raw provider error details", async () => {
    const c = await context(); const m = await stored(c, { providerId: undefined });
    assert.equal((await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${c.token}`)).status, 410);
    await MessageLog.updateOne({ _id: m._id }, { $set: { "media.providerId": "112233" } });
    setWhatsAppFetchImplementation(async () => json({ secret: "synthetic-private-provider-detail" }, 404));
    const result = await request(app).get(`/api/v1/messages/${m._id}/media`).set("Authorization", `Bearer ${c.token}`);
    assert.equal(result.status, 410); assert.ok(!result.text.includes("synthetic-private"));
  });

  it("refreshes a stale download URL once and verifies the actual bytes and digest", async () => {
    let lookups = 0, downloads = 0;
    setWhatsAppFetchImplementation(async url => {
      if (url.startsWith("https://graph.facebook.com/")) { lookups++; return json({ id: "112233", url: "https://lookaside.fbsbx.com/a", mime_type: "image/png", sha256: digest(png) }); }
      downloads++; return downloads === 1 ? new Response(null, { status: 404 }) : new Response(png);
    });
    const args = { phoneNumberId: "123456789", accessToken: "synthetic", media: { providerId: "112233", filename: "photo.png" } };
    assert.deepEqual((await downloadWhatsAppMedia(args)).buffer, png); assert.equal(lookups, 2);
    downloadProvider(png, "image/png", { sha256: "0".repeat(64) });
    await assert.rejects(downloadWhatsAppMedia(args), /integrity/);
    downloadProvider(png, "application/pdf"); await assert.rejects(downloadWhatsAppMedia(args), /declared type/);
  });

  it("rejects unsafe URLs, redirects and oversized provider responses without forwarding credentials", async () => {
    for (const url of ["http://lookaside.fbsbx.com/a", "https://127.0.0.1/a", "https://lookaside.fbsbx.com.evil.test/a", "https://user:pass@lookaside.fbsbx.com/a", "https://lookaside.fbsbx.com:444/a"]) assert.throws(() => trustedMediaUrl(url));
    const args = { phoneNumberId: "123456789", accessToken: "synthetic", media: { providerId: "112233", filename: "photo.png" } };
    const calls = downloadProvider(png, "image/png", { url: "https://127.0.0.1/private" });
    await assert.rejects(downloadWhatsAppMedia(args), /Untrusted/); assert.equal(calls.length, 1);
    downloadProvider(png, "image/png", { file_size: MAX_DOWNLOAD_BYTES + 1 });
    await assert.rejects(downloadWhatsAppMedia(args), e => e.statusCode === 413);
    setWhatsAppFetchImplementation(async url => url.startsWith("https://graph.facebook.com/") ? json({ id: "112233", url: "https://lookaside.fbsbx.com/a" }) : new Response(null, { status: 302, headers: { location: "https://evil.test" } }));
    await assert.rejects(downloadWhatsAppMedia(args), e => e.statusCode === 502);
    setWhatsAppFetchImplementation(async url => url.startsWith("https://graph.facebook.com/") ? json({ id: "112233", url: "https://lookaside.fbsbx.com/a" }) : new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(MAX_DOWNLOAD_BYTES + 1)); controller.close(); } })));
    await assert.rejects(downloadWhatsAppMedia(args), e => e.statusCode === 413);
  });

  it("validates text, MIME and filenames independently of client hints", async () => {
    assert.equal((await inspectMedia(opus, { mimeType: "audio/ogg; codecs=opus", filename: "voice.ogg" })).type, "audio");
    assert.equal((await inspectMedia(Buffer.from("Safe text"), { mimeType: "text/plain", filename: "note.txt" })).mimeType, "text/plain");
    await assert.rejects(inspectMedia(Buffer.from("<html>unsafe</html>"), { mimeType: "text/plain", filename: "note.txt" }));
    await assert.rejects(inspectMedia(png, { mimeType: "application/pdf", filename: "invoice.pdf" }));
    assert.equal(safeMediaFilename("../unsafe\r\n.txt"), "unsafe.txt");
  });

  it("bounds concurrent media memory and retains the slot while a disconnected provider send finishes", () => {
    const req = () => ({ user: { userId: "synthetic-slot-user" } });
    const res = () => Object.assign(new EventEmitter(), { locals: {} });
    const first = req(), second = req(), one = res(), two = res();
    mediaRequestSlot(first, one, error => assert.equal(error, undefined));
    mediaRequestSlot(second, two, error => assert.equal(error, undefined));
    one.locals.mediaWorking = true; one.emit("close");
    mediaRequestSlot(req(), res(), error => assert.equal(error.statusCode, 429));
    first.releaseMediaSlot(); first.releaseMediaSlot();
    const third = req(), three = res(); mediaRequestSlot(third, three, error => assert.equal(error, undefined));
    two.emit("finish"); three.emit("close");
  });
});
