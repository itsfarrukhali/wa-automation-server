/**
 * test/business.test.js
 *
 * Business module test suite — 40 cases
 * Stack: Mocha + MongoMemoryServer + sinon (email stubs) + node:assert
 *
 * Pattern is identical to the auth test suite:
 *   - MongoMemoryServer spins up before all tests, tears down after
 *   - Email service methods are stubbed so no real sends happen
 *   - Each describe block is one logical slice (onboarding step, profile update, etc.)
 *   - beforeEach seeds a fresh user + business for isolation
 *
 * Run:
 *   npm test
 *   npx mocha test/business.test.js --exit
 */

import assert from "node:assert/strict";
import request from "supertest";
import app from "../app.js";
import { resolveWhatsAppMessagingCredentials, resolveWhatsAppManagementCredentials } from "../src/services/whatsappCredentials.service.js";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

// ── Service under test ────────────────────────────────────────────────────────
import * as BusinessService from "../src/services/business.service.js";

// ── Models (we need to seed data) ────────────────────────────────────────────
import Business from "../src/models/business/business.model.js";
import User from "../src/models/user.model.js";
import Category from "../src/models/common/categorySchema.js";
import City from "../src/models/common/citySchema.js";

// ── Helpers ───────────────────────────────────────────────────────────────────
import { AppError } from "../src/utils/helpers/errorHandler.utils.js";

// ─── Test data factories ──────────────────────────────────────────────────────

let mongod;
let ownsMongoConnection = false;

/**
 * Create a verified user + linked business.
 * Business type is seeded from the Category collection so the validator passes.
 */
const seedUserAndBusiness = async (overrides = {}) => {
  const user = await User.create({
    email: overrides.email ?? "owner@test.com",
    username: overrides.username ?? "testowner",
    password: "Password123!",
    name: "Test Owner",
    isEmailVerified: true,
    consentToDataProcessing: true,
    role: "owner",
  });

  const business = await Business.create({
    name: overrides.businessName ?? "Test Salon",
    type: "salon", // matches seeded Category
    ownerId: user._id,
    onboardingStep: overrides.onboardingStep ?? 1,
  });

  // Link business back to user
  user.businessId = business._id;
  await user.save();

  return { user, business };
};

// ─── Suite setup / teardown ───────────────────────────────────────────────────

