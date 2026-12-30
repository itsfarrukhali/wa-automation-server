import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRealtimeBridge } from "../src/services/realtimeBridge.service.js";
import {
  buildMessageEventData,
  closeRealtimeBridge,
  getRealtimeClientCount,
  publishBusinessEvent,
  subscribeToBusinessEvents,
} from "../src/services/realtime.service.js";

const createStream = () => {
  const req = new EventEmitter();
  const res = new EventEmitter();
  res.headers = {};
  res.chunks = [];
  res.writableEnded = false;
  res.destroyed = false;
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.set = (headers) => {
    Object.assign(res.headers, headers);
    return res;
  };
  res.flushHeaders = () => {};
  res.write = (chunk) => {
    res.chunks.push(chunk);
    return true;
  };
  res.end = () => { res.writableEnded = true; res.emit("close"); };
  return { req, res };
};

describe("Realtime message events", () => {
  it("preserves campaign template identity and content snapshot markers in live updates", () => {
    const event = buildMessageEventData({ _id: "message-1", customerId: "customer-1", campaignId: "campaign-1", contentType: "template", content: "Approved content", template: { name: "offer", language: "en", contentVerified: true, components: [{ private: "unneeded" }] } });
    assert.equal(event.message.campaignId, "campaign-1");
    assert.deepEqual(event.message.template, { name: "offer", language: "en", contentVerified: true });
    assert.equal(event.message.content, "Approved content");
  });
  it("closes active event streams during shutdown", () => {
    const client = createStream();
    subscribeToBusinessEvents({ businessId: "business-shutdown", req: client.req, res: client.res });
    closeRealtimeBridge();
    assert.equal(client.res.writableEnded, true);
    assert.equal(getRealtimeClientCount("business-shutdown"), 0);
  });
  it("relays only invalidation identifiers between server instances", async () => {
    const channel = "test:realtime";
    const subscriberA = new EventEmitter();
    const subscriberB = new EventEmitter();
    for (const subscriber of [subscriberA, subscriberB]) {
      subscriber.subscribe = async () => 1;
      subscriber.disconnect = () => {};
    }
    const packets = [];
    const publisher = { publish: async (name, packet) => {
      packets.push(packet);
      subscriberA.emit("message", name, packet);
      subscriberB.emit("message", name, packet);
    } };
    const receivedA = [];
    const receivedB = [];
    const options = { publisher, channel, onError: (error) => { throw error; } };
    const a = createRealtimeBridge({ ...options, subscriber: subscriberA, instanceId: "a", deliver: (...args) => receivedA.push(args) });
    const b = createRealtimeBridge({ ...options, subscriber: subscriberB, instanceId: "b", deliver: (...args) => receivedB.push(args) });
    a.start(); b.start();
    a.publish("business-1", "message.updated", { customerId: "customer-1", messageId: "message-1", action: "created_inbound", message: { content: "private" } });
    assert.equal(receivedA.length, 0);
    assert.deepEqual(receivedB[0], ["business-1", "message.updated", { customerId: "customer-1", messageId: "message-1", action: "created_inbound" }]);
    assert.doesNotMatch(packets[0], /private/);
    a.stop(); b.stop();
  });
  it("serializes only the message fields needed by realtime clients", () => {
    const data = buildMessageEventData({
      _id: "message-1",
      businessId: "must-not-leak",
      customerId: "customer-1",
      direction: "out",
      contentType: "text",
      content: "Hello",
      status: "delivered",
      type: "manual",
      sentAt: new Date("2026-11-20T00:00:00.000Z"),
      createdAt: new Date("2026-11-20T00:00:00.000Z"),
    });

    assert.equal(data.customerId, "customer-1");
    assert.equal(data.message.status, "delivered");
    assert.equal(data.message.sentAt, "2026-11-20T00:00:00.000Z");
    assert.equal(data.message.businessId, undefined);
  });

  it("streams business events only to that business and cleans up", () => {
    const first = createStream();
    const second = createStream();

    subscribeToBusinessEvents({
      businessId: "business-a",
      req: first.req,
      res: first.res,
    });
    subscribeToBusinessEvents({
      businessId: "business-b",
      req: second.req,
      res: second.res,
    });

    assert.equal(first.res.statusCode, 200);
    assert.equal(first.res.headers["Content-Type"], "text/event-stream");
    assert.equal(getRealtimeClientCount("business-a"), 1);

    const delivered = publishBusinessEvent("business-a", "message.updated", {
      customerId: "customer-1",
    });

    assert.equal(delivered, 1);
    assert.match(first.res.chunks.at(-1), /event: message\.updated/);
    assert.match(first.res.chunks.at(-1), /customer-1/);
    assert.doesNotMatch(second.res.chunks.join(""), /customer-1/);

    first.req.emit("close");
    second.req.emit("close");
    assert.equal(getRealtimeClientCount("business-a"), 0);
    assert.equal(getRealtimeClientCount("business-b"), 0);
  });
});
