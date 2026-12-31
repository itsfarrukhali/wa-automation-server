import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";

import app from "../app.js";
import Business from "../src/models/business/business.model.js";
import AutomationRule from "../src/models/automationRule.model.js";
import Conversation from "../src/models/conversation.model.js";
import Category from "../src/models/common/categorySchema.js";
import Customer from "../src/models/customer.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import User from "../src/models/user.model.js";
import * as MessageService from "../src/services/message.service.js";
import * as BusinessService from "../src/services/business.service.js";
import * as ConversationService from "../src/services/conversation.service.js";
import * as WebhookService from "../src/services/webhook.service.js";
import { env } from "../src/lib/env.js";
import {
  resetWhatsAppFetchImplementation,
  setWhatsAppFetchImplementation,
} from "../src/utils/whatsapp/sendMessage.utils.js";

let mongod;
let ownsMongoConnection = false;

const seedBusinessContext = async (overrides = {}) => {
  const user = await User.create({
    email: overrides.email ?? "owner-message@test.com",
    username: overrides.username ?? "messageowner",
    password: "Password123!",
    name: "Message Owner",
    isEmailVerified: true,
    consentToDataProcessing: true,
    role: "owner",
  });

  const business = await Business.create({
    name: "Message Salon",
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
      currentPlan: "free",
      limits: {
        monthlyMessages: 500,
        staffAccounts: 1,
        customers: 100,
      },
      usage: {
        messagesThisMonth: 0,
        customerCount: 0,
      },
    },
  });

  user.businessId = business._id;
  await user.save();

  const customer = await Customer.create({
    businessId: business._id,
    name: "Ayesha Khan",
    phone: "+923001234567",
    whatsappNumber: "+923001234567",
    whatsappOptIn: overrides.whatsappOptIn ?? true,
    consentGiven: true,
    source: "manual",
  });

  return { user, business, customer };
};

const sampleWebhookPayload = (phoneNumberId = "phone-number-123") => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "waba-1",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: {
              display_phone_number: "923001112222",
              phone_number_id: phoneNumberId,
            },
            contacts: [
              {
                profile: { name: "Fatima Customer" },
                wa_id: "923009998888",
              },
            ],
            messages: [
              {
                from: "923009998888",
                id: "wamid.inbound-1",
                timestamp: "1719000000",
                type: "text",
                text: { body: "Assalam o alaikum, timing kya hai?" },
              },
            ],
          },
        },
      ],
    },
  ],
});