before(async () => {
  if (mongoose.connection.readyState !== 1) {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    ownsMongoConnection = true;
  }

  // Seed reference data that model validators hit
  await Category.findOneAndUpdate(
    { name: "salon" },
    { $set: { name: "salon", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
  await Category.findOneAndUpdate(
    { name: "clinic" },
    { $set: { name: "clinic", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
  await City.findOneAndUpdate(
    { name: "Karachi" },
    { $set: { name: "Karachi", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
  await City.findOneAndUpdate(
    { name: "Lahore" },
    { $set: { name: "Lahore", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
});

after(async () => {
  if (ownsMongoConnection) {
    await mongoose.disconnect();
  }

  if (mongod) {
    await mongod.stop();
  }
});

describe("WhatsApp reconnect", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("verifies WABA ownership and subscribes webhooks before saving", async () => {
    const { user } = await seedUserAndBusiness();
    const requests = [];
    const responses = [
      {
        ok: true,
        body: {
          id: "phone-1",
          display_phone_number: "+92 320 3939206",
          verified_name: "Zario",
          quality_rating: "GREEN",
        },
      },
      { ok: true, body: { data: [{ id: "phone-1" }] } },
      { ok: true, body: { success: true } },
    ];

    globalThis.fetch = async (url, options = {}) => {
      requests.push({ url, options });
      const response = responses.shift();
      return { ok: response.ok, json: async () => response.body };
    };

    await BusinessService.reconnectWhatsApp(user._id, {
      phoneNumberId: "phone-1",
      wabaId: "waba-1",
      accessToken: "permanent-token",
    });

    const saved = await Business.findOne({ ownerId: user._id }).select(
      "+whatsapp.accessToken +whatsapp.wabaId",
    );
    assert.equal(saved.whatsapp.phoneNumberId, "phone-1");
    assert.equal(saved.whatsapp.wabaId, "waba-1");
    assert.equal(saved.whatsapp.connectionStatus, "connected");
    assert.equal(requests.length, 3);
    assert.match(requests[1].url, /waba-1\/phone_numbers/);
    assert.match(requests[2].url, /waba-1\/subscribed_apps/);
    assert.equal(requests[2].options.method, "POST");
  });

  it("rejects a Phone Number ID that is not in the supplied WABA", async () => {
    const { user } = await seedUserAndBusiness();
    const responses = [
      { ok: true, body: { id: "phone-1" } },
      { ok: true, body: { data: [{ id: "different-phone" }] } },
    ];

    globalThis.fetch = async () => {
      const response = responses.shift();
      return { ok: response.ok, json: async () => response.body };
    };

    await assert.rejects(
      BusinessService.reconnectWhatsApp(user._id, {
        phoneNumberId: "phone-1",
        wabaId: "wrong-waba",
        accessToken: "permanent-token",
      }),
      (error) => error instanceof AppError && error.statusCode === 422,
    );

    const saved = await Business.findOne({ ownerId: user._id }).select(
      "+whatsapp.accessToken +whatsapp.wabaId",
    );
    assert.equal(saved.whatsapp.accessToken, undefined);
    assert.notEqual(saved.whatsapp.connectionStatus, "connected");
  });

  it("returns a safe action message when Meta rejects the access token", async () => {
    const { user } = await seedUserAndBusiness();
    const leakedToken = `EAA${"x".repeat(120)}`;
    globalThis.fetch = async () => ({
      ok: false,
      json: async () => ({
        error: {
          code: 190,
          message: `Malformed access token ${leakedToken}`,
        },
      }),
    });

    await assert.rejects(
      BusinessService.reconnectWhatsApp(user._id, {
        phoneNumberId: "phone-1",
        wabaId: "waba-1",
        accessToken: leakedToken,
      }),
      (error) =>
        error instanceof AppError &&
        error.statusCode === 422 &&
        error.message.includes("generate a new System User token") &&
        !error.message.includes(leakedToken),
    );
  });

  it("checks a stored WhatsApp connection without requiring token re-entry", async () => {
    const { user, business } = await seedUserAndBusiness();
    business.whatsapp.phoneNumberId = "phone-1";
    business.whatsapp.wabaId = "waba-1";
    business.whatsapp.displayPhoneNumber = "+92 320 3939206";
    business.whatsapp.verifiedName = "Zario";
    business.whatsapp.connectionStatus = "connected";
    business.whatsapp.lastConnectedAt = new Date();
    business.whatsapp.accessToken = JSON.stringify(
      business.whatsapp.encryptToken("permanent-system-user-token"),
    );
    business.markModified("whatsapp");
    await business.save();

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        id: "phone-1",
        display_phone_number: "+92 320 3939206",
        verified_name: "Zario",
        quality_rating: "GREEN",
      }),
    });

    const status = await BusinessService.getWhatsAppConnectionStatus(user._id);

    assert.equal(status.health, "healthy");
    assert.equal(status.tokenValid, true);
    assert.equal(status.credentialsStored, true);
    assert.equal(status.displayPhoneNumber, "+92 320 3939206");
    assert.equal(status.wabaIdSuffix, "ba-1");
  });
});

beforeEach(async () => {
  // Drop data between tests but keep the seeded Category + City docs
  await User.deleteMany({});
  await Business.deleteMany({});

  // Other suites may clear City docs; ensure required cities exist for validators.
  await City.findOneAndUpdate(
    { name: "Karachi" },
    { $set: { name: "Karachi", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
  await City.findOneAndUpdate(
    { name: "Lahore" },
    { $set: { name: "Lahore", isActive: true } },
    { upsert: true, returnDocument: "after" },
  );
});

// ══════════════════════════════════════════════════════════════════════════════
// 1. getMyBusiness
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.getMyBusiness", () => {
  it("returns the business for a valid owner", async () => {
    const { user, business } = await seedUserAndBusiness();

    const result = await BusinessService.getMyBusiness(user._id.toString());

    assert.equal(result._id.toString(), business._id.toString());
    assert.equal(result.name, "Test Salon");
  });

  it("returns the business for a staff member linked by businessId", async () => {
    const { business } = await seedUserAndBusiness();
    const staff = await User.create({
      email: "staff@test.com",
      username: "staffuser",
      password: "Password123!",
      name: "Staff Member",
      isEmailVerified: true,
      consentToDataProcessing: true,
      role: "staff",
      businessId: business._id,
    });

    const result = await BusinessService.getMyBusiness(staff._id.toString());

    assert.equal(result._id.toString(), business._id.toString());
    assert.equal(result.name, "Test Salon");
  });

  it("throws 404 when user has no business", async () => {
    const user = await User.create({
      email: "nobiz@test.com",
      username: "nobiz",
      password: "Password123!",
      name: "No Biz",
      isEmailVerified: true,
      consentToDataProcessing: true,
    });

    await assert.rejects(
      () => BusinessService.getMyBusiness(user._id.toString()),
      (err) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.statusCode, 404);
        return true;
      },
    );
  });

  it("throws 404 when business is soft-deleted (isActive: false)", async () => {
    const { user, business } = await seedUserAndBusiness();
    await Business.findByIdAndUpdate(business._id, { isActive: false });

    await assert.rejects(
      () => BusinessService.getMyBusiness(user._id.toString()),
      (err) => {
        assert.equal(err.statusCode, 404);
        return true;
      },
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 2. getOnboardingStatus
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.getOnboardingStatus", () => {
  it("returns correct step state after completing step 1", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 1 });

    const status = await BusinessService.getOnboardingStatus(
      user._id.toString(),
    );

    assert.equal(status.currentStep, 2);
    assert.equal(status.onboardingComplete, false);
    assert.equal(status.steps.length, 5);

    const step1 = status.steps.find((s) => s.step === 1);
    const step2 = status.steps.find((s) => s.step === 2);
    assert.equal(step1.current, false);
    assert.equal(step1.completed, true);
    assert.equal(step2.current, true);
    assert.equal(step2.completed, false);
  });

  it("marks previous steps as completed", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 3 });

    const status = await BusinessService.getOnboardingStatus(
      user._id.toString(),
    );

    const step1 = status.steps.find((s) => s.step === 1);
    const step2 = status.steps.find((s) => s.step === 2);
    const step3 = status.steps.find((s) => s.step === 3);
    const step4 = status.steps.find((s) => s.step === 4);

    assert.equal(step1.completed, true);
    assert.equal(step2.completed, true);
    assert.equal(step3.completed, true);
    assert.equal(step4.current, true);
    assert.equal(step4.completed, false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 3. Onboarding Step 1 — Basic Info
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.completeStep1BasicInfo", () => {
  it("updates name, phone, email and advances step to 1", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.completeStep1BasicInfo(
      user._id.toString(),
      { name: "Glamour Salon", phone: "03001234567", email: "salon@test.com" },
    );

    assert.equal(result.name, "Glamour Salon");
    assert.equal(result.phone, "03001234567");
    assert.equal(result.email, "salon@test.com");
    assert.equal(result.onboardingStep, 1);
  });

  it("allows partial update — only name, leaving other fields untouched", async () => {
    const { user, business } = await seedUserAndBusiness();
    const originalPhone = business.phone;

    const result = await BusinessService.completeStep1BasicInfo(
      user._id.toString(),
      { name: "New Name Only" },
    );

    assert.equal(result.name, "New Name Only");
    assert.equal(result.phone, originalPhone);
  });

  it("throws 422 when trying to skip to step 3 from step 1", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 1 });

    await assert.rejects(
      () =>
        BusinessService.completeStep3WorkingHours(user._id.toString(), {
          workingHours: [
            { day: "mon", isOpen: true, openTime: "09:00", closeTime: "18:00" },
          ],
        }),
      (err) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.statusCode, 422);
        assert.ok(err.message.includes("step 2"));
        return true;
      },
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 4. Onboarding Step 2 — Location
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.completeStep2Location", () => {
  it("saves city, area, address and advances step", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 1 });

    const result = await BusinessService.completeStep2Location(
      user._id.toString(),
      {
        city: "Karachi",
        area: "DHA Phase 6",
        address: "Main Bukhari Commercial",
      },
    );

    assert.equal(result.city, "Karachi");
    assert.equal(result.area, "DHA Phase 6");
    assert.equal(result.onboardingStep, 2);
  });

  it("saves lat/lng coordinates when provided", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 1 });

    const result = await BusinessService.completeStep2Location(
      user._id.toString(),
      { location: { lat: 24.8607, lng: 67.0011 } },
    );

    assert.ok(result.location);
    assert.equal(result.location.type, "Point");
    assert.equal(result.location.coordinates[0], 67.0011);
    assert.equal(result.location.coordinates[1], 24.8607);
  });

  it("allows saving without city (city is optional)", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 1 });

    const result = await BusinessService.completeStep2Location(
      user._id.toString(),
      { area: "Gulberg", address: "Main Boulevard" },
    );

    assert.equal(result.area, "Gulberg");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 5. Onboarding Step 3 — Working Hours
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.completeStep3WorkingHours", () => {
  let user;

  beforeEach(async () => {
    const seeded = await seedUserAndBusiness({ onboardingStep: 2 });
    user = seeded.user;
  });

  it("saves a full 7-day schedule", async () => {
    const schedule = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map(
      (day) => ({
        day,
        isOpen: day !== "sun",
        openTime: "09:00",
        closeTime: "18:00",
      }),
    );

    const result = await BusinessService.completeStep3WorkingHours(
      user._id.toString(),
      { workingHours: schedule },
    );

    assert.equal(result.workingHours.length, 7);
    const sunday = result.workingHours.find((h) => h.day === "sun");
    assert.equal(sunday.isOpen, false);
  });

  it("fills missing days with isOpen:false defaults", async () => {
    // Only send 5 days — sat and sun should be filled automatically
    const schedule = ["mon", "tue", "wed", "thu", "fri"].map((day) => ({
      day,
      isOpen: true,
      openTime: "09:00",
      closeTime: "18:00",
    }));

    const result = await BusinessService.completeStep3WorkingHours(
      user._id.toString(),
      { workingHours: schedule },
    );

    assert.equal(result.workingHours.length, 7);
    const sat = result.workingHours.find((h) => h.day === "sat");
    assert.equal(sat.isOpen, false);
  });

  it("throws 422 when workingHours array is empty", async () => {
    await assert.rejects(
      () =>
        BusinessService.completeStep3WorkingHours(user._id.toString(), {
          workingHours: [],
        }),
      (err) => {
        assert.equal(err.statusCode, 422);
        return true;
      },
    );
  });

  it("throws 422 for an invalid day name", async () => {
    await assert.rejects(
      () =>
        BusinessService.completeStep3WorkingHours(user._id.toString(), {
          workingHours: [
            {
              day: "monday",
              isOpen: true,
              openTime: "09:00",
              closeTime: "18:00",
            },
          ],
        }),
      (err) => {
        assert.equal(err.statusCode, 422);
        assert.ok(err.message.includes("monday"));
        return true;
      },
    );
  });

  it("throws 422 when isOpen:true but openTime is missing", async () => {
    await assert.rejects(
      () =>
        BusinessService.completeStep3WorkingHours(user._id.toString(), {
          workingHours: [{ day: "mon", isOpen: true, closeTime: "18:00" }],
        }),
      (err) => {
        assert.equal(err.statusCode, 422);
        return true;
      },
    );
  });

  it("saves custom timezone", async () => {
    const result = await BusinessService.completeStep3WorkingHours(
      user._id.toString(),
      {
        workingHours: [
          { day: "mon", isOpen: true, openTime: "09:00", closeTime: "18:00" },
        ],
        timezone: "Asia/Lahore",
      },
    );

    assert.equal(result.timezone, "Asia/Lahore");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 6. Onboarding Step 4 — Engagement Settings
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.completeStep4Engagement", () => {
  it("saves engagement settings and advances step", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 3 });

    const result = await BusinessService.completeStep4Engagement(
      user._id.toString(),
      {
        reminderTime: 48,
        followUpDays: 3,
        winbackDays: 60,
        reviewRequestEnabled: true,
        reviewPlatform: "google",
      },
    );

    assert.equal(result.engagement.reminderTime, 48);
    assert.equal(result.engagement.followUpDays, 3);
    assert.equal(result.engagement.winbackDays, 60);
    assert.equal(result.engagement.reviewPlatform, "google");
    assert.equal(result.onboardingStep, 4);
  });

  it("merges partial updates — untouched fields keep defaults", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 3 });

    const result = await BusinessService.completeStep4Engagement(
      user._id.toString(),
      { reminderTime: 12 },
    );

    // Only reminderTime changed; winbackDays should still be the default (30)
    assert.equal(result.engagement.reminderTime, 12);
    assert.equal(result.engagement.winbackDays, 30);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 7. Onboarding Step 5 — WhatsApp
