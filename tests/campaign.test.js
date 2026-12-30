import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import request from "supertest";
import app from "../app.js";
import { MongoMemoryServer } from "mongodb-memory-server";

import Business from "../src/models/business/business.model.js";
import Campaign from "../src/models/campaign.model.js";
import Booking from "../src/models/booking.model.js";
import Service from "../src/models/service.model.js";
import * as BookingService from "../src/services/booking.service.js";
import Category from "../src/models/common/categorySchema.js";
import Customer from "../src/models/customer.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import User from "../src/models/user.model.js";
import { CustomerLabel, CustomerSegment } from "../src/models/customerAudience.model.js";
import * as CampaignService from "../src/services/campaign.service.js";
import { processWhatsAppWebhook } from "../src/services/webhook.service.js";
import {
  resetWhatsAppFetchImplementation,
  setWhatsAppFetchImplementation,
} from "../src/utils/whatsapp/sendMessage.utils.js";

let mongod;
let ownsMongoConnection = false;

const seedContext = async ({ monthlyMessages = 500, openWindow = true } = {}) => {
  const user = await User.create({
    email: "campaign-owner@test.com",
    username: "campaignowner",
    password: "Password123!",
    name: "Campaign Owner",
    isEmailVerified: true,
    consentToDataProcessing: true,
    role: "owner",
  });

  const business = await Business.create({
    name: "Campaign Salon",
    type: "salon",
    ownerId: user._id,
    onboardingStep: 5,
    onboardingComplete: true,
    whatsappVerified: true,
    whatsapp: {
      connectionStatus: "connected",
      phoneNumberId: "phone-number-123",
      displayPhoneNumber: "+923001112222",
      accessToken: "plain-test-token",
      tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    plan: {
      currentPlan: "starter",
      limits: {
        monthlyMessages,
        staffAccounts: 3,
        customers: 500,
        campaigns: 5,
      },
      usage: {
        messagesThisMonth: 0,
        customerCount: 0,
      },
    },
  });

  user.businessId = business._id;
  await user.save();

  const [vipCustomer, regularCustomer, optedOutCustomer] = await Customer.create([
    {
      businessId: business._id,
      name: "Ayesha Khan",
      phone: "03001234567",
      whatsappNumber: "03001234567",
      whatsappOptIn: true,
      consentGiven: true,
      tags: ["vip"],
      totalVisits: 5,
      totalSpent: 15000,
    },
    {
      businessId: business._id,
      name: "Sara Ali",
      phone: "03007654321",
      whatsappNumber: "03007654321",
      whatsappOptIn: true,
      consentGiven: true,
      tags: ["regular"],
      totalVisits: 2,
      totalSpent: 5000,
    },
    {
      businessId: business._id,
      name: "Opted Out",
      phone: "03009876543",
      whatsappNumber: "03009876543",
      whatsappOptIn: false,
      consentGiven: true,
      tags: ["vip"],
    },
  ]);

  if (openWindow) await MessageLog.create([vipCustomer, regularCustomer].map((customer) => ({
    businessId: business._id, customerId: customer._id, direction: "in", type: "inbound",
    contentType: "text", content: "Hello", status: "read", sentAt: new Date(),
  })));

  return {
    user,
    business,
    vipCustomer,
    regularCustomer,
    optedOutCustomer,
  };
};

const campaignPayload = (overrides = {}) => ({
  name: "VIP Eid Offer",
  type: "promo",
  target: {
    tags: ["vip"],
  },
  message:
    "Assalam o alaikum {{name}}! {{business}} has a VIP Eid offer for you.",
  whatsappTemplate: {
    templateName: "vip_eid_offer",
    language: "en",
    category: "MARKETING",
  },
  ...overrides,
});

before(async () => {
  if (mongoose.connection.readyState !== 1) {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    ownsMongoConnection = true;
  }

  await Category.findOneAndUpdate(
    { name: "salon" },
    { $set: { name: "salon", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
});

after(async () => {
  resetWhatsAppFetchImplementation();
  if (ownsMongoConnection) {
    await mongoose.disconnect();
    await mongod.stop();
  }
});

beforeEach(async () => {
  resetWhatsAppFetchImplementation();
  await Promise.all([
    Business.deleteMany({}),
    Campaign.deleteMany({}),
    Booking.deleteMany({}),
    Service.deleteMany({}),
    Customer.deleteMany({}),
    MessageLog.deleteMany({}),
    User.deleteMany({}),
    CustomerLabel.deleteMany({}),
    CustomerSegment.deleteMany({}),
  ]);
  await Category.findOneAndUpdate(
    { name: "salon" },
    { $set: { name: "salon", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
});

describe("CampaignService", () => {
  const createDeliveryLog = (context, campaign, data) => MessageLog.create({
    businessId: context.business._id, customerId: context.vipCustomer._id, campaignId: campaign._id,
    direction: "out", type: "campaign_promo", contentType: "text", content: "Test campaign message",
    waCustomerPhone: context.vipCustomer.phone, ...data,
  });
  const receipt = (id, status, errors) => processWhatsAppWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "phone-number-123" }, statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000)), errors }] } }] }] });

  const ago = (hours) => new Date(Date.now() - hours * 3600000);
  const outbound = (context, campaign, at, extras = {}) => createDeliveryLog(context, campaign, { status: "sent", waMessageId: `wamid.${new mongoose.Types.ObjectId()}`, sentAt: at, createdAt: at, ...extras });
  const inbound = (context, at, extras = {}) => MessageLog.create({ businessId: context.business._id, customerId: context.vipCustomer._id, direction: "in", type: "inbound", contentType: "text", content: "I would like to book", status: "delivered", waMessageId: `wamid.${new mongoose.Types.ObjectId()}`, sentAt: at, createdAt: at, ...extras });
  const syntheticBooking = (context, at, extras = {}) => Booking.create({ businessId: context.business._id, customerId: context.vipCustomer._id, serviceId: new mongoose.Types.ObjectId(), serviceDetails: { name: "Haircut", duration: 30, price: 1500 }, customerDetails: { name: context.vipCustomer.name, phone: context.vipCustomer.phone }, scheduledAt: new Date(Date.now() + 10 * 86400000), totalAmount: 1500, createdAt: at, ...extras });

  it("campaign finance: separates booking value, received revenue and campaign cost with refund-adjusted ROI", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(48));
    await syntheticBooking(context, ago(20));
    await syntheticBooking(context, ago(19), { amountPaid: 500 });
    const paid = await syntheticBooking(context, ago(18), { status: "completed", amountPaid: 1500 });
    let report = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.deepEqual([report.finance.bookedValue, report.finance.grossReceived, report.finance.revenue, report.finance.outstanding], [4500, 2000, 2000, 2500]);
    assert.equal(report.finance.cost, null); assert.equal(report.finance.roi, null);
    await CampaignService.recordCampaignCost(context.user._id, campaign._id, { amount: 500, notes: "Recorded total campaign spend" });
    report = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.equal(report.finance.roi, 300); assert.equal(report.finance.netAfterCampaignCost, 1500);
    await BookingService.recordRefund(context.user._id, paid._id, { amount: 400, method: "cash", reason: "Partial refund issued", requestId: randomUUID() });
    report = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.deepEqual([report.finance.grossReceived, report.finance.refunds, report.finance.revenue, report.finance.roi], [2000, 400, 1600, 220]);
    const analytics = await CampaignService.getCampaignAnalytics(context.user._id);
    assert.equal(analytics.totals.revenue, 1600); assert.equal(analytics.rates.roi, 220);
    const rows = await CampaignService.getCampaignOutcomes(context.user._id, campaign._id, { kind: "bookings" });
    assert.equal(rows.items[0].refunded, 400); assert.equal(rows.items[0].revenue, 1100);
  });

  it("campaign finance: excludes cancelled and no-show receipts and deduplicates rescheduled payment histories", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(48));
    const original = await syntheticBooking(context, ago(30), { status: "rescheduled", amountPaid: 1200 });
    await syntheticBooking(context, ago(20), { rescheduledFrom: original._id, amountPaid: 1200, refunds: [{ requestId: randomUUID(), amount: 200, reason: "Refund", method: "cash" }] });
    await syntheticBooking(context, ago(19), { amountPaid: 700, paymentStatus: "refunded" });
    await syntheticBooking(context, ago(18), { amountPaid: 300, paymentStatus: "waived" });
    await syntheticBooking(context, ago(17), { amountPaid: 500, status: "cancelled" });
    await syntheticBooking(context, ago(16), { amountPaid: 600, status: "no_show" });
    await syntheticBooking(context, ago(15), { amountPaid: 800, deletedAt: new Date() });
    await syntheticBooking(context, ago(72), { amountPaid: 900 });
    const { finance } = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.deepEqual([finance.bookedValue, finance.grossReceived, finance.refunds, finance.revenue, finance.excludedReceipts], [4500, 1900, 900, 1000, 1400]);
  });

  it("campaign finance: records refunds once and prevents concurrent over-refunding", async () => {
    const context = await seedContext({ openWindow: false });
    const booking = await syntheticBooking(context, ago(1), { totalAmount: 100, amountPaid: 100 });
    const one = { amount: 60, method: "cash", reason: "Issued refund", requestId: randomUUID() };
    const two = { ...one, requestId: randomUUID() };
    const results = await Promise.allSettled([BookingService.recordRefund(context.user._id, booking._id, one), BookingService.recordRefund(context.user._id, booking._id, two)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const saved = await Booking.findById(booking._id);
    assert.equal(saved.refunds.length, 1);
    const originalRequest = saved.refunds[0].requestId === one.requestId ? one : two;
    await BookingService.recordRefund(context.user._id, booking._id, originalRequest);
    assert.equal((await Booking.findById(booking._id)).refunds.length, 1);
    await assert.rejects(BookingService.recordRefund(context.user._id, booking._id, { ...originalRequest, amount: 20 }), (error) => error.statusCode === 409);
    await assert.rejects(BookingService.recordRefund(context.user._id, booking._id, { ...one, requestId: randomUUID(), amount: 41 }), /exceeds/);
    const refunded = await BookingService.recordRefund(context.user._id, booking._id, { ...one, requestId: randomUUID(), amount: 40 });
    assert.equal(refunded.paymentStatus, "refunded");
    assert.equal(refunded.toJSON().netReceived, 0);
    const deposit = await syntheticBooking(context, ago(1), { totalAmount: 1500, amountPaid: 500 });
    const returnedDeposit = await BookingService.recordRefund(context.user._id, deposit._id, { amount: 500, method: "cash", reason: "Full deposit refund issued", requestId: randomUUID() });
    assert.equal(returnedDeposit.amountDue, 0);
    assert.equal(returnedDeposit.toJSON().amountDue, 0);
    await assert.rejects(BookingService.addPayment(context.user._id, booking._id, { amount: 1, method: "cash" }), /Payments cannot/);
  });

  it("campaign finance: preserves zero and missing costs and avoids inventing partial-period or mixed-currency ROI", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(10 * 24)); await outbound(context, campaign, ago(12));
    const zero = await CampaignService.recordCampaignCost(context.user._id, campaign._id, { amount: 0 });
    assert.equal(zero.finance.cost, 0); assert.equal(zero.finance.roi, null);
    await CampaignService.recordCampaignCost(context.user._id, campaign._id, { amount: 100 });
    const partial = await CampaignService.getCampaignAnalytics(context.user._id, { days: 1 });
    assert.equal(partial.totals.cost, null); assert.equal(partial.rates.roi, null); assert.equal(partial.partialPeriodCostCampaigns, 1);
    const all = await CampaignService.getCampaignAnalytics(context.user._id, { days: 30 });
    assert.equal(all.totals.cost, 100); assert.equal(all.rates.roi, -100);
    const cloned = await CampaignService.cloneCampaign(context.user._id, campaign._id);
    assert.equal((await CampaignService.getCampaign(context.user._id, cloned._id)).finance.cost, null);
    await Business.updateOne({ _id: context.business._id }, { $set: { "settings.currency": "USD" } });
    assert.equal((await CampaignService.getCampaign(context.user._id, campaign._id)).finance.costStatus, "currency_mismatch");
    const cleared = await CampaignService.recordCampaignCost(context.user._id, campaign._id, { amount: null });
    assert.equal(cleared.finance.cost, null); assert.equal(cleared.finance.roi, null);
    for (const amount of [-1, 1.001, Infinity]) await assert.rejects(CampaignService.recordCampaignCost(context.user._id, campaign._id, { amount }), (error) => error.statusCode === 422);
  });

  it("campaign finance: protects owner cost/refund routes and validates amounts before recording", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const booking = await syntheticBooking(context, ago(1), { amountPaid: 1000 });
    const auth = `Bearer ${context.user.generateAuthToken()}`;
    const costUrl = `/api/v1/campaigns/${campaign._id}/cost`;
    const refundUrl = `/api/v1/bookings/${booking._id}/refunds`;
    const refund = { amount: 100, method: "cash", reason: "Refund already issued", requestId: randomUUID() };
    const staff = await User.create({ email: "finance-staff@test.com", username: "financestaff", password: "Password123!", name: "Staff", role: "staff", businessId: context.business._id, isEmailVerified: true, consentToDataProcessing: true });
    const staffAuth = `Bearer ${staff.generateAuthToken()}`;
    assert.equal((await request(app).patch(costUrl).set("Authorization", staffAuth).send({ amount: 100 })).status, 403);
    assert.equal((await request(app).post(refundUrl).set("Authorization", staffAuth).send(refund)).status, 403);
    assert.equal((await request(app).patch(costUrl).send({ amount: 100 })).status, 401);
    for (const amount of [-1, 1.001, "100"]) assert.equal((await request(app).patch(costUrl).set("Authorization", auth).send({ amount })).status, 422);
    for (const body of [{ ...refund, amount: 1001 }, { ...refund, amount: 0 }, { ...refund, amount: 1.001 }, { ...refund, reason: "" }, { ...refund, requestId: "invalid" }]) assert.equal((await request(app).post(refundUrl).set("Authorization", auth).send(body)).status, 422);
    const recorded = await request(app).patch(costUrl).set("Authorization", auth).send({ amount: 100, notes: "Actual spend" });
    assert.equal(recorded.status, 200, JSON.stringify(recorded.body));
    assert.equal(recorded.body.data.finance.cost, 100);
    const saved = await request(app).post(refundUrl).set("Authorization", auth).send(refund);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.booking.amountRefunded, 100);
    assert.equal(saved.body.data.booking.netReceived, 900);
    const repeat = await request(app).post(refundUrl).set("Authorization", auth).send(refund);
    assert.equal(repeat.status, 200); assert.equal(repeat.body.data.booking.refunds.length, 1);
    const foreignBooking = await syntheticBooking(context, ago(1), { businessId: new mongoose.Types.ObjectId(), amountPaid: 1000 });
    assert.equal((await request(app).post(`/api/v1/bookings/${foreignBooking._id}/refunds`).set("Authorization", auth).send({ ...refund, requestId: randomUUID() })).status, 404);
    const foreignCampaign = await Campaign.create({ ...campaignPayload(), businessId: new mongoose.Types.ObjectId(), createdBy: context.user._id });
    assert.equal((await request(app).patch(`/api/v1/campaigns/${foreignCampaign._id}/cost`).set("Authorization", auth).send({ amount: 100 })).status, 404);
  });

  it("campaign finance: handles decimal payments and prevents simultaneous over-collection", async () => {
    const context = await seedContext({ openWindow: false });
    const decimal = await syntheticBooking(context, ago(1), { totalAmount: 1 });
    await BookingService.addPayment(context.user._id, decimal._id, { amount: 0.1, method: "cash" });
    const paid = await BookingService.addPayment(context.user._id, decimal._id, { amount: 0.2, method: "cash" });
    assert.equal(paid.amountPaid, 0.3); assert.equal(paid.amountDue, 0.7);
    const refunded = await BookingService.recordRefund(context.user._id, decimal._id, { amount: 0.1, method: "cash", reason: "Issued refund", requestId: randomUUID() });
    assert.equal(refunded.toJSON().netReceived, 0.2);
    const concurrent = await syntheticBooking(context, ago(1), { totalAmount: 200 });
    const results = await Promise.allSettled([BookingService.addPayment(context.user._id, concurrent._id, { amount: 150, method: "cash" }), BookingService.addPayment(context.user._id, concurrent._id, { amount: 150, method: "cash" })]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const saved = await Booking.findById(concurrent._id);
    assert.equal(saved.amountPaid, 150); assert.equal(saved.payments.length, 1);
  });

  it("campaign attribution: links historical replies once to the latest campaign or the quoted send", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign: first } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const { campaign: second } = await CampaignService.createCampaign(context.user._id, campaignPayload({ name: "Second" }));
    const older = await outbound(context, first, ago(48));
    await outbound(context, second, ago(24));
    await inbound(context, ago(20)); await inbound(context, ago(19));
    await inbound(context, ago(18), { context: { replyToWaMessageId: older.waMessageId } });
    await inbound(context, ago(17), { content: " STOP ", aiMetadata: { intent: "opt_out" } });
    await inbound(context, ago(16), { content: "START" });
    await inbound(context, ago(15), { context: { replyToWaMessageId: "wamid.manual-unrelated" } });
    const a = await CampaignService.getCampaign(context.user._id, first._id);
    const b = await CampaignService.getCampaign(context.user._id, second._id);
    assert.deepEqual([a.metrics.responded, a.metrics.replyMessages, b.metrics.responded, b.metrics.replyMessages], [1, 1, 1, 2]);
    assert.equal(b.metrics.responseRate, 100);
    assert.equal((await CampaignService.getCampaign(context.user._id, second._id)).metrics.replyMessages, 2);
    const replies = await CampaignService.getCampaignOutcomes(context.user._id, first._id, { kind: "replies" });
    assert.equal(replies.items[0].attributionMethod, "direct_reply");
    assert.equal(String(replies.items[0].sourceMessageId), String(older._id));
    assert.equal(replies.items[0].customerName, context.vipCustomer.name);
  });

  it("campaign attribution: respects the seven-day boundary and ignores failed or future sends", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const at = ago(8 * 24);
    await outbound(context, campaign, at);
    await outbound(context, campaign, ago(25), { status: "failed" });
    await outbound(context, campaign, new Date(Date.now() + 3600000));
    await inbound(context, new Date(at.getTime() - 1));
    await inbound(context, new Date(at.getTime() + 7 * 86400000));
    await inbound(context, new Date(at.getTime() + 7 * 86400000 + 1));
    await syntheticBooking(context, new Date(at.getTime() + 7 * 86400000));
    await syntheticBooking(context, new Date(at.getTime() + 7 * 86400000 + 1));
    const { metrics } = await CampaignService.getCampaign(context.user._id, campaign._id);
    assert.equal(metrics.replyMessages, 1);
    assert.equal(metrics.appointmentsBooked, 1);
    assert.equal(metrics.conversionRate, 100);
  });

  it("campaign attribution: keeps reporting periods scoped to send cohorts without stealing older quoted replies", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign: first } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const { campaign: second } = await CampaignService.createCampaign(context.user._id, campaignPayload({ name: "Recent" }));
    const older = await outbound(context, first, ago(48));
    await outbound(context, second, ago(12));
    await inbound(context, ago(3));
    await inbound(context, ago(2), { context: { replyToWaMessageId: older.waMessageId } });
    await syntheticBooking(context, ago(1));
    const recent = await CampaignService.getCampaignAnalytics(context.user._id, { days: 1 });
    assert.deepEqual([recent.totals.responded, recent.totals.replyMessages, recent.totals.appointmentsBooked, recent.totals.recipientsReached], [1, 1, 1, 1]);
    assert.equal(recent.rates.responseRate, 100); assert.equal(recent.rates.conversionRate, 100);
    const all = await CampaignService.getCampaignAnalytics(context.user._id, { days: 30 });
    assert.equal(all.totals.responded, 2); assert.equal(all.totals.appointmentsBooked, 1);
    assert.equal(all.rates.conversionRate, 50);
  });

  it("campaign attribution: counts converted customers once and excludes cancelled, no-show and archived bookings", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(48));
    await syntheticBooking(context, ago(20));
    await syntheticBooking(context, ago(19), { status: "completed" });
    await syntheticBooking(context, ago(18), { status: "cancelled" });
    await syntheticBooking(context, ago(17), { status: "no_show" });
    await syntheticBooking(context, ago(16), { deletedAt: new Date() });
    await syntheticBooking(context, ago(80));
    const { metrics } = await CampaignService.getCampaign(context.user._id, campaign._id);
    assert.deepEqual([metrics.appointmentsBooked, metrics.convertedCustomers, metrics.completedBookings, metrics.conversionRate], [2, 1, 1, 100]);
    const bookings = await CampaignService.getCampaignOutcomes(context.user._id, campaign._id, { kind: "bookings", page: 1, limit: 2 });
    assert.equal(bookings.pagination.total, 4); assert.equal(bookings.pagination.pages, 2);
    assert.equal(bookings.items[0].converted, false);
    assert.equal(bookings.items[0].status, "no_show");
  });

  it("campaign attribution: preserves the original booking touch through reschedules and newer campaigns", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign: first } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const { campaign: second } = await CampaignService.createCampaign(context.user._id, campaignPayload({ name: "Second" }));
    await outbound(context, first, ago(48));
    const original = await syntheticBooking(context, ago(36), { status: "rescheduled" });
    await outbound(context, second, ago(24));
    const replacement = await syntheticBooking(context, ago(12), { rescheduledFrom: original._id });
    await Booking.updateOne({ _id: original._id }, { $set: { rescheduledTo: replacement._id } });
    const preCampaign = await syntheticBooking(context, ago(72), { status: "rescheduled" });
    await syntheticBooking(context, ago(1), { rescheduledFrom: preCampaign._id });
    assert.equal((await CampaignService.getCampaign(context.user._id, first._id)).metrics.appointmentsBooked, 1);
    assert.equal((await CampaignService.getCampaign(context.user._id, second._id)).metrics.appointmentsBooked, 0);
    const rows = await CampaignService.getCampaignOutcomes(context.user._id, first._id, { kind: "bookings" });
    assert.equal(String(rows.items[0]._id), String(replacement._id));
    assert.equal(new Date(rows.items[0].bookedAt).getTime(), original.createdAt.getTime());
  });

  it("campaign attribution: connects real inbound webhooks and booking creation, rescheduling and completion", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(1));
    const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "phone-number-123" }, messages: [{ id: "wamid.attribution-in", from: "923001234567", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Please book a haircut" } }] } }] }] };
    await processWhatsAppWebhook(payload); await processWhatsAppWebhook(payload);
    const service = await Service.create({ businessId: context.business._id, name: "Haircut", duration: 30, price: 1500, createdBy: context.user._id });
    const future = new Date(Date.now() + 2 * 86400000);
    future.setUTCHours(7, 0, 0, 0);
    while (future.getUTCDay() === 0) future.setUTCDate(future.getUTCDate() + 1);
    const booking = await BookingService.createBooking(context.user._id, { customerId: context.vipCustomer._id, serviceId: service._id, scheduledAt: future, source: "whatsapp" });
    const replacement = await BookingService.rescheduleBooking(context.user._id, booking._id, new Date(future.getTime() + 3600000));
    for (const status of ["confirmed", "arrived", "in_progress", "completed"]) await BookingService.updateBookingStatus(context.user._id, replacement.booking._id, status);
    const summary = await CampaignService.getCampaign(context.user._id, campaign._id);
    assert.deepEqual([summary.metrics.replyMessages, summary.metrics.responded, summary.metrics.appointmentsBooked, summary.metrics.completedBookings], [1, 1, 1, 1]);
    const items = await CampaignService.getCampaignOutcomes(context.user._id, campaign._id, { kind: "bookings" });
    assert.equal(String(items.items[0]._id), String(replacement.booking._id));
    assert.equal(items.items[0].status, "completed");
    const cancelled = await BookingService.createBooking(context.user._id, { customerId: context.vipCustomer._id, serviceId: service._id, scheduledAt: new Date(future.getTime() + 2 * 3600000), source: "staff" });
    assert.equal((await CampaignService.getCampaign(context.user._id, campaign._id)).metrics.appointmentsBooked, 2);
    await BookingService.updateBookingStatus(context.user._id, cancelled._id, "cancelled", { reason: "customer_request" });
    assert.equal((await CampaignService.getCampaign(context.user._id, campaign._id)).metrics.appointmentsBooked, 1);
  });

  it("campaign attribution: isolates tenants and paginates outcome routes with validated owner access", async () => {
    const context = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await outbound(context, campaign, ago(24));
    for (let index = 0; index < 3; index++) await inbound(context, ago(10 - index));
    await inbound(context, ago(5), { businessId: new mongoose.Types.ObjectId(), content: "Foreign secret" });
    await syntheticBooking(context, ago(5), { businessId: new mongoose.Types.ObjectId() });
    const auth = `Bearer ${context.user.generateAuthToken()}`;
    const url = `/api/v1/campaigns/${campaign._id}/outcomes`;
    const first = await request(app).get(`${url}?kind=replies&limit=2`).set("Authorization", auth);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.pagination.total, 3);
    const second = await request(app).get(`${url}?kind=replies&limit=2&page=2`).set("Authorization", auth);
    assert.equal(second.body.data.items.length, 1);
    assert.equal(new Set([...first.body.data.items, ...second.body.data.items].map((item) => item._id)).size, 3);
    assert.equal((await CampaignService.getCampaign(context.user._id, campaign._id)).metrics.appointmentsBooked, 0);
    for (const query of ["kind=wrong", "limit=101", "page=0"]) assert.equal((await request(app).get(`${url}?${query}`).set("Authorization", auth)).status, 422);
    assert.equal((await request(app).get(url)).status, 401);
    const staff = await User.create({ email: "outcome-staff@test.com", username: "outcomestaff", password: "Password123!", name: "Staff", role: "staff", businessId: context.business._id, isEmailVerified: true, consentToDataProcessing: true });
    assert.equal((await request(app).get(url).set("Authorization", `Bearer ${staff.generateAuthToken()}`)).status, 403);
    const foreign = await Campaign.create({ ...campaignPayload(), businessId: new mongoose.Types.ObjectId(), createdBy: context.user._id });
    assert.equal((await request(app).get(`/api/v1/campaigns/${foreign._id}/outcomes`).set("Authorization", auth)).status, 404);
  });

  it("derives cumulative delivery metrics from logs instead of stale embedded counters", async () => {
    const context = await seedContext();
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await Campaign.updateOne({ _id: campaign._id }, { $set: { "metrics.sent": 999, "metrics.failed": 999, "metrics.deliveryRate": 900 } });
    const read = await createDeliveryLog(context, campaign, { status: "read", waMessageId: "wamid.report-read" });
    await createDeliveryLog(context, campaign, { status: "delivered", waMessageId: "wamid.report-delivered" });
    await createDeliveryLog(context, campaign, { status: "sent", waMessageId: "wamid.report-sent" });
    await createDeliveryLog(context, campaign, { status: "failed", errorCode: "131026", failureReason: "Message undeliverable" });
    await createDeliveryLog(context, campaign, { status: "pending" });
    read.statusHistory.push({ status: "read" }, { status: "delivered" });
    await read.save(); await read.save();
    const report = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.deepEqual([report.metrics.attempted, report.metrics.sent, report.metrics.delivered, report.metrics.read, report.metrics.failed, report.metrics.pending], [5, 3, 2, 1, 1, 1]);
    assert.equal(report.metrics.failureRate, 20);
    assert.ok(Math.abs(report.metrics.deliveryRate - 200 / 3) < 0.001);
    assert.equal((await CampaignService.getCampaign(context.user._id, campaign._id)).metrics.read, 1);
    assert.equal((await CampaignService.listCampaigns(context.user._id)).campaigns[0].metrics.sent, 3);
  });

  it("exposes reporting through owner-only routes and validates filters and pagination", async () => {
    const context = await seedContext();
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const url = `/api/v1/campaigns/${campaign._id}/report`;
    const token = `Bearer ${context.user.generateAuthToken()}`;
    assert.equal((await request(app).get(url)).status, 401);
    const result = await request(app).get(`${url}?status=failed&limit=10&page=1`).set("Authorization", token);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.metrics.failed, 0);
    for (const query of ["page=0", "limit=101", "status=wrong"]) assert.equal((await request(app).get(`${url}?${query}`).set("Authorization", token)).status, 422);
    const staff = await User.create({ email: "campaign-staff@test.com", username: "campaignstaff", password: "Password123!", name: "Staff", role: "staff", businessId: context.business._id, isEmailVerified: true, consentToDataProcessing: true });
    assert.equal((await request(app).get(url).set("Authorization", `Bearer ${staff.generateAuthToken()}`)).status, 403);
    const foreign = await Campaign.create({ ...campaignPayload(), businessId: new mongoose.Types.ObjectId(), createdBy: context.user._id });
    assert.equal((await request(app).get(`/api/v1/campaigns/${foreign._id}/report`).set("Authorization", token)).status, 404);
  });

  it("handles concurrent duplicate, read-first and stale receipts without double counts or regression", async () => {
    const context = await seedContext();
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const log = await createDeliveryLog(context, campaign, { status: "sent", waMessageId: "wamid.receipts" });
    await Promise.all([receipt(log.waMessageId, "read"), receipt(log.waMessageId, "read")]);
    await receipt(log.waMessageId, "delivered");
    await receipt(log.waMessageId, "failed", [{ code: 131026, message: "Late invalid failure" }]);
    const saved = await MessageLog.findById(log._id);
    assert.equal(saved.status, "read");
    assert.equal(saved.statusHistory.filter((item) => item.status === "read").length, 1);
    assert.ok(saved.deliveredAt);
    const { metrics } = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.deepEqual([metrics.sent, metrics.delivered, metrics.read, metrics.failed], [1, 1, 1, 0]);
  });

  it("reports API and later provider failures with paginated, redacted recipient details", async () => {
    const context = await seedContext();
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    await createDeliveryLog(context, campaign, { status: "failed", failureReason: "API failed token=super-secret-value", errorCode: "401" });
    const accepted = await createDeliveryLog(context, campaign, { status: "sent", waMessageId: "wamid.failed-later" });
    await receipt(accepted.waMessageId, "failed", [{ code: 131026, message: "Message undeliverable", error_data: { details: "Recipient cannot receive this message" } }]);
    await receipt(accepted.waMessageId, "failed", [{ code: 131026, message: "Message undeliverable" }]);
    const report = await CampaignService.getCampaignReport(context.user._id, campaign._id, { status: "failed", limit: 1, page: 1 });
    assert.equal(report.pagination.total, 2); assert.equal(report.pagination.pages, 2);
    assert.deepEqual([report.metrics.sent, report.metrics.failed, report.metrics.failureRate], [1, 2, 100]);
    assert.equal(report.messages[0].errorCode, "131026");
    assert.match(report.messages[0].failureReason, /Recipient cannot receive/);
    assert.equal(report.messages[0].customerName, context.vipCustomer.name);
    const second = await CampaignService.getCampaignReport(context.user._id, campaign._id, { status: "failed", limit: 1, page: 2 });
    assert.match(second.messages[0].failureReason, /REDACTED/);
    assert.doesNotMatch(second.messages[0].failureReason, /super-secret-value/);
    assert.equal((await CampaignService.getCampaignReport(context.user._id, campaign._id, { status: "read" })).messages.length, 0);
  });

  it("reports by message attempt date, isolates tenants, and handles an empty report", async () => {
    const context = await seedContext();
    const { campaign } = await CampaignService.createCampaign(context.user._id, campaignPayload());
    const empty = await CampaignService.getCampaignReport(context.user._id, campaign._id);
    assert.equal(empty.metrics.failureRate, 0); assert.equal(empty.messages.length, 0);
    await Campaign.updateOne({ _id: campaign._id }, { $set: { createdAt: new Date(Date.now() - 100 * 86400000) } }, { timestamps: false, overwriteImmutable: true });
    await createDeliveryLog(context, campaign, { status: "read", waMessageId: "wamid.new-attempt" });
    const old = await createDeliveryLog(context, campaign, { status: "failed" });
    await MessageLog.updateOne({ _id: old._id }, { $set: { createdAt: new Date(Date.now() - 40 * 86400000) } }, { timestamps: false, overwriteImmutable: true });
    await createDeliveryLog(context, campaign, { businessId: new mongoose.Types.ObjectId(), status: "failed" });
    const analytics = await CampaignService.getCampaignAnalytics(context.user._id, { days: 30 });
    assert.equal(analytics.totals.sent, 1); assert.equal(analytics.totals.failed, 0);
    assert.equal(analytics.totals.campaigns, 1);
    assert.equal((await CampaignService.getCampaignReport(context.user._id, campaign._id)).metrics.attempted, 2);
    const foreignCampaign = await Campaign.create({ ...campaignPayload(), businessId: new mongoose.Types.ObjectId(), createdBy: context.user._id });
    await assert.rejects(CampaignService.getCampaignReport(context.user._id, foreignCampaign._id), (error) => error.statusCode === 404);
  });
  it("launches an approved template to the reviewed label audience with the correct locale", async () => {
    const { user, business, vipCustomer } = await seedContext();
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [{ name: "vip_eid_offer", language: "en", category: "MARKETING", status: "APPROVED", components: [{ type: "BODY", text: "Your request has been received." }, { type: "FOOTER", text: "Reply STOP to opt out." }] }] } });
    const label = await CustomerLabel.create({ businessId: business._id, name: "VIP offer", color: "purple" });
    await Customer.updateOne({ _id: vipCustomer._id }, { $addToSet: { labelIds: label._id } });
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ target: { labelId: String(label._id) } }));
    const dryRun = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", dryRun: true });
    assert.equal(dryRun.sendable, 1);
    assert.equal(dryRun.preview[0].message, "Your request has been received.\n\nReply STOP to opt out.");
    let payload;
    setWhatsAppFetchImplementation(async (_url, args) => { payload = JSON.parse(args.body); return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.targeted-template" }] }) }; });
    const result = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", audienceHash: dryRun.audienceHash });
    assert.equal(result.sent, 1);
    assert.equal(payload.type, "template");
    assert.equal(payload.template.name, "vip_eid_offer");
    assert.equal(payload.template.language.code, "en");
    assert.equal(payload.to, "923001234567");
    const log = await MessageLog.findOne({ campaignId: campaign._id });
    assert.equal(log.contentType, "template");
    assert.equal(log.content, dryRun.preview[0].message);
    assert.equal(log.template.contentVerified, true);
    assert.notEqual(log.content, campaign.message);
    assert.equal(result.campaign.messages[0].personalizedMessage, log.content);
    assert.equal(result.campaign.execution.sendMode, "template");
  });

  it("blocks custom text for closed windows without substituting a template or sending", async () => {
    const { user } = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload());
    let calls = 0;
    setWhatsAppFetchImplementation(async () => { calls++; throw new Error("Must not send"); });
    for (const dryRun of [true, false]) await assert.rejects(
      CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "text", dryRun }), /24-hour/,
    );
    assert.equal(calls, 0);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
    assert.equal((await Campaign.findById(campaign._id)).status, "draft");
  });

  it("rechecks the customer service window after preview and during delivery", async () => {
    const { user, regularCustomer, vipCustomer } = await seedContext();
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ target: {} }));
    const preview = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "text", dryRun: true });
    const expiredAt = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await MessageLog.updateMany({ direction: "in", customerId: vipCustomer._id }, { $set: { sentAt: expiredAt } });
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "text", audienceHash: preview.audienceHash }), /24-hour/);
    await MessageLog.updateMany({ direction: "in", customerId: vipCustomer._id }, { $set: { sentAt: new Date() } });
    let calls = 0;
    setWhatsAppFetchImplementation(async () => {
      calls++;
      await MessageLog.updateMany({ direction: "in", customerId: regularCustomer._id }, { $set: { sentAt: expiredAt } });
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.window" }] }) };
    });
    const result = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "text" });
    assert.equal(calls, 1);
    assert.equal(result.results.find((item) => item.action === "skipped").reason, "The 24-hour customer service window expired.");
  });

  it("previews and records supplied template parameters while sending the identical parameter payload", async () => {
    const { user, business } = await seedContext({ openWindow: false });
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [{ name: "vip_eid_offer", language: "en", category: "MARKETING", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}" }] }] } });
    const components = [{ type: "body", parameters: [{ type: "text", text: "Ayesha" }] }];
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ whatsappTemplate: { templateName: "vip_eid_offer", language: "en", components } }));
    const preview = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", dryRun: true });
    assert.equal(preview.preview[0].message, "Hello Ayesha");
    let payload;
    setWhatsAppFetchImplementation(async (_url, args) => { payload = JSON.parse(args.body); return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.parameters" }] }) }; });
    const result = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", audienceHash: preview.audienceHash });
    assert.equal(result.sent, 1);
    assert.deepEqual(payload.template.components, components);
    assert.equal((await MessageLog.findOne({ campaignId: campaign._id })).content, "Hello Ayesha");
  });

  it("rejects a different template locale and missing template parameters", async () => {
    const { user, business } = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload());
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [{ name: "vip_eid_offer", language: "ur", category: "MARKETING", status: "APPROVED" }] } });
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", dryRun: true }), /approved WhatsApp template/);
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [{ name: "vip_eid_offer", language: "en", category: "MARKETING", status: "APPROVED", components: [{ type: "BODY", text: "Hello {{1}}" }] }] } });
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", dryRun: true }), /requires parameters/);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });

  it("invalidates a preview when the synced approved template content changes", async () => {
    const { user, business } = await seedContext({ openWindow: false });
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload());
    const template = { name: "vip_eid_offer", language: "en", category: "MARKETING", status: "APPROVED", components: [{ type: "BODY", text: "First approved content" }] };
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [template] } });
    const preview = await CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", dryRun: true });
    template.components[0].text = "Updated approved content";
    await Business.updateOne({ _id: business._id }, { $set: { "whatsapp.templates": [template] } });
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id, { sendMode: "template", audienceHash: preview.audienceHash }), /Preview the launch again/);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });
  it("intersects labels, dynamic segments and consent while persisting the target", async () => {
    const { user, business, vipCustomer, regularCustomer } = await seedContext();
    const label = await CustomerLabel.create({ businessId: business._id, name: "Interested", color: "green" });
    await Customer.updateMany({ businessId: business._id }, { $addToSet: { labelIds: label._id } });
    const segment = await CustomerSegment.create({ businessId: business._id, name: "Returning", filters: { minVisits: 3 } });
    const target = { labelId: String(label._id), segmentId: String(segment._id) };
    const preview = await CampaignService.previewCampaignRecipients(user._id, { target });
    assert.equal(preview.total, 1);
    assert.equal(String(preview.recipients[0].id), String(vipCustomer._id));
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ target }));
    assert.equal(String((await Campaign.findById(campaign._id)).target.segmentId), String(segment._id));
    await Customer.updateOne({ _id: regularCustomer._id }, { $set: { totalVisits: 4 } });
    assert.equal((await CampaignService.previewCampaignRecipients(user._id, { campaignId: campaign._id })).total, 2);
    await Customer.updateOne({ _id: vipCustomer._id }, { $set: { optedOut: true } });
    assert.equal((await CampaignService.previewCampaignRecipients(user._id, { campaignId: campaign._id })).total, 1);
  });

  it("deduplicates shared WhatsApp numbers and ignores duplicate specific IDs", async () => {
    const { user, vipCustomer, regularCustomer } = await seedContext();
    await Customer.updateOne({ _id: regularCustomer._id }, { $set: { whatsappNumber: vipCustomer.whatsappNumber } });
    const preview = await CampaignService.previewCampaignRecipients(user._id, { target: { specificCustomers: [vipCustomer._id, vipCustomer._id, regularCustomer._id] } });
    assert.equal(preview.total, 1);
    const { preview: saved } = await CampaignService.createCampaign(user._id, campaignPayload({ target: {} }));
    assert.equal(saved.estimatedRecipients, 1);
  });

  it("rejects foreign audience IDs and changed launch previews without sending", async () => {
    const { user, vipCustomer } = await seedContext();
    const foreign = await CustomerLabel.create({ businessId: new mongoose.Types.ObjectId(), name: "Foreign" });
    await assert.rejects(CampaignService.previewCampaignRecipients(user._id, { target: { labelId: foreign._id } }), (e) => e.statusCode === 404);
    await assert.rejects(CampaignService.previewCampaignRecipients(user._id, { target: { segmentId: new mongoose.Types.ObjectId() } }), (e) => e.statusCode === 404);
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ target: {} }));
    const preview = await CampaignService.launchCampaign(user._id, campaign._id, { dryRun: true });
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
    await Customer.updateOne({ _id: vipCustomer._id }, { $set: { optedOut: true } });
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id, { audienceHash: preview.audienceHash }), (e) => e.statusCode === 409);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });

  it("allows only one concurrent launch and prevents sending a completed campaign again", async () => {
    const { user } = await seedContext();
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload());
    let calls = 0;
    setWhatsAppFetchImplementation(async () => { calls++; return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.concurrent" }] }) }; });
    const results = await Promise.allSettled([CampaignService.launchCampaign(user._id, campaign._id), CampaignService.launchCampaign(user._id, campaign._id)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(calls, 1);
    await assert.rejects(CampaignService.launchCampaign(user._id, campaign._id), (e) => e.statusCode === 409);
    assert.equal(calls, 1);
  });

  it("rechecks consent immediately before each recipient is sent", async () => {
    const { user, regularCustomer } = await seedContext();
    const { campaign } = await CampaignService.createCampaign(user._id, campaignPayload({ target: {} }));
    let calls = 0;
    setWhatsAppFetchImplementation(async () => { calls++; await Customer.updateOne({ _id: regularCustomer._id }, { $set: { optedOut: true } }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.consent-${calls}` }] }) }; });
    const result = await CampaignService.launchCampaign(user._id, campaign._id);
    assert.equal(calls, 1);
    assert.equal(result.results.filter((item) => item.action === "skipped").length, 1);
  });

  it("creates a draft campaign and estimates eligible opted-in recipients", async () => {
    const { user } = await seedContext();

    const result = await CampaignService.createCampaign(
      user._id.toString(),
      campaignPayload(),
    );

    assert.equal(result.campaign.status, "draft");
    assert.equal(result.campaign.metrics.totalTargeted, 1);
    assert.equal(result.preview.estimatedRecipients, 1);
    assert.equal(result.preview.sampleRecipients[0].name, "Ayesha Khan");
  });

  it("previews recipients using custom targeting filters", async () => {
    const { user } = await seedContext();

    const result = await CampaignService.previewCampaignRecipients(user._id.toString(), {
      target: {
        filters: {
          minVisits: 2,
        },
      },
      limit: 10,
    });

    assert.equal(result.total, 2);
    assert.deepEqual(
      result.recipients.map((customer) => customer.name).sort(),
      ["Ayesha Khan", "Sara Ali"],
    );
  });

  it("dry-runs launch without creating message logs", async () => {
    const { user } = await seedContext();
    const { campaign } = await CampaignService.createCampaign(
      user._id.toString(),
      campaignPayload(),
    );

    const result = await CampaignService.launchCampaign(
      user._id.toString(),
      campaign._id.toString(),
      { dryRun: true },
    );

    assert.equal(result.dryRun, true);
    assert.equal(result.totalEligible, 1);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });

  it("launches a campaign, sends WhatsApp messages, and updates metrics", async () => {
    const { user, business } = await seedContext();
    const { campaign } = await CampaignService.createCampaign(
      user._id.toString(),
      campaignPayload(),
    );

    let payload;
    setWhatsAppFetchImplementation(async (_url, args) => { payload = JSON.parse(args.body); return ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.campaign-1" }] }),
    }); });

    const result = await CampaignService.launchCampaign(
      user._id.toString(),
      campaign._id.toString(),
      {},
    );

    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.campaign.status, "completed");
    assert.equal(result.campaign.metrics.sent, 1);

    const log = await MessageLog.findOne({ waMessageId: "wamid.campaign-1" });
    assert.equal(log.type, "campaign_promo");
    assert.equal(log.campaignId.toString(), campaign._id.toString());
    assert.equal(payload.type, "text");
    assert.equal(payload.text.body, "Assalam o alaikum Ayesha Khan! Campaign Salon has a VIP Eid offer for you.");
    assert.equal(log.content, payload.text.body);
    assert.equal(result.campaign.messages[0].personalizedMessage, payload.text.body);

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(updatedBusiness.plan.usage.messagesThisMonth, 1);
  });

  it("blocks launch when campaign exceeds remaining monthly message limit", async () => {
    const { user } = await seedContext({ monthlyMessages: 0 });
    const { campaign } = await CampaignService.createCampaign(
      user._id.toString(),
      campaignPayload(),
    );

    await assert.rejects(
      () =>
        CampaignService.launchCampaign(
          user._id.toString(),
          campaign._id.toString(),
          {},
        ),
      /only 0 monthly messages remain/,
    );
  });
});