const openCustomerServiceWindow = ({ business, customer, sentAt = new Date() }) =>
  MessageLog.create({
    businessId: business._id,
    customerId: customer._id,
    type: "inbound",
    direction: "in",
    contentType: "text",
    content: "Customer opened the service window",
    status: "delivered",
    waMessageId: `wamid.window-${new mongoose.Types.ObjectId()}`,
    sentAt,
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
  await Conversation.init();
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
    Customer.deleteMany({}),
    MessageLog.deleteMany({}),
    AutomationRule.deleteMany({}),
    Conversation.deleteMany({}),
    User.deleteMany({}),
  ]);
  await Category.findOneAndUpdate(
    { name: "salon" },
    { $set: { name: "salon", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
});

describe("Conversation assignment and status", () => {
  it("filters before limiting even when one conversation has a long history", async () => {
    const { user, business, customer } = await seedBusinessContext();
    const older = await Customer.create({ businessId: business._id, name: "Older Customer", phone: "+923009998888", whatsappOptIn: true });
    await MessageLog.insertMany([
      { businessId: business._id, customerId: older._id, type: "manual", direction: "out", contentType: "text", content: "Older", status: "sent", sentAt: new Date(Date.now() - 1000000) },
      ...Array.from({ length: 110 }, (_, index) => ({ businessId: business._id, customerId: customer._id, type: "manual", direction: "out", contentType: "text", content: "Recent", status: "sent", sentAt: new Date(Date.now() - index * 1000) })),
    ]);
    await ConversationService.updateConversation(user._id.toString(), "owner", customer._id.toString(), { status: "resolved" });
    const inbox = await MessageService.getInbox(user._id.toString(), { limit: 1, conversationStatus: "open" });
    assert.equal(inbox.total, 1);
    assert.equal(inbox.conversations[0].customer._id.toString(), older._id.toString());
  });

  it("defaults old conversations to open/unassigned and filters by state and assignee", async () => {
    const { user, business, customer } = await seedBusinessContext();
    const staff = await User.create({ email: "inbox-staff@test.com", username: "inboxstaff", password: "Password123!", name: "Inbox Staff", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    await openCustomerServiceWindow({ business, customer });
    const initial = await MessageService.getInbox(user._id.toString(), { conversationStatus: "open", assignment: "unassigned" });
    assert.equal(initial.total, 1);
    assert.equal(initial.conversations[0].conversation.status, "open");
    assert.equal(initial.conversations[0].conversation.assignedTo, null);
    await ConversationService.updateConversation(user._id.toString(), "owner", customer._id.toString(), { status: "pending", assignedTo: staff._id.toString() });
    const mine = await MessageService.getInbox(staff._id.toString(), { conversationStatus: "pending", assignment: "mine" });
    assert.equal(mine.total, 1);
    assert.equal(mine.conversations[0].conversation.assignedTo.name, "Inbox Staff");
    const thread = await MessageService.getConversationThread(user._id.toString(), customer._id.toString());
    assert.equal(thread.conversation.status, "pending");
    assert.equal(thread.conversation.assignedTo._id.toString(), staff._id.toString());
    assert.equal((await MessageService.getInbox(user._id.toString(), { assignment: "unassigned" })).total, 0);
  });

  it("blocks staff assignment and cross-business assignees while allowing staff status changes", async () => {
    const { user, business, customer } = await seedBusinessContext();
    const other = await seedBusinessContext({ email: "foreign-owner@test.com", username: "foreignowner" });
    const staff = await User.create({ email: "status-staff@test.com", username: "statusstaff", password: "Password123!", name: "Staff", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    await assert.rejects(ConversationService.updateConversation(staff._id.toString(), "staff", customer._id.toString(), { assignedTo: staff._id.toString() }), /Only the business owner/);
    await assert.rejects(ConversationService.updateConversation(user._id.toString(), "owner", customer._id.toString(), { assignedTo: other.user._id.toString() }), /active team member/);
    await assert.rejects(ConversationService.updateConversation(other.user._id.toString(), "owner", customer._id.toString(), { status: "resolved" }), /Customer not found/);
    const result = await ConversationService.updateConversation(staff._id.toString(), "staff", customer._id.toString(), { status: "resolved" });
    assert.equal(result.status, "resolved");
  });

  it("exposes assignment and status changes through authenticated routes", async () => {
    const { user, business, customer } = await seedBusinessContext();
    const staff = await User.create({ email: "route-staff@test.com", username: "routestaff", password: "Password123!", name: "Route Staff", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    const ownerToken = `Bearer ${user.generateAuthToken()}`;
    const staffToken = `Bearer ${staff.generateAuthToken()}`;
    const assignees = await request(app).get("/api/v1/messages/conversations/assignees").set("Authorization", ownerToken);
    assert.equal(assignees.status, 200);
    assert.ok(assignees.body.data.assignees.some((entry) => entry._id === staff._id.toString()));
    assert.equal((await request(app).get("/api/v1/messages/conversations/assignees").set("Authorization", staffToken)).status, 403);
    assert.equal((await request(app).patch(`/api/v1/messages/conversations/${customer._id}`).set("Authorization", staffToken).send({ assignedTo: staff._id.toString() })).status, 403);
    const assigned = await request(app).patch(`/api/v1/messages/conversations/${customer._id}`).set("Authorization", ownerToken).send({ assignedTo: staff._id.toString() });
    assert.equal(assigned.status, 200);
    const status = await request(app).patch(`/api/v1/messages/conversations/${customer._id}`).set("Authorization", staffToken).send({ status: "resolved" });
    assert.equal(status.status, 200);
    assert.equal(status.body.data.conversation.status, "resolved");
    assert.equal((await request(app).patch(`/api/v1/messages/conversations/${customer._id}`).set("Authorization", staffToken).send({ status: "invalid" })).status, 422);
  });

  it("reopens a resolved conversation for a new inbound message, without changing its assignee", async () => {
    const { user, customer } = await seedBusinessContext();
    await ConversationService.updateConversation(user._id.toString(), "owner", customer._id.toString(), { status: "resolved", assignedTo: user._id.toString() });
    const payload = sampleWebhookPayload();
    const value = payload.entry[0].changes[0].value;
    value.contacts[0].wa_id = "923001234567";
    value.messages[0].from = "923001234567";
    await WebhookService.processWhatsAppWebhook(payload);
    const state = await MessageService.getConversationThread(user._id.toString(), customer._id.toString());
    assert.equal(state.conversation.status, "open");
    assert.equal(state.conversation.assignedTo._id.toString(), user._id.toString());
  });
});

describe("MessageService.sendTextMessage", () => {
  it("rejects connecting a phone number already used by another business", async () => {
    await seedBusinessContext();
    const { user } = await seedBusinessContext({ email: "second-owner@test.com", username: "secondowner" });
    await assert.rejects(
      () => BusinessService.reconnectWhatsApp(user._id.toString(), {
        phoneNumberId: "phone-number-123",
        wabaId: "waba-123",
        accessToken: "unused-test-token",
      }),
      (error) => error.statusCode === 409,
    );
  });
  it("sends a WhatsApp text message and stores the provider message ID", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({ business, customer });
    let captured;

    setWhatsAppFetchImplementation(async (url, options) => {
      captured = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: "wamid.sent-1" }] }),
      };
    });

    const message = await MessageService.sendTextMessage(user._id.toString(), {
      customerId: customer._id.toString(),
      text: "Your appointment is confirmed.",
      previewUrl: true,
    });

    assert.equal(message.status, "sent");
    assert.equal(message.waMessageId, "wamid.sent-1");
    assert.match(captured.url, /phone-number-123\/messages$/);

    const payload = JSON.parse(captured.options.body);
    assert.equal(payload.to, "923001234567");
    assert.equal(payload.text.body, "Your appointment is confirmed.");

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(updatedBusiness.plan.usage.messagesThisMonth, 1);
    assert.equal(updatedBusiness.whatsapp.messages.total, 1);
  });

  it("blocks WhatsApp sends when a customer has opted out", async () => {
    const { user, customer } = await seedBusinessContext({
      whatsappOptIn: false,
    });

    await assert.rejects(
      () =>
        MessageService.sendTextMessage(user._id.toString(), {
          customerId: customer._id.toString(),
          text: "Promo message",
        }),
      /not opted in/i,
    );
  });

  it("stores failed outbound messages when Meta rejects the request", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({ business, customer });

    setWhatsAppFetchImplementation(async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: { message: "Invalid recipient", code: 131026 },
      }),
    }));

    await assert.rejects(
      () =>
        MessageService.sendTextMessage(user._id.toString(), {
          customerId: customer._id.toString(),
          text: "Hello",
        }),
      (error) =>
        error.statusCode === 422 && /Invalid recipient/.test(error.message),
    );

    const failed = await MessageLog.findOne({ status: "failed" });
    assert.equal(failed.errorCode, "131026");
    assert.equal(failed.content, "Hello");
  });

  it("allows multiple pending messages before Meta returns a waMessageId", async () => {
    const { business, customer, user } = await seedBusinessContext();

    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      staffId: user._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Pending one",
      status: "pending",
    });

    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      staffId: user._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Pending two",
      status: "pending",
    });

    const pendingCount = await MessageLog.countDocuments({ status: "pending" });
    assert.equal(pendingCount, 2);
  });

  it("uses the free plan default limit when legacy businesses have no limits", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({ business, customer });
    business.plan.limits = undefined;
    business.markModified("plan");
    await business.save();

    setWhatsAppFetchImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.sent-legacy-plan" }] }),
    }));

    const message = await MessageService.sendTextMessage(user._id.toString(), {
      customerId: customer._id.toString(),
      text: "Legacy plan should still send",
    });

    assert.equal(message.status, "sent");
  });

  it("fails closed when the stored business token cannot decrypt", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({ business, customer });
    business.whatsapp.accessToken = JSON.stringify({
      encrypted: "bad",
      iv: "00112233445566778899aabbccddeeff",
      tag: "00112233445566778899aabbccddeeff",
    });
    business.markModified("whatsapp");
    await business.save();

    let providerCalled = false;
    setWhatsAppFetchImplementation(async () => {
      providerCalled = true;
      throw new Error("Provider must not be called");
    });

    await assert.rejects(
      () =>
        MessageService.sendTextMessage(user._id.toString(), {
          customerId: customer._id.toString(),
          text: "Do not use another tenant's fallback token",
        }),
      /stored WhatsApp token is invalid/i,
    );

    assert.equal(providerCalled, false);
    const failed = await MessageLog.findOne({ status: "failed" });
    assert.match(failed.failureReason, /stored WhatsApp token is invalid/i);
  });

  it("blocks free-form text outside the 24-hour customer service window", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({
      business,
      customer,
      sentAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
    });

    let providerCalled = false;
    setWhatsAppFetchImplementation(async () => {
      providerCalled = true;
      throw new Error("Provider must not be called");
    });

    await assert.rejects(
      () =>
        MessageService.sendTextMessage(user._id.toString(), {
          customerId: customer._id.toString(),
          text: "This must use a template",
        }),
      /24-hour customer service window is closed/i,
    );

    assert.equal(providerCalled, false);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });
});