// ══════════════════════════════════════════════════════════════════════════════

describe("Optional WhatsApp workspace setup", () => {
  it("does not allow finishing before the workspace steps are complete", async () => {
    const { user, business } = await seedUserAndBusiness({ onboardingStep: 3 });
    await assert.rejects(BusinessService.finishWorkspaceSetup(user._id.toString()), (err) => err.statusCode === 422);
    assert.equal((await Business.findById(business._id)).onboardingComplete, false);
  });

  it("finishes workspace setup without connecting WhatsApp or calling Meta", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("No provider call expected"); };
    try {
      const saved = await BusinessService.finishWorkspaceSetup(user._id.toString());
      assert.equal(saved.onboardingComplete, true);
      assert.equal(saved.onboardingStep, 4);
      assert.ok(saved.onboardingCompletedAt instanceof Date);
      assert.ok(saved.whatsappSetupDeferredAt instanceof Date);
      assert.equal(saved.whatsappVerified, false);
      assert.equal(saved.whatsapp.connectionStatus, "disconnected");
      assert.equal(calls, 0);
    } finally { globalThis.fetch = original; }
  });

  it("reports an optional unfinished connection separately from completed workspace setup", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    await BusinessService.finishWorkspaceSetup(user._id.toString());
    const status = await BusinessService.getOnboardingStatus(user._id.toString());
    assert.equal(status.onboardingComplete, true);
    assert.equal(status.whatsappConnected, false);
    assert.equal(status.whatsappDeferred, true);
    assert.equal(status.steps.find((step) => step.step === 5).optional, true);
    assert.equal(status.steps.find((step) => step.step === 5).completed, false);
  });

  it("keeps messaging and management credentials unavailable after deferral", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    const saved = await BusinessService.finishWorkspaceSetup(user._id.toString());
    assert.throws(() => resolveWhatsAppMessagingCredentials(saved), /no usable WhatsApp token/);
    assert.throws(() => resolveWhatsAppManagementCredentials(saved), /no usable WhatsApp token/);
  });

  it("repeated completion preserves original completion/defer timestamps", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    const first = await BusinessService.finishWorkspaceSetup(user._id.toString());
    const second = await BusinessService.finishWorkspaceSetup(user._id.toString());
    assert.equal(+first.onboardingCompletedAt, +second.onboardingCompletedAt);
    assert.equal(+first.whatsappSetupDeferredAt, +second.whatsappSetupDeferredAt);
  });

  it("retains already verified connections and marks their optional step complete", async () => {
    const { user, business } = await seedUserAndBusiness({ onboardingStep: 4 });
    business.whatsappVerified = true;
    business.whatsapp.phoneNumberId = "phone-connected";
    business.whatsapp.connectionStatus = "connected";
    await business.save();
    const saved = await BusinessService.finishWorkspaceSetup(user._id.toString());
    assert.equal(saved.onboardingStep, 5);
    assert.equal(saved.whatsappSetupDeferredAt, undefined);
    const status = await BusinessService.getOnboardingStatus(user._id.toString());
    assert.equal(status.whatsappConnected, true);
    assert.equal(status.steps.find((step) => step.step === 5).completed, true);
  });

  it("can verify a real connection later without resetting workspace completion", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    const first = await BusinessService.finishWorkspaceSetup(user._id.toString());
    const original = globalThis.fetch;
    const replies = [{ id: "phone-later", display_phone_number: "+923000000001" }, { data: [{ id: "phone-later" }] }, { success: true }];
    globalThis.fetch = async () => ({ ok: true, json: async () => replies.shift() });
    try {
      const saved = await BusinessService.reconnectWhatsApp(user._id.toString(), { phoneNumberId: "phone-later", wabaId: "waba-later", accessToken: "synthetic-test-token" });
      assert.equal(saved.whatsappVerified, true);
      assert.equal(saved.onboardingStep, 5);
      assert.equal(saved.whatsappSetupDeferredAt, undefined);
      assert.equal(+saved.onboardingCompletedAt, +first.onboardingCompletedAt);
      assert.equal(replies.length, 0);
    } finally { globalThis.fetch = original; }
  });

  it("requires the explicit defer command at the owner HTTP endpoint", async () => {
    const { user, business } = await seedUserAndBusiness({ onboardingStep: 4 });
    const result = await request(app).post("/api/v1/business/onboarding/finish").set("Authorization", `Bearer ${user.generateAuthToken()}`).send({});
    assert.equal(result.status, 422);
    assert.equal((await Business.findById(business._id)).onboardingComplete, false);
  });

  it("does not permit staff to finish the owner's setup", async () => {
    const { business } = await seedUserAndBusiness({ onboardingStep: 4 });
    const staff = await User.create({ name: "QA Staff", email: "finish-staff@example.com", username: "finishstaff", password: "Password123!", role: "staff", businessId: business._id, isEmailVerified: true, consentToDataProcessing: true });
    const result = await request(app).post("/api/v1/business/onboarding/finish").set("Authorization", `Bearer ${staff.generateAuthToken()}`).send({ deferWhatsApp: true });
    assert.equal(result.status, 403);
  });

  it("ignores a foreign business ID and completes only the authenticated owner's workspace", async () => {
    const first = await seedUserAndBusiness({ onboardingStep: 4 });
    const second = await seedUserAndBusiness({ onboardingStep: 4, email: "other-owner@example.com", username: "otherowner" });
    const result = await request(app).post("/api/v1/business/onboarding/finish").set("Authorization", `Bearer ${first.user.generateAuthToken()}`).send({ deferWhatsApp: true, businessId: second.business._id.toString() });
    assert.equal(result.status, 200);
    assert.equal((await Business.findById(first.business._id)).onboardingComplete, true);
    assert.equal((await Business.findById(second.business._id)).onboardingComplete, false);
  });
});

