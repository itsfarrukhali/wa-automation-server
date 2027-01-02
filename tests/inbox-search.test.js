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
import Preference from "../src/models/inboxPreference.model.js";
import { getInbox, getConversationThread } from "../src/services/message.service.js";
import { setConversationPin } from "../src/services/inboxSearch.service.js";
import { setWhatsAppFetchImplementation, resetWhatsAppFetchImplementation } from "../src/utils/whatsapp/sendMessage.utils.js";

let mongod, ownConnection = false;
before(async () => {
  if (mongoose.connection.readyState !== 1) { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); ownConnection = true; }
  await Promise.all([Preference.init(), Customer.init(), MessageLog.init(), Conversation.init()]);
  await Category.updateOne({ name: "salon" }, { $set: { name: "salon", isActive: true } }, { upsert: true });
});
beforeEach(async () => {
  await Promise.all([User, Business, Customer, MessageLog, Conversation, Preference].map(Model => Model.deleteMany({})));
  setWhatsAppFetchImplementation(() => { throw new Error("Search and pins must never call the provider"); });
});
after(async () => { resetWhatsAppFetchImplementation(); if (ownConnection) { await mongoose.disconnect(); await mongod.stop(); } });

async function context(tag = "a", timezone = "Asia/Karachi") {
  const user = await User.create({ email: `${tag}@inbox.test`, username: `inbox_${tag}`, password: "Password123!", name: `Owner ${tag}`, role: "owner", isEmailVerified: true, consentToDataProcessing: true });
  const business = await Business.create({ ownerId: user._id, name: `Salon ${tag}`, type: "salon", timezone, onboardingComplete: true });
  user.businessId = business._id; await user.save();
  const customer = await createCustomer(business._id, 1, "Ayesha Khan");
  return { user, business, customer };
}
function createCustomer(businessId, number, name = `Customer ${number}`) {
  return Customer.create({ businessId, name, phone: `+92300${String(number).padStart(7, "0")}`, whatsappOptIn: true, consentGiven: true, source: "manual" });
}
function message(c, content, sentAt = new Date(), extra = {}) {
  return MessageLog.create({ businessId: c.business._id, customerId: c.customer._id, type: "manual", direction: "out", content, sentAt, status: "sent", ...extra });
}