describe("MessageService.sendTemplateMessage", () => {
  it("sends the selected template and increments only its usage", async () => {
    const { user, business, customer } = await seedBusinessContext();
    business.whatsapp.templates = [
      {
        name: "hello_world",
        language: "en_US",
        category: "UTILITY",
        status: "APPROVED",
      },
    ];
    await business.save();

    let payload;
    setWhatsAppFetchImplementation(async (_url, options) => {
      payload = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: "wamid.template-1" }] }),
      };
    });

    const message = await MessageService.sendTemplateMessage(
      user._id.toString(),
      {
        customerId: customer._id.toString(),
        templateName: "hello_world",
        language: "en_US",
      },
    );

    assert.equal(message.status, "sent");
    assert.equal(payload.type, "template");
    assert.equal(payload.template.name, "hello_world");

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(updatedBusiness.whatsapp.templates[0].usageCount, 1);
    assert.ok(updatedBusiness.whatsapp.templates[0].lastUsed);
  });

  it("blocks templates that are not approved and synced from Meta", async () => {
    const { user, business, customer } = await seedBusinessContext();
    business.whatsapp.templates = [
      {
        name: "pending_offer",
        language: "en_US",
        category: "MARKETING",
        status: "PENDING",
      },
    ];
    await business.save();

    let providerCalled = false;
    setWhatsAppFetchImplementation(async () => {
      providerCalled = true;
      throw new Error("Provider must not be called");
    });

    await assert.rejects(
      () =>
        MessageService.sendTemplateMessage(user._id.toString(), {
          customerId: customer._id.toString(),
          templateName: "pending_offer",
          language: "en_US",
        }),
      /approved in Meta and synced to Zario/i,
    );

    assert.equal(providerCalled, false);
    assert.equal(await MessageLog.countDocuments({ direction: "out" }), 0);
  });
});