describe("BusinessService.completeStep5WhatsApp", () => {
  it("verifies number and WABA with Meta before completing onboarding", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });
    const originalFetch = global.fetch;
    const requests = [];
    global.fetch = async (url) => {
      requests.push(String(url));
      return {
        ok: true,
        json: async () => String(url).includes("phone_numbers")
          ? { data: [{ id: "123456789" }] }
          : String(url).includes("subscribed_apps")
            ? { success: true }
            : { id: "123456789", display_phone_number: "+923001234567", verified_name: "Test Salon" },
      };
    };
    let result;
    try {
      result = await BusinessService.completeStep5WhatsApp(user._id.toString(), {
        phoneNumberId: "123456789",
        wabaId: "waba_abc",
        accessToken: "test-access-token",
      });
    } finally {
      global.fetch = originalFetch;
    }

    assert.equal(result.whatsapp.connectionStatus, "connected");
    assert.equal(result.whatsapp.phoneNumberId, "123456789");
    assert.equal(result.whatsappVerified, true);
    assert.equal(result.onboardingComplete, true);
    assert.ok(result.onboardingCompletedAt instanceof Date);
    assert.equal(requests.length, 3);
  });

  it("does not mark onboarding complete when Meta rejects the number", async () => {
    const { user, business } = await seedUserAndBusiness({ onboardingStep: 4 });
    const originalFetch = global.fetch;
    global.fetch = async () => ({ ok: false, json: async () => ({ error: { code: 190 } }) });
    try {
      await assert.rejects(
        () => BusinessService.completeStep5WhatsApp(user._id.toString(), {
          phoneNumberId: "123456789", wabaId: "waba_abc", accessToken: "bad-token",
        }),
        (err) => err.statusCode === 422,
      );
    } finally {
      global.fetch = originalFetch;
    }
    const saved = await business.constructor.findById(business._id);
    assert.equal(saved.onboardingComplete, false);
    assert.notEqual(saved.whatsapp.connectionStatus, "connected");
  });

  it("throws 422 when phoneNumberId is missing", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 4 });

    await assert.rejects(
      () =>
        BusinessService.completeStep5WhatsApp(user._id.toString(), {
          wabaId: "waba_abc",
        }),
      (err) => {
        assert.equal(err.statusCode, 422);
        assert.ok(err.message.includes("Phone Number ID"));
        return true;
      },
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 8. updateProfile
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.updateProfile", () => {
  it("updates allowed fields", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.updateProfile(user._id.toString(), {
      name: "Premium Salon",
      phone: "03211234567",
      email: "premium@salon.pk",
    });

    assert.equal(result.name, "Premium Salon");
    assert.equal(result.phone, "03211234567");
  });

  it("ignores non-allowed fields (plan, onboardingStep)", async () => {
    const { user, business } = await seedUserAndBusiness();
    const originalStep = business.onboardingStep;

    const result = await BusinessService.updateProfile(user._id.toString(), {
      name: "Updated Name",
      onboardingStep: 99, // should be ignored
    });

    assert.equal(result.name, "Updated Name");
    assert.equal(result.onboardingStep, originalStep); // unchanged
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 9. updateSettings
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.updateSettings", () => {
  it("updates notification and language settings", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.updateSettings(user._id.toString(), {
      notifications: { email: false, whatsapp: true },
      language: "en",
    });

    assert.equal(result.settings.notifications.email, false);
    assert.equal(result.settings.notifications.whatsapp, true);
    assert.equal(result.settings.language, "en");
  });

  it("partially updates — only language, keeping notification defaults", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.updateSettings(user._id.toString(), {
      language: "ur",
    });

    assert.equal(result.settings.language, "ur");
    // notifications should still be the defaults (true, true)
    assert.equal(result.settings.notifications.email, true);
    assert.equal(result.settings.notifications.whatsapp, true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 10. updateWorkingHoursDay
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.updateWorkingHoursDay", () => {
  it("toggles a single day closed without touching other days", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.updateWorkingHoursDay(
      user._id.toString(),
      "fri",
      { isOpen: false },
    );

    const friday = result.workingHours.find((h) => h.day === "fri");
    const monday = result.workingHours.find((h) => h.day === "mon");

    assert.equal(friday.isOpen, false);
    assert.equal(monday.isOpen, true); // default, untouched
  });

  it("updates openTime and closeTime for a day", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.updateWorkingHoursDay(
      user._id.toString(),
      "mon",
      { openTime: "10:00", closeTime: "20:00" },
    );

    const monday = result.workingHours.find((h) => h.day === "mon");
    assert.equal(monday.openTime, "10:00");
    assert.equal(monday.closeTime, "20:00");
  });

  it("throws 422 for an invalid day name", async () => {
    const { user } = await seedUserAndBusiness();

    await assert.rejects(
      () =>
        BusinessService.updateWorkingHoursDay(user._id.toString(), "tuesday", {
          isOpen: false,
        }),
      (err) => {
        assert.equal(err.statusCode, 422);
        return true;
      },
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 11. updateEngagement
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.updateEngagement", () => {
  it("updates engagement settings after onboarding (no step check)", async () => {
    const { user } = await seedUserAndBusiness({ onboardingStep: 5 });

    const result = await BusinessService.updateEngagement(user._id.toString(), {
      winbackDays: 90,
      reviewPlatform: "facebook",
    });

    assert.equal(result.engagement.winbackDays, 90);
    assert.equal(result.engagement.reviewPlatform, "facebook");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 12. getPlanDetails
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.getPlanDetails", () => {
  it("returns plan details with usage percentages", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.getPlanDetails(user._id.toString());

    assert.ok(Object.prototype.hasOwnProperty.call(result, "currentPlan"));
    assert.ok(Object.prototype.hasOwnProperty.call(result, "limits"));
    assert.ok(Object.prototype.hasOwnProperty.call(result, "usage"));
    assert.ok(
      Object.prototype.hasOwnProperty.call(result.usage, "messageUsagePct"),
    );
    assert.ok(
      Object.prototype.hasOwnProperty.call(result.usage, "customerUsagePct"),
    );
  });

  it("returns isTrial: true for a new business", async () => {
    const { user } = await seedUserAndBusiness();

    const result = await BusinessService.getPlanDetails(user._id.toString());

    assert.equal(result.isTrial, true);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 13. upgradePlan
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.upgradePlan", () => {
  it("upgrades to starter and sets correct limits", async () => {
    const { business } = await seedUserAndBusiness();

    const result = await BusinessService.upgradePlan(
      business._id.toString(),
      "starter",
      "jazzcash",
    );

    assert.equal(result.plan.currentPlan, "starter");
    assert.equal(result.plan.isTrial, false);
    assert.equal(result.plan.paymentMethod, "jazzcash");
    assert.equal(result.plan.limits.monthlyMessages, 2000);
  });

  it("throws 422 for an invalid plan name", async () => {
    const { business } = await seedUserAndBusiness();

    await assert.rejects(
      () =>
        BusinessService.upgradePlan(
          business._id.toString(),
          "premium_ultra",
          "jazzcash",
        ),
      (err) => {
        assert.equal(err.statusCode, 422);
        return true;
      },
    );
  });

  it("throws 404 for a non-existent businessId", async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();

    await assert.rejects(
      () => BusinessService.upgradePlan(fakeId, "growth", "easypaisa"),
      (err) => {
        assert.equal(err.statusCode, 404);
        return true;
      },
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// 14. listBusinesses (admin)
// ══════════════════════════════════════════════════════════════════════════════

describe("BusinessService.listBusinesses", () => {
  beforeEach(async () => {
    // Seed 3 businesses for pagination/filter tests
    const u1 = await User.create({
      email: "a@test.com",
      username: "user_a",
      password: "Password123!",
      name: "A",
      isEmailVerified: true,
      consentToDataProcessing: true,
    });
    const u2 = await User.create({
      email: "b@test.com",
      username: "user_b",
      password: "Password123!",
      name: "B",
      isEmailVerified: true,
      consentToDataProcessing: true,
    });
    const u3 = await User.create({
      email: "c@test.com",
      username: "user_c",
      password: "Password123!",
      name: "C",
      isEmailVerified: true,
      consentToDataProcessing: true,
    });

    await Business.insertMany([
      {
        name: "Salon A",
        type: "salon",
        ownerId: u1._id,
        isActive: true,
        onboardingComplete: true,
      },
      {
        name: "Clinic B",
        type: "clinic",
        ownerId: u2._id,
        isActive: true,
        onboardingComplete: false,
      },
      {
        name: "Salon C",
        type: "salon",
        ownerId: u3._id,
        isActive: false,
        onboardingComplete: false,
      },
    ]);
  });

  it("returns all businesses with default pagination", async () => {
    const result = await BusinessService.listBusinesses({});

    assert.equal(result.businesses.length, 3);
    assert.equal(result.pagination.total, 3);
  });

  it("filters by isActive:true", async () => {
    const result = await BusinessService.listBusinesses({ isActive: "true" });

    assert.equal(result.businesses.length, 2);
    result.businesses.forEach((b) => assert.equal(b.isActive, true));
  });

  it("filters by type", async () => {
    const result = await BusinessService.listBusinesses({ type: "clinic" });

    assert.equal(result.businesses.length, 1);
    assert.equal(result.businesses[0].name, "Clinic B");
  });

  it("paginates correctly", async () => {
    const page1 = await BusinessService.listBusinesses({ page: 1, limit: 2 });
    const page2 = await BusinessService.listBusinesses({ page: 2, limit: 2 });

    assert.equal(page1.businesses.length, 2);
    assert.equal(page2.businesses.length, 1);
    assert.equal(page1.pagination.pages, 2);
  });

  it("returns empty array for a filter with no matches", async () => {
    const result = await BusinessService.listBusinesses({ type: "gym" });

    assert.equal(result.businesses.length, 0);
    assert.equal(result.pagination.total, 0);
  });
});