describe("Inbox search, dated history and personal bounded pins", () => {
  it("matches old content without replacing the latest preview, unread count or needs-reply state", async () => {
    const c = await context();
    const old = await message(c, "old appointment needle", new Date("2026-01-01"), { direction: "in", type: "inbound", requiredHumanIntervention: true });
    const latest = await message(c, "Latest reply", new Date("2026-01-02"));
    const result = await getInbox(String(c.user._id), { search: "needle" });
    assert.equal(result.total, 1); const row = result.conversations[0];
    assert.equal(String(row.lastMessage._id), String(latest._id)); assert.equal(String(row.searchMatch._id), String(old._id));
    assert.equal(row.unreadCount, 1); assert.equal(row.needsHuman, false);
    assert.equal((await getInbox(String(c.user._id), { search: "needle", status: "needs_human" })).total, 0);
  });

  it("finds names, formatted/local phone numbers and contacts with no conversation", async () => {
    const c = await context();
    for (const search of ["AYESHA", "+92 300 0000001", "03000000001"]) {
      const result = await getInbox(String(c.user._id), { search }); assert.equal(result.total, 1); assert.equal(result.conversations[0].lastMessage, null);
    }
    assert.equal((await getInbox(String(c.user._id))).total, 0);
    assert.equal((await getInbox(String(c.user._id), { searchScope: "contacts" })).total, 1);
  });

  it("distinguishes contact/message/file scopes and treats regex punctuation literally", async () => {
    const c = await context(); await message(c, "literal .* offer");
    await message(c, "Document caption", new Date(), { contentType: "media", media: { type: "document", filename: "invoice[1].pdf" } });
    assert.equal((await getInbox(String(c.user._id), { search: ".*", searchScope: "messages" })).total, 1);
    assert.equal((await getInbox(String(c.user._id), { search: "unmatched.*", searchScope: "messages" })).total, 0);
    assert.equal((await getInbox(String(c.user._id), { search: "invoice[1].pdf", searchScope: "files" })).total, 1);
    assert.equal((await getInbox(String(c.user._id), { searchScope: "files" })).total, 1);
    assert.equal((await getInbox(String(c.user._id), { search: "Ayesha", searchScope: "messages" })).total, 0);
    assert.equal((await getInbox(String(c.user._id), { search: "offer", searchScope: "contacts" })).total, 0);
  });

  it("never returns foreign/deleted customers or foreign message matches and rejects foreign anchors/pins", async () => {
    const a = await context("a"), b = await context("b"); await message(b, "foreign private phrase");
    assert.equal((await getInbox(String(a.user._id), { search: "foreign private" })).total, 0);
    const foreign = await message(b, "foreign anchor");
    await assert.rejects(getConversationThread(String(a.user._id), String(a.customer._id), { anchorId: String(foreign._id) }), e => e.statusCode === 404);
    await assert.rejects(setConversationPin(String(a.user._id), String(b.customer._id), true), e => e.statusCode === 404);
    await setConversationPin(String(a.user._id), String(a.customer._id), true);
    await Customer.updateOne({ _id: a.customer._id }, { $set: { status: "deleted", deletedAt: new Date() } });
    const inbox = await getInbox(String(a.user._id), { searchScope: "contacts" }); assert.equal(inbox.total, 0); assert.equal(inbox.pinnedCustomerIds.length, 0);
  });

  it("sorts pins before newest activity, retains total and paginates after filters", async () => {
    const c = await context(); const customers = [c.customer];
    for (let i = 2; i <= 7; i++) customers.push(await createCustomer(c.business._id, i));
    for (let i = 0; i < customers.length; i++) await message({ ...c, customer: customers[i] }, "message", new Date(2026, 0, i + 1));
    await setConversationPin(String(c.user._id), String(customers[0]._id), true);
    const first = await getInbox(String(c.user._id), { limit: 2 });
    assert.equal(first.total, 7); assert.equal(String(first.conversations[0].customer._id), String(customers[0]._id));
    assert.equal(String(first.conversations[1].customer._id), String(customers[6]._id)); assert.equal(first.pagination.hasMore, true);
    const last = await getInbox(String(c.user._id), { limit: 2, page: 4 }); assert.equal(last.conversations.length, 1); assert.equal(last.pagination.hasMore, false);
    await message({ ...c, customer: customers[2] }, "new activity", new Date("2030-01-01"));
    assert.equal(String((await getInbox(String(c.user._id))).conversations[1].customer._id), String(customers[2]._id));
  });

  it("atomically admits only three concurrent pins, is idempotent and frees an unpinned slot", async () => {
    const c = await context(); const customers = [c.customer]; for (let i = 2; i <= 5; i++) customers.push(await createCustomer(c.business._id, i));
    const attempts = await Promise.allSettled(customers.map(customer => setConversationPin(String(c.user._id), String(customer._id), true)));
    assert.equal(attempts.filter(a => a.status === "fulfilled").length, 3);
    assert.ok(attempts.filter(a => a.status === "rejected").every(a => a.reason.statusCode === 409));
    const pref = await Preference.findOne({ userId: c.user._id }); assert.equal(pref.pinnedCustomerIds.length, 3);
    assert.equal((await setConversationPin(String(c.user._id), String(pref.pinnedCustomerIds[0]), true)).pinnedCustomerIds.length, 3);
    await setConversationPin(String(c.user._id), String(pref.pinnedCustomerIds[0]), false);
    const excluded = customers.find(x => !pref.pinnedCustomerIds.some(id => String(id) === String(x._id)));
    assert.equal((await setConversationPin(String(c.user._id), String(excluded._id), true)).pinnedCustomerIds.length, 3);
  });

  it("keeps staff and owner pins independent, including on the authenticated API", async () => {
    const c = await context(); const staff = await User.create({ email: "staff@inbox.test", username: "inbox_staff", name: "Staff", password: "Password123!", role: "staff", businessId: c.business._id, isEmailVerified: true, consentToDataProcessing: true });
    const second = await createCustomer(c.business._id, 2); await setConversationPin(String(c.user._id), String(c.customer._id), true);
    const result = await request(app).patch(`/api/v1/messages/conversations/${second._id}/pin`).set("Authorization", `Bearer ${staff.generateAuthToken()}`).send({ pinned: true });
    assert.equal(result.status, 200); assert.equal(String((await getInbox(String(staff._id))).pinnedCustomerIds[0]), String(second._id));
    assert.equal(String((await getInbox(String(c.user._id))).pinnedCustomerIds[0]), String(c.customer._id));
  });

  it("uses inclusive business-calendar dates, not UTC/browser dates", async () => {
    const c = await context(); const expected = [];
    await message(c, "sale before", new Date("2026-06-30T18:59:59.999Z"));
    expected.push(await message(c, "sale at start", new Date("2026-06-30T19:00:00Z")));
    expected.push(await message(c, "sale at end", new Date("2026-07-01T18:59:59.999Z")));
    await message(c, "sale after", new Date("2026-07-01T19:00:00Z"));
    const result = await getConversationThread(String(c.user._id), String(c.customer._id), { search: "sale", dateFrom: "2026-07-01", dateTo: "2026-07-01" });
    assert.equal(result.totalMatched, 2); assert.equal(result.searchTimezone, "Asia/Karachi"); assert.deepEqual(result.messages.map(x => String(x._id)).sort(), expected.map(x => String(x._id)).sort());
  });

  it("handles a DST-shortened calendar day and rejects impossible/reversed dates", async () => {
    const c = await context("a", "America/New_York");
    await message(c, "before", new Date("2026-03-08T04:59:59Z")); await message(c, "inside", new Date("2026-03-09T03:59:59Z")); await message(c, "after", new Date("2026-03-09T04:00:00Z"));
    const result = await getConversationThread(String(c.user._id), String(c.customer._id), { dateFrom: "2026-03-08", dateTo: "2026-03-08" }); assert.equal(result.messages.length, 1); assert.equal(result.messages[0].content, "inside");
    for (const dates of [{ dateFrom: "2026-02-30" }, { dateFrom: "2026-03-10", dateTo: "2026-03-01" }]) await assert.rejects(getConversationThread(String(c.user._id), String(c.customer._id), dates), e => e.statusCode === 422);
  });

  it("searches beyond loaded history and preserves all identical-timestamp messages across cursors", async () => {
    const c = await context(); const time = new Date("2026-01-01");
    await MessageLog.insertMany(Array.from({ length: 61 }, (_, index) => ({ businessId: c.business._id, customerId: c.customer._id, type: "manual", direction: "out", content: `same needle ${index}`, sentAt: time })));
    const first = await getConversationThread(String(c.user._id), String(c.customer._id), { search: "needle", limit: 50 });
    const second = await getConversationThread(String(c.user._id), String(c.customer._id), { search: "needle", limit: 50, before: first.nextBefore, beforeId: String(first.nextBeforeId) });
    assert.equal(first.messages.length, 50); assert.equal(first.hasMore, true); assert.equal(second.messages.length, 11); assert.equal(second.hasMore, false);
    assert.equal(new Set([...first.messages, ...second.messages].map(x => String(x._id))).size, 61);
    const selected = await getConversationThread(String(c.user._id), String(c.customer._id), { anchorId: String(second.messages.at(-1)._id) }); assert.equal(selected.messages.length, 1);
  });

  it("validates search/date/pin inputs on API routes", async () => {
    const c = await context(); const auth = `Bearer ${c.user.generateAuthToken()}`;
    assert.equal((await request(app).get("/api/v1/messages/inbox?searchScope=bad").set("Authorization", auth)).status, 422);
    assert.equal((await request(app).get(`/api/v1/messages/conversations/${c.customer._id}?dateFrom=2026-02-30`).set("Authorization", auth)).status, 422);
    assert.equal((await request(app).patch(`/api/v1/messages/conversations/${c.customer._id}/pin`).set("Authorization", auth).send({ pinned: "yes" })).status, 422);
  });
});