describe("MessageService.getConversationThread", () => {
  it("returns customer context for a new conversation with no messages", async () => {
    const { user, customer } = await seedBusinessContext();

    const thread = await MessageService.getConversationThread(
      user._id.toString(),
      customer._id.toString(),
    );

    assert.equal(thread.customer._id.toString(), customer._id.toString());
    assert.equal(thread.customerServiceWindowOpen, false);
    assert.deepEqual(thread.messages, []);
  });

  it("reports an open service window after a recent inbound message", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await openCustomerServiceWindow({ business, customer });

    const thread = await MessageService.getConversationThread(
      user._id.toString(),
      customer._id.toString(),
    );

    assert.equal(thread.customerServiceWindowOpen, true);
  });
});

describe("WebhookService", () => {
  it("verifies the WhatsApp webhook challenge", () => {
    const challenge = WebhookService.verifyWhatsAppWebhook({
      "hub.mode": "subscribe",
      "hub.verify_token": process.env.WEBHOOK_VERIFY_TOKEN,
      "hub.challenge": "challenge-123",
    });

    assert.equal(challenge, "challenge-123");
  });

  it("verifies Meta webhook payload signatures when enforcement is enabled", () => {
    const previousRequired = env.WEBHOOK_SIGNATURE_REQUIRED;
    const previousSecret = env.META_APP_SECRET;
    const rawBody = Buffer.from('{"object":"whatsapp_business_account"}');

    env.WEBHOOK_SIGNATURE_REQUIRED = "true";
    env.META_APP_SECRET = "test-meta-app-secret-test-meta-app-secret";
    const signature = `sha256=${crypto
      .createHmac("sha256", env.META_APP_SECRET)
      .update(rawBody)
      .digest("hex")}`;

    try {
      assert.equal(
        WebhookService.verifyWhatsAppWebhookSignature({ signature, rawBody }),
        true,
      );
      assert.throws(
        () =>
          WebhookService.verifyWhatsAppWebhookSignature({
            signature: "sha256=invalid",
            rawBody,
          }),
        /Invalid WhatsApp webhook signature/,
      );
    } finally {
      env.WEBHOOK_SIGNATURE_REQUIRED = previousRequired;
      env.META_APP_SECRET = previousSecret;
    }
  });

  it("rejects unsigned webhook HTTP requests when signature enforcement is enabled", async () => {
    const previousRequired = env.WEBHOOK_SIGNATURE_REQUIRED;
    const previousSecret = env.META_APP_SECRET;
    env.WEBHOOK_SIGNATURE_REQUIRED = "true";
    env.META_APP_SECRET = "test-meta-app-secret-test-meta-app-secret";

    try {
      const response = await request(app)
        .post("/api/v1/webhooks/whatsapp")
        .send({ object: "whatsapp_business_account", entry: [] });

      assert.equal(response.status, 401);
      assert.match(response.body.message, /Missing WhatsApp webhook signature/);
    } finally {
      env.WEBHOOK_SIGNATURE_REQUIRED = previousRequired;
      env.META_APP_SECRET = previousSecret;
    }
  });

  it("creates customer and inbound message records from WhatsApp webhooks", async () => {
    const { business } = await seedBusinessContext();

    const result = await WebhookService.processWhatsAppWebhook(
      sampleWebhookPayload(),
    );

    assert.equal(result.processed, 1);
    assert.equal(result.results[0].action, "created_inbound");

    const customer = await Customer.findOne({
      businessId: business._id,
      phone: "+923009998888",
    });
    assert.equal(customer.name, "Fatima Customer");
    assert.equal(customer.source, "whatsapp");

    const inbound = await MessageLog.findOne({ waMessageId: "wamid.inbound-1" });
    assert.equal(inbound.direction, "in");
    assert.equal(inbound.content, "Assalam o alaikum, timing kya hai?");

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(updatedBusiness.whatsapp.webhookEvents.length, 1);
    assert.equal(updatedBusiness.whatsapp.webhookEvents[0].event, "inbound_message");
  });

  it("opens an existing customer's text reply window after an inbound webhook", async () => {
    const { user, customer } = await seedBusinessContext();
    const payload = sampleWebhookPayload();
    const value = payload.entry[0].changes[0].value;
    value.contacts[0].wa_id = "923001234567";
    value.messages[0].from = "923001234567";
    value.messages[0].timestamp = String(Math.floor(Date.now() / 1000));

    const before = await MessageService.getConversationThread(user._id.toString(), customer._id.toString());
    assert.equal(before.customerServiceWindowOpen, false);
    await WebhookService.processWhatsAppWebhook(payload);
    const after = await MessageService.getConversationThread(user._id.toString(), customer._id.toString());
    assert.equal(after.customerServiceWindowOpen, true);
    assert.equal(after.messages[0].content, value.messages[0].text.body);

    setWhatsAppFetchImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.reply-test" }] }),
    }));
    const reply = await MessageService.sendTextMessage(user._id.toString(), {
      customerId: customer._id.toString(),
      text: "Thanks for your message",
    });
    assert.equal(reply.status, "sent");
  });

  it("does not process the same inbound WhatsApp message twice", async () => {
    await seedBusinessContext();
    const payload = sampleWebhookPayload();

    const first = await WebhookService.processWhatsAppWebhook(payload);
    const duplicate = await WebhookService.processWhatsAppWebhook(payload);

    assert.equal(first.results[0].action, "created_inbound");
    assert.equal(duplicate.results[0].action, "duplicate_inbound");
    assert.equal(
      await MessageLog.countDocuments({ waMessageId: "wamid.inbound-1" }),
      1,
    );
  });

  it("recovers opt-out state after actual SIGKILL immediately following inbound persistence", async function () {
    this.timeout(30_000);
    const { customer } = await seedBusinessContext();
    const payload = sampleWebhookPayload();
    const value = payload.entry[0].changes[0].value;
    value.contacts[0].wa_id = value.messages[0].from = "923001234567";
    value.messages[0].id = "wamid.crash-stop";
    value.messages[0].timestamp = String(Math.floor(Date.now() / 1000));
    value.messages[0].text.body = "STOP";
    const child = spawn(process.execPath, [resolve("tests/fixtures/webhook-crash-worker.mjs")], {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { ...process.env, NODE_ENV: "test", MONGODB_URI: mongod?.getUri() || process.env.ZARIO_TEST_MONGODB_URI, QA_WEBHOOK_PAYLOAD: JSON.stringify(payload) },
    });
    let output = "", timer;
    child.stderr.on("data", data => { output = (output + data).slice(-1000); });
    try {
      await new Promise((yes, no) => {
        timer = setTimeout(() => no(new Error("Webhook crash checkpoint timed out")), 15_000);
        child.once("message", yes);
        child.once("exit", code => no(new Error(`Webhook fixture exited (${code}): ${output}`)));
        child.once("error", no);
      });
      clearTimeout(timer);
      const ended = once(child, "exit"); child.kill("SIGKILL"); await ended;
      const replay = await WebhookService.processWhatsAppWebhook(payload);
      assert.equal(replay.results[0].action, "recovered_inbound");
      const updated = await Customer.findById(customer._id).select("+interactions");
      assert.equal(updated.optedOut, true);
      assert.equal(updated.whatsappOptIn, false);
      assert.equal(updated.interactions.filter(item => item.messageId === "wamid.crash-stop").length, 1);
      assert.equal((await MessageLog.findOne({ waMessageId: "wamid.crash-stop" })).inboundEffectsPending, false);
      assert.equal((await WebhookService.processWhatsAppWebhook(payload)).results[0].action, "duplicate_inbound");
      assert.equal(await MessageLog.countDocuments({ waMessageId: "wamid.crash-stop" }), 1);
    } finally { clearTimeout(timer); if (child.exitCode === null) child.kill("SIGKILL"); }
  });

  it("rejects ambiguous inbound messages and routes statuses to the message owner", async () => {
    const { user, business } = await seedBusinessContext();
    const other = await Business.create({
      name: "Other Business",
      type: "salon",
      ownerId: user._id,
      whatsapp: { phoneNumberId: business.whatsapp.phoneNumberId },
    });
    const customer = await Customer.create({
      businessId: other._id,
      name: "Other Customer",
      phone: "+923009998888",
      whatsappOptIn: true,
    });
    await MessageLog.create({
      businessId: other._id,
      customerId: customer._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Hello",
      status: "sent",
      waMessageId: "wamid.other-business-status",
    });
    const payload = sampleWebhookPayload();
    const value = payload.entry[0].changes[0].value;
    value.messages = [];
    value.statuses = [{ id: "wamid.other-business-status", status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)) }];
    await WebhookService.processWhatsAppWebhook(payload);
    const updatedOther = await Business.findById(other._id);
    assert.equal(updatedOther.whatsapp.webhookEvents.at(-1).event, "status_update");
    assert.equal((await MessageLog.findOne({ waMessageId: "wamid.other-business-status" })).status, "delivered");

    await assert.rejects(() => WebhookService.processWhatsAppWebhook(sampleWebhookPayload()), /multiple businesses/);
    assert.equal(await MessageLog.countDocuments({ waMessageId: "wamid.inbound-1" }), 0);
  });

  it("groups recent messages into an inbox conversation list", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: "inbound",
      direction: "in",
      contentType: "text",
      content: "Hello, I need help",
      status: "delivered",
      waMessageId: "wamid.inbox-1",
      requiredHumanIntervention: true,
    });

    const inbox = await MessageService.getInbox(user._id.toString(), {
      status: "needs_human",
    });

    assert.equal(inbox.conversations.length, 1);
    assert.equal(inbox.conversations[0].unreadCount, 1);
    assert.equal(inbox.conversations[0].needsHuman, true);
  });

  it("clears unread and needs-reply state when a conversation is opened", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: "inbound",
      direction: "in",
      contentType: "text",
      content: "Please send the details",
      status: "delivered",
      waMessageId: "wamid.inbox-read-1",
      requiredHumanIntervention: true,
    });

    const result = await MessageService.markConversationRead(
      user._id.toString(),
      customer._id.toString(),
    );
    assert.equal(result.updated, 1);

    const inbox = await MessageService.getInbox(user._id.toString(), {
      status: "all",
    });
    assert.equal(inbox.conversations[0].unreadCount, 0);
    assert.equal(inbox.conversations[0].needsHuman, false);
  });

  it("does not keep needs-reply active after a newer outbound message", async () => {
    const { user, business, customer } = await seedBusinessContext();
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: "inbound",
      direction: "in",
      contentType: "text",
      content: "Can you help?",
      status: "delivered",
      waMessageId: "wamid.inbox-old-inbound",
      requiredHumanIntervention: true,
      sentAt: new Date(Date.now() - 60_000),
    });
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      staffId: user._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Details sent",
      status: "sent",
      sentAt: new Date(),
    });

    const inbox = await MessageService.getInbox(user._id.toString(), {
      status: "all",
    });
    assert.equal(inbox.conversations[0].needsHuman, false);
  });

  it("sends an automation rule reply when inbound text matches keywords", async () => {
    const { user, business } = await seedBusinessContext();
    await AutomationRule.create({
      businessId: business._id,
      name: "Timing reply",
      priority: 1,
      trigger: {
        type: "contains_any",
        keywords: ["timing", "hours"],
      },
      response: {
        type: "text",
        text: "We are open from 10 AM to 8 PM.",
      },
      createdBy: user._id,
    });

    setWhatsAppFetchImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ messages: [{ id: "wamid.automation-1" }] }),
    }));

    const result = await WebhookService.processWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  display_phone_number: "923001112222",
                  phone_number_id: "phone-number-123",
                },
                contacts: [
                  {
                    profile: { name: "Automation Customer" },
                    wa_id: "923001111111",
                  },
                ],
                messages: [
                  {
                    from: "923001111111",
                    id: "wamid.auto-inbound-1",
                    timestamp: "1719000000",
                    type: "text",
                    text: { body: "What is your timing?" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    assert.equal(result.results[0].automations[0].action, "automation_sent");

    const automationReply = await MessageLog.findOne({
      waMessageId: "wamid.automation-1",
    });
    assert.equal(automationReply.type, "quick_reply");
    assert.equal(automationReply.status, "sent");

    const inbound = await MessageLog.findOne({ waMessageId: "wamid.auto-inbound-1" });
    assert.equal(inbound.requiredHumanIntervention, false);

    const rule = await AutomationRule.findOne({ name: "Timing reply" });
    assert.equal(rule.metrics.sentCount, 1);
  });

  it("opts out customers when they send STOP", async () => {
    const { business } = await seedBusinessContext();

    const result = await WebhookService.processWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  display_phone_number: "923001112222",
                  phone_number_id: "phone-number-123",
                },
                contacts: [
                  {
                    profile: { name: "Opt Out Customer" },
                    wa_id: "923002222222",
                  },
                ],
                messages: [
                  {
                    from: "923002222222",
                    id: "wamid.stop-1",
                    timestamp: "1719000000",
                    type: "text",
                    text: { body: "STOP" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    assert.equal(result.results[0].action, "customer_opted_out");

    const customer = await Customer.findOne({
      businessId: business._id,
      phone: "+923002222222",
    });
    assert.equal(customer.whatsappOptIn, false);
    assert.equal(customer.optedOut, true);
    assert.equal(customer.optOutReason, "user_request");
  });

  it("opts customers back in when they send START", async () => {
    const { business, customer } = await seedBusinessContext({
      whatsappOptIn: false,
    });
    customer.optedOutAt = new Date();
    customer.optOutReason = "user_request";
    await customer.save();

    const result = await WebhookService.processWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: {
                  display_phone_number: "923001112222",
                  phone_number_id: "phone-number-123",
                },
                contacts: [
                  {
                    profile: { name: "Opt In Customer" },
                    wa_id: "923001234567",
                  },
                ],
                messages: [
                  {
                    from: "923001234567",
                    id: "wamid.start-1",
                    timestamp: "1719000000",
                    type: "text",
                    text: { body: "START" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    assert.equal(result.results[0].action, "customer_opted_in");

    const updated = await Customer.findById(customer._id);
    assert.equal(updated.whatsappOptIn, true);
    assert.equal(updated.optedOut, false);
    assert.equal(updated.optedOutAt, null);
    assert.equal(updated.optOutReason, null);

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(
      updatedBusiness.whatsapp.webhookEvents.at(-1).event,
      "customer_opted_in",
    );
  });

  it("updates outbound message status from WhatsApp delivery webhooks", async () => {
    const { business, customer } = await seedBusinessContext();
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Hello",
      status: "sent",
      waMessageId: "wamid.status-1",
    });

    const result = await WebhookService.processWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "phone-number-123" },
                statuses: [
                  {
                    id: "wamid.status-1",
                    status: "delivered",
                    timestamp: "1719000010",
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    assert.equal(result.results[0].action, "updated_status");

    const message = await MessageLog.findOne({ waMessageId: "wamid.status-1" });
    assert.equal(message.status, "delivered");

    const updatedBusiness = await Business.findById(business._id);
    assert.equal(updatedBusiness.whatsapp.messages.delivered, 1);
    assert.equal(updatedBusiness.whatsapp.webhookEvents.length, 1);
    assert.equal(updatedBusiness.whatsapp.webhookEvents[0].event, "status_update");
  });

  it("ignores duplicate and stale delivery status webhooks", async () => {
    const { business, customer } = await seedBusinessContext();
    await MessageLog.create({
      businessId: business._id,
      customerId: customer._id,
      type: "manual",
      direction: "out",
      contentType: "text",
      content: "Hello",
      status: "read",
      waMessageId: "wamid.status-idempotent",
    });

    const statusPayload = (status) => ({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "phone-number-123" },
                statuses: [
                  {
                    id: "wamid.status-idempotent",
                    status,
                    timestamp: "1719000010",
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    const duplicate = await WebhookService.processWhatsAppWebhook(
      statusPayload("read"),
    );
    const stale = await WebhookService.processWhatsAppWebhook(
      statusPayload("delivered"),
    );

    assert.equal(duplicate.results[0].action, "duplicate_status");
    assert.equal(stale.results[0].action, "stale_status_ignored");
    const message = await MessageLog.findOne({
      waMessageId: "wamid.status-idempotent",
    });
    assert.equal(message.status, "read");
  });
});
