import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import request from "supertest";
import app from "../app.js";
import Business from "../src/models/business/business.model.js";
import Booking from "../src/models/booking.model.js";
import Category from "../src/models/common/categorySchema.js";
import Customer from "../src/models/customer.model.js";
import User from "../src/models/user.model.js";
import Note from "../src/models/conversationNote.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import Conversation from "../src/models/conversation.model.js";
import AutomationRule from "../src/models/automationRule.model.js";
import { processInboundAutomations } from "../src/services/automation.service.js";
import { getInbox } from "../src/services/message.service.js";

let mongod;
let ownsConnection = false;
let owner, other, staff, business, customer;

async function tenant(suffix) {
  const user = await User.create({ email: `${suffix}@test.com`, username: `context_${suffix}`, password: "Password123!", name: suffix, isEmailVerified: true, consentToDataProcessing: true, role: "owner" });
  const company = await Business.create({ name: suffix, type: "salon", ownerId: user._id });
  user.businessId = company._id;
  await user.save();
  return { user, company };
}

describe("Inbox customer context", function () {
  before(async function () {
    if (mongoose.connection.readyState !== 1) {
      mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
      await mongoose.connect(mongod.getUri());
      ownsConnection = true;
    }
    await Category.create({ name: "salon", displayName: "Salon", isActive: true });
    ({ user: owner, company: business } = await tenant("owner"));
    ({ user: other } = await tenant("other"));
    staff = await User.create({ email: "context-staff@test.com", username: "context_staff", password: "Password123!", name: "Staff", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    customer = await Customer.create({ businessId: business._id, name: "Ayesha", phone: "+923001234567", email: "ayesha@example.com", whatsappOptIn: true, consentGiven: true, waProfilePicture: "https://example.com/photo.jpg", privateNotes: "private" });
  });
  after(async function () {
    if (ownsConnection) { await mongoose.disconnect(); await mongod.stop(); }
  });
  const get = (user, id) => request(app).get(`/api/v1/customers/${id}/inbox-context`).set("Authorization", `Bearer ${user.generateAuthToken()}`);

  it("returns customer details and empty booking states without private notes", async function () {
    const res = await get(owner, customer._id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.customer.email, "ayesha@example.com");
    assert.equal(res.body.data.customer.photoUrl, "https://example.com/photo.jpg");
    assert.equal(res.body.data.customer.whatsappOptIn, true);
    assert.equal(res.body.data.customer.privateNotes, undefined);
    assert.equal(res.body.data.upcomingBooking, null);
    assert.deepEqual(res.body.data.recentBookings, []);
  });

  it("prevents access to another business and requires authentication", async function () {
    assert.equal((await get(other, customer._id)).status, 404);
    assert.equal((await request(app).get(`/api/v1/customers/${customer._id}/inbox-context`)).status, 401);
  });

  it("allows staff to see customer context for their business", async function () {
    const res = await get(staff, customer._id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.customer.name, "Ayesha");
  });

  it("stores team notes without sending messages and scopes access to the tenant", async function () {
    const path = `/api/v1/messages/conversations/${customer._id}/notes`;
    const auth = (user) => `Bearer ${user.generateAuthToken()}`;
    const count = await MessageLog.countDocuments({});
    const saved = await request(app).post(path).set("Authorization", auth(staff)).send({ text: "  Customer prefers afternoon appointments  " });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    assert.equal(saved.body.data.note.text, "Customer prefers afternoon appointments");
    assert.equal(saved.body.data.note.authorId.name, "Staff");
    const listed = await request(app).get(path).set("Authorization", auth(owner));
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.notes.length, 1);
    assert.equal((await request(app).get(path).set("Authorization", auth(other))).status, 404);
    assert.equal((await request(app).post(path).set("Authorization", auth(other)).send({ text: "Wrong tenant" })).status, 404);
    assert.equal((await request(app).post(path).set("Authorization", auth(owner)).send({ text: "   " })).status, 422);
    assert.equal((await request(app).post(path).set("Authorization", auth(owner)).send({ text: "a".repeat(4097) })).status, 422);
    assert.equal((await request(app).get(path)).status, 401);
    assert.equal(await MessageLog.countDocuments({}), count);
  });

  it("paginates notes without repeating entries", async function () {
    await Note.insertMany(Array.from({ length: 24 }, (_, i) => ({ businessId: business._id, customerId: customer._id, authorId: owner._id, text: `Note ${i}` })));
    const path = `/api/v1/messages/conversations/${customer._id}/notes`;
    const token = `Bearer ${owner.generateAuthToken()}`;
    const first = await request(app).get(path).set("Authorization", token);
    assert.equal(first.body.data.notes.length, 20);
    const second = await request(app).get(`${path}?before=${first.body.data.nextCursor}`).set("Authorization", token);
    assert.equal(second.body.data.notes.length, 5);
    assert.equal(second.body.data.nextCursor, null);
    assert.equal(new Set([...first.body.data.notes, ...second.body.data.notes].map((note) => note._id)).size, 25);
  });

  it("creates, edits and atomically applies owner macros without WhatsApp messages", async function () {
    const auth = `Bearer ${owner.generateAuthToken()}`;
    const count = await MessageLog.countDocuments({});
    const created = await request(app).post("/api/v1/messages/macros").set("Authorization", auth).send({ name: "Follow up", status: "pending", note: "Follow up tomorrow", assignment: "member", assignedTo: staff._id });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.macro._id;
    const edited = await request(app).put(`/api/v1/messages/macros/${id}`).set("Authorization", auth).send({ name: "Follow up", status: "pending", note: "Follow up next week", assignment: "member", assignedTo: staff._id });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    const applied = await request(app).post(`/api/v1/messages/macros/${id}/apply`).set("Authorization", auth).send({ customerId: customer._id });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    const state = await Conversation.findOne({ businessId: business._id, customerId: customer._id });
    assert.equal(state.status, "pending");
    assert.equal(String(state.assignedTo), String(staff._id));
    assert.ok(await Note.exists({ customerId: customer._id, text: "Follow up next week", authorId: owner._id }));
    assert.equal(await MessageLog.countDocuments({}), count);
    assert.equal((await request(app).delete(`/api/v1/messages/macros/${id}`).set("Authorization", auth)).status, 200);
  });

  it("blocks cross-tenant macros and staff assignment actions before saving a note", async function () {
    const auth = (u) => `Bearer ${u.generateAuthToken()}`;
    const saved = await request(app).post("/api/v1/messages/macros").set("Authorization", auth(owner)).send({ name: "Owner only", status: "resolved", note: "Must not be saved", assignment: "unassigned" });
    const id = saved.body.data.macro._id;
    const before = await Note.countDocuments({});
    assert.equal((await request(app).post(`/api/v1/messages/macros/${id}/apply`).set("Authorization", auth(staff)).send({ customerId: customer._id })).status, 403);
    assert.equal((await request(app).post(`/api/v1/messages/macros/${id}/apply`).set("Authorization", auth(other)).send({ customerId: customer._id })).status, 404);
    assert.equal((await request(app).post("/api/v1/messages/macros").set("Authorization", auth(staff)).send({ name: "Forbidden", status: "open" })).status, 403);
    assert.equal(await Note.countDocuments({}), before);
    const listed = await request(app).get("/api/v1/messages/macros").set("Authorization", auth(other));
    assert.deepEqual(listed.body.data.macros, []);
    const invalid = await request(app).post("/api/v1/messages/macros").set("Authorization", auth(owner)).send({ name: "Empty" });
    assert.equal(invalid.status, 422);
  });

  it("allows staff to apply note/status macros and rejects inactive assignees", async function () {
    const auth = (u) => `Bearer ${u.generateAuthToken()}`;
    const saved = await request(app).post("/api/v1/messages/macros").set("Authorization", auth(owner)).send({ name: "Resolve", status: "resolved", note: "Resolved by team" });
    const applied = await request(app).post(`/api/v1/messages/macros/${saved.body.data.macro._id}/apply`).set("Authorization", auth(staff)).send({ customerId: customer._id });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    const assigned = await request(app).post("/api/v1/messages/macros").set("Authorization", auth(owner)).send({ name: "Inactive target", note: "Should not save", assignment: "member", assignedTo: staff._id });
    await User.updateOne({ _id: staff._id }, { $set: { isActive: false } });
    const count = await Note.countDocuments({});
    const rejected = await request(app).post(`/api/v1/messages/macros/${assigned.body.data.macro._id}/apply`).set("Authorization", auth(owner)).send({ customerId: customer._id });
    assert.equal(rejected.status, 422);
    assert.equal(await Note.countDocuments({}), count);
    await User.updateOne({ _id: staff._id }, { $set: { isActive: true } });
  });

  it("previews rules without effects and applies a matching macro on inbound processing", async function () {
    const token = `Bearer ${owner.generateAuthToken()}`;
    const macro = await request(app).post("/api/v1/messages/macros").set("Authorization", token).send({ name: "Booking routing", status: "pending", note: "Booking enquiry" });
    const payload = { name: "Booking keyword", isActive: true, actionType: "macro", macroId: macro.body.data.macro._id, trigger: { type: "contains_any", keywords: ["booking"], matchCase: false }, priority: 10, stopProcessing: true };
    const saved = await request(app).post("/api/v1/automation-rules").set("Authorization", token).send(payload);
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    const count = await Note.countDocuments({});
    const messages = await MessageLog.countDocuments({});
    const preview = await request(app).post("/api/v1/automation-rules/preview").set("Authorization", token).send({ text: "Need a BOOKING please" });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.data.matches[0].name, "Booking keyword");
    assert.equal(await Note.countDocuments({}), count);
    assert.equal((await AutomationRule.findById(saved.body.data.rule._id)).metrics.matchedCount, 0);
    const result = await processInboundAutomations({ business, customer, inboundMessage: { _id: new mongoose.Types.ObjectId() }, text: "Need a BOOKING please" });
    assert.equal(result[0].action, "automation_macro_applied");
    assert.equal(await Note.countDocuments({}), count + 1);
    assert.equal(await MessageLog.countDocuments({}), messages);
    assert.equal((await Conversation.findOne({ businessId: business._id, customerId: customer._id })).status, "pending");
    await request(app).patch(`/api/v1/automation-rules/${saved.body.data.rule._id}`).set("Authorization", token).send({ isActive: false });
    assert.deepEqual(await processInboundAutomations({ business, customer, inboundMessage: {}, text: "booking" }), []);
  });

  it("blocks staff rule changes and foreign macros; enforces plan on reactivation", async function () {
    const auth = (u) => `Bearer ${u.generateAuthToken()}`;
    const foreign = await request(app).post("/api/v1/messages/macros").set("Authorization", auth(other)).send({ name: "Foreign routing", status: "open" });
    const invalid = await request(app).post("/api/v1/automation-rules").set("Authorization", auth(owner)).send({ name: "Foreign", actionType: "macro", macroId: foreign.body.data.macro._id, trigger: { keywords: ["hello"] } });
    assert.equal(invalid.status, 422);
    assert.equal((await request(app).post("/api/v1/automation-rules").set("Authorization", auth(staff)).send({})).status, 403);
    const draft = await request(app).post("/api/v1/automation-rules").set("Authorization", auth(owner)).send({ name: "Draft reply", isActive: false, trigger: { keywords: ["hi"] }, response: { text: "Hello" } });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    await Business.updateOne({ _id: business._id }, { $set: { "plan.limits.automationRules": 0 } });
    const denied = await request(app).patch(`/api/v1/automation-rules/${draft.body.data.rule._id}`).set("Authorization", auth(owner)).send({ isActive: true });
    assert.equal(denied.status, 403);
    assert.equal((await request(app).patch(`/api/v1/automation-rules/${draft.body.data.rule._id}`).set("Authorization", auth(other)).send({ name: "Wrong" })).status, 404);
  });

  it("matches trigger types and skips opted-out customers", async function () {
    for (const [type, keywords, text, expected] of [["exact_match", ["Hi"], "hi", true], ["contains_all", ["booking", "today"], "booking tomorrow", false], ["starts_with", ["book"], "booking", true]]) {
      const rule = new AutomationRule({ trigger: { type, keywords, matchCase: false } });
      assert.equal(rule.matches(text), expected);
    }
    assert.deepEqual(await processInboundAutomations({ business, customer: { ...customer.toObject(), optedOut: true }, inboundMessage: {}, text: "booking" }), []);
  });

  it("creates labels, applies them once, and dynamically filters customers and inbox", async function () {
    const auth = (u) => `Bearer ${u.generateAuthToken()}`;
    const label = await request(app).post("/api/v1/customers/audience/labels").set("Authorization", auth(owner)).send({ name: "Interested", color: "blue" });
    assert.equal(label.status, 201, JSON.stringify(label.body));
    const id = label.body.data.item._id;
    const path = `/api/v1/customers/${customer._id}/labels/${id}`;
    assert.equal((await request(app).patch(path).set("Authorization", auth(staff)).send({ add: true })).status, 200);
    await request(app).patch(path).set("Authorization", auth(staff)).send({ add: true });
    assert.equal((await Customer.findById(customer._id)).labelIds.length, 1);
    const segment = await request(app).post("/api/v1/customers/audience/segments").set("Authorization", auth(owner)).send({ name: "Interested opted-in", filters: { labelId: id, consent: "opted_in", minVisits: 0 } });
    assert.equal(segment.status, 201, JSON.stringify(segment.body));
    const segmentId = segment.body.data.item._id;
    const matches = await request(app).get(`/api/v1/customers?segmentId=${segmentId}`).set("Authorization", auth(owner));
    assert.equal(matches.status, 200);
    assert.equal(matches.body.data.customers.length, 1);
    await MessageLog.create({ businessId: business._id, customerId: customer._id, type: "manual", direction: "in", contentType: "text", content: "Interested", status: "delivered", sentAt: new Date() });
    assert.equal((await getInbox(owner._id, { segmentId })).total, 1);
    await Customer.updateOne({ _id: customer._id }, { $set: { optedOut: true } });
    assert.equal((await getInbox(owner._id, { segmentId })).total, 0);
    assert.equal((await request(app).get(`/api/v1/customers?segmentId=${segmentId}`).set("Authorization", auth(owner))).body.data.customers.length, 0);
    await Customer.updateOne({ _id: customer._id }, { $set: { optedOut: false } });
    assert.equal((await request(app).patch(path).set("Authorization", auth(owner)).send({ add: false })).status, 200);
    assert.equal((await getInbox(owner._id, { labelId: id })).total, 0);
    const edited = await request(app).put(`/api/v1/customers/audience/labels/${id}`).set("Authorization", auth(owner)).send({ name: "Follow-up", color: "amber" });
    assert.equal(edited.status, 200);
  });

  it("isolates audience definitions and membership; restricts management to owners", async function () {
    const auth = (u) => `Bearer ${u.generateAuthToken()}`;
    const label = await request(app).post("/api/v1/customers/audience/labels").set("Authorization", auth(other)).send({ name: "Other business", color: "green" });
    const id = label.body.data.item._id;
    assert.equal((await request(app).get(`/api/v1/customers?labelId=${id}`).set("Authorization", auth(owner))).status, 404);
    assert.equal((await request(app).patch(`/api/v1/customers/${customer._id}/labels/${id}`).set("Authorization", auth(owner)).send({ add: true })).status, 404);
    assert.equal((await request(app).post("/api/v1/customers/audience/labels").set("Authorization", auth(staff)).send({ name: "Forbidden", color: "blue" })).status, 403);
    assert.equal((await request(app).post("/api/v1/customers/audience/segments").set("Authorization", auth(owner)).send({ name: "Invalid", filters: { labelId: id } })).status, 404);
    assert.equal((await request(app).post("/api/v1/customers/audience/segments").set("Authorization", auth(owner)).send({ name: "Empty", filters: {} })).status, 422);
    assert.equal((await request(app).post("/api/v1/customers/audience/segments").set("Authorization", auth(owner)).send({ name: "Bad amount", filters: { minSpent: -1 } })).status, 422);
    assert.equal((await request(app).get("/api/v1/customers/audience")).status, 401);
  });

  it("returns the nearest active future booking and five latest past bookings for this tenant", async function () {
    const now = Date.now();
    const doc = (hours, extra = {}) => ({ _id: new mongoose.Types.ObjectId(), businessId: business._id, customerId: customer._id, scheduledAt: new Date(now + hours * 3600000), status: "confirmed", paymentStatus: "unpaid", totalAmount: 100, amountPaid: 0, serviceDetails: { name: `Service ${hours}` }, deletedAt: null, ...extra });
    const nearest = doc(2);
    const foreignBusiness = await Business.findOne({ ownerId: other._id });
    await Booking.collection.insertMany([doc(5), nearest, doc(1, { status: "cancelled" }), doc(0.5, { deletedAt: new Date() }), doc(0.25, { businessId: foreignBusiness._id }), ...[-1, -2, -3, -4, -5, -6].map((hours) => doc(hours)), doc(-0.5, { deletedAt: new Date() })]);
    const res = await get(owner, customer._id);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.upcomingBooking._id, nearest._id.toString());
    assert.equal(res.body.data.upcomingBooking.serviceName, "Service 2");
    assert.deepEqual(res.body.data.recentBookings.map((item) => item.serviceName), ["Service -1", "Service -2", "Service -3", "Service -4", "Service -5"]);
  });
});
