import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import crypto from "node:crypto";
import sinon from "sinon";
import request from "supertest";
import app from "../app.js";
import Business from "../src/models/business/business.model.js";
import Customer from "../src/models/customer.model.js";
import MessageLog from "../src/models/messagelog.model.js";
import AutomationRule from "../src/models/automationRule.model.js";
import Conversation from "../src/models/conversation.model.js";
import { processWhatsAppWebhook } from "../src/services/webhook.service.js";
import { subscribeToBusinessEvents } from "../src/services/realtime.service.js";
import { env } from "../src/lib/env.js";

const payload = (value) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: {
    metadata: { phone_number_id: "phone-1" }, ...value,
  } }] }],
});

function stream(businessId) {
  const req = new EventEmitter();
  const res = new EventEmitter();
  res.chunks = [];
  res.status = () => res;
  res.set = () => res;
  res.write = (chunk) => res.chunks.push(chunk);
  subscribeToBusinessEvents({ businessId, req, res });
  return { req, res };
}

describe("WhatsApp webhook routing without a database", () => {
  afterEach(() => sinon.restore());

  it("accepts a correctly signed webhook and rejects a bad signature", async () => {
    const oldRequired = env.WEBHOOK_SIGNATURE_REQUIRED;
    const oldSecret = env.META_APP_SECRET;
    env.WEBHOOK_SIGNATURE_REQUIRED = "true";
    env.META_APP_SECRET = "local-test-meta-secret";
    try {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
      const signature = `sha256=${crypto.createHmac("sha256", env.META_APP_SECRET).update(body).digest("hex")}`;
      const valid = await request(app).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("x-hub-signature-256", signature).send(body);
      assert.equal(valid.status, 200);
      const invalid = await request(app).post("/api/v1/webhooks/whatsapp").set("Content-Type", "application/json").set("x-hub-signature-256", "sha256=invalid").send(body);
      assert.equal(invalid.status, 401);
    } finally {
      env.WEBHOOK_SIGNATURE_REQUIRED = oldRequired;
      env.META_APP_SECRET = oldSecret;
    }
  });

  it("stores an inbound message for the matching customer and emits a live event", async () => {
    const business = { _id: "business-1" };
    const customer = { _id: "customer-1", waProfileName: "Customer", whatsappOptIn: true };
    sinon.stub(Business, "find").returns({ select: async () => [business] });
    sinon.stub(Customer, "findOne").resolves(customer);
    sinon.stub(Customer, "updateOne").resolves({});
    sinon.stub(Business, "updateOne").resolves({});
    sinon.stub(Conversation, "updateOne").resolves({ modifiedCount: 0 });
    sinon.stub(MessageLog, "findOne").resolves(null);
    sinon.stub(MessageLog, "updateOne").resolves({});
    const create = sinon.stub(MessageLog, "create").callsFake(async (data) => ({ ...data, _id: "message-1" }));
    let releaseRules;
    sinon.stub(AutomationRule, "find").returns({ sort: () => new Promise((resolve) => { releaseRules = resolve; }) });
    const client = stream(business._id);
    try {
      const processing = processWhatsAppWebhook(payload({
        contacts: [{ wa_id: "923001234567", profile: { name: "Customer" } }],
        messages: [{ from: "923001234567", id: "wamid.inbound", timestamp: "1800000000", type: "text", text: { body: "Hello" } }],
      }));
      // An inbox event must not wait for a slow automation/provider response.
      for (let attempt = 0; attempt < 20 && !releaseRules; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assert.ok(releaseRules, "automation processing should have started");
      assert.equal(create.firstCall.args[0].customerId, customer._id);
      assert.equal(create.firstCall.args[0].businessId, business._id);
      assert.match(client.res.chunks.at(-1), /created_inbound/);
      assert.match(client.res.chunks.at(-1), /Hello/);
      releaseRules([]);
      const result = await processing;
      assert.equal(result.results[0].action, "created_inbound");
    } finally { client.req.emit("close"); }
  });

  it("routes status updates to the message's business and rejects ambiguous inbound events", async () => {
    const businesses = [{ _id: "business-1" }, { _id: "business-2" }];
    sinon.stub(Business, "find").returns({ select: async () => businesses });
    const updateBusiness = sinon.stub(Business, "updateOne").resolves({});
    const message = { _id: "message-1", businessId: "business-2", customerId: "customer-1", direction: "out", status: "sent", updateFromWebhook: async function ({ status }) { this.status = status; } };
    sinon.stub(MessageLog, "findByWaMessageId").resolves(message);
    const first = stream("business-1");
    const second = stream("business-2");
    try {
      await processWhatsAppWebhook(payload({ statuses: [{ id: "wamid.out", status: "delivered" }] }));
      assert.equal(message.status, "delivered");
      assert.equal(updateBusiness.firstCall.args[0]._id, "business-2");
      assert.match(second.res.chunks.at(-1), /updated_status/);
      assert.doesNotMatch(first.res.chunks.join(""), /updated_status/);
      await assert.rejects(processWhatsAppWebhook(payload({ messages: [{ id: "wamid.in" }] })), /multiple businesses/);
    } finally { first.req.emit("close"); second.req.emit("close"); }
  });
});
