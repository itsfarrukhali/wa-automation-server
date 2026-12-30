import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";

const frontend = process.env.SMOKE_FRONTEND_URL;
const backend = process.env.SMOKE_BACKEND_URL;
if (frontend !== "https://zario-staging-web-el8p.onrender.com" || backend !== "https://zario-staging-api-el8p.onrender.com") throw new Error("Only the confirmed isolated staging targets are permitted");
const prefix = `QA_ISO_${randomBytes(4).toString("hex")}`;
const phone = `0300${String(1000000 + Math.floor(Math.random() * 8999999))}`;
const actors = [
  { label: "A", email: process.env.SMOKE_EMAIL, password: process.env.SMOKE_PASSWORD, resources: {} },
  { label: "B", email: process.env.SMOKE_SECOND_EMAIL, password: process.env.SMOKE_SECOND_PASSWORD, resources: {} },
];
const checks = [];
const cleanup = [];
function pass(name) { checks.push(name); console.log(`PASS: ${name}`); }

async function call(actor, path, { method = "GET", body, statuses = [200], origin = backend } = {}) {
  const response = await fetch(`${origin}/api/v1${path}`, {
    method, signal: AbortSignal.timeout(45_000),
    headers: { "content-type": "application/json", ...(actor.token ? { Authorization: `Bearer ${actor.token}` } : {}), ...(actor.cookie && path.startsWith("/auth/") ? { Cookie: actor.cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  if (!statuses.includes(response.status)) throw new Error(`${actor.label} ${method} ${path}: HTTP ${response.status}; expected ${statuses.join("/")} (${json.message || "request failed"})`);
  return { data: json.data, cookie: (response.headers.get("set-cookie") || "").split(";", 1)[0] };
}

function futureSlot(business) {
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: business.timezone || "Asia/Karachi", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  for (let day = 1; day <= 14; day++) {
    for (const hour of [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6]) {
      const today = new Date();
      const value = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + day, hour));
      const parts = Object.fromEntries(formatter.formatToParts(value).map((part) => [part.type, part.value]));
      const hours = business.workingHours.find((entry) => entry.day === parts.weekday.toLowerCase().slice(0, 3));
      if (!hours?.isOpen) continue;
      const minutes = Number(parts.hour) * 60 + Number(parts.minute);
      const parse = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
      if (minutes >= parse(hours.openTime) && minutes + 30 <= parse(hours.closeTime)) return value.toISOString();
    }
  }
  throw new Error("No valid QA booking slot in the business working hours");
}

try {
  for (const actor of actors) {
    if (!actor.email || !actor.password) throw new Error(`Owner ${actor.label} credentials are missing`);
    const session = await call(actor, "/auth/login", { method: "POST", origin: frontend, body: { email: actor.email, password: actor.password } });
    actor.token = session.data.accessToken; actor.cookie = session.cookie;
    actor.user = session.data.user;
    assert.equal(actor.user.role, "owner"); assert.equal(actor.user.isEmailVerified, true);
    actor.business = (await call(actor, "/business/me")).data.business;
  }
  assert.notEqual(actors[0].user.id, actors[1].user.id);
  assert.notEqual(actors[0].business._id, actors[1].business._id);
  pass("separate verified owners resolve to distinct businesses");

  const second = actors[1];
  if (second.business.onboardingStep < 4) {
    if (second.business.onboardingStep < 2) await call(second, "/business/onboarding/step-2", { method: "PATCH", body: { city: "Lahore", area: "QA area", address: "QA isolation test address" } });
    if (second.business.onboardingStep < 3) await call(second, "/business/onboarding/step-3", { method: "PATCH", body: { timezone: "Asia/Karachi", workingHours: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => ({ day, isOpen: true, openTime: "09:00", closeTime: "17:00" })) } });
    await call(second, "/business/onboarding/step-4", { method: "PATCH", body: { reminderTime: 24, followUpDays: 7, winbackDays: 30, reviewRequestEnabled: false } });
    pass("business B saves location, working hours and engagement without a WhatsApp account");
  }
  await call(second, "/business/onboarding/finish", { method: "POST", body: { deferWhatsApp: true } });
  const firstFinish = (await call(second, "/business/me")).data.business;
  await call(second, "/business/onboarding/finish", { method: "POST", body: { deferWhatsApp: true } });
  const repeatedFinish = (await call(second, "/business/me")).data.business;
  assert.equal(firstFinish.onboardingCompletedAt, repeatedFinish.onboardingCompletedAt);
  assert.equal(firstFinish.whatsappSetupDeferredAt, repeatedFinish.whatsappSetupDeferredAt);
  pass("business B completes workspace setup idempotently while WhatsApp remains deferred");
  for (const actor of actors) {
    actor.business = (await call(actor, "/business/me")).data.business;
    const status = (await call(actor, "/business/onboarding/status")).data;
    assert.equal(status.onboardingComplete, true);
    assert.equal(status.whatsappDeferred, true);
    assert.equal(status.steps.find((step) => step.step === 5).completed, false);
    assert.equal(status.whatsappConnected, false);
    const health = (await call(actor, "/business/whatsapp/status")).data;
    assert.equal(health.health, "not_configured"); assert.equal(health.credentialsStored, false);
    pass(`${actor.label} has no fabricated WhatsApp connection or stored credentials`);

    const customer = (await call(actor, "/customers", { method: "POST", statuses: [201], body: { name: `${prefix} ${actor.label}`, phone, whatsappOptIn: false, consentGiven: false, notes: "Synthetic tenant-isolation fixture; never message" } })).data.customer;
    actor.resources.customer = customer;
    const service = (await call(actor, "/services", { method: "POST", statuses: [201], body: { name: `${prefix} service ${actor.label}`, duration: 30, price: 100 } })).data.service;
    actor.resources.service = service;
    const booking = (await call(actor, "/bookings", { method: "POST", statuses: [201], body: { customerId: customer._id, serviceId: service._id, scheduledAt: futureSlot(actor.business), internalNotes: prefix } })).data.booking;
    actor.resources.booking = booking;
    pass(`${actor.label} can create its own customer/service/booking without WhatsApp`);
    await call(actor, `/messages/conversations/${customer._id}/notes`, { method: "POST", statuses: [201], body: { text: `${prefix} private note ${actor.label}` } });
    pass(`${actor.label} can record an internal note without an outbound message`);
    const campaigns = (await call(actor, "/campaigns?limit=100")).data.campaigns;
    if (campaigns.some((campaign) => !["cancelled", "completed", "failed"].includes(campaign.status))) {
      throw new Error(`${actor.label} already has a campaign using its plan slot; existing campaigns are not modified`);
    }
    const createdCampaign = (await call(actor, "/campaigns", { method: "POST", statuses: [201], body: { name: `${prefix} campaign ${actor.label}`, type: "promo", message: "QA isolation fixture - DO NOT SEND", whatsappTemplate: { templateName: "qa_isolation_unapproved_placeholder", language: "en" }, target: { type: "all" } } })).data.campaign;
    actor.resources.campaign = createdCampaign;
    assert.equal(createdCampaign.status, "draft");
    pass(`${actor.label} campaign fixture is a draft only; no send or scheduling is performed`);
  }
  assert.notEqual(actors[0].resources.customer._id, actors[1].resources.customer._id);
  pass("the same customer phone creates separate per-business records");

  for (let index = 0; index < 2; index++) {
    const actor = actors[index], other = actors[1 - index];
    for (const collection of ["customers", "services", "campaigns"]) {
      const result = (await call(actor, `/${collection}?search=${prefix}&limit=100`)).data[collection];
      assert.ok(result.some((item) => item._id === actor.resources[collection === "customers" ? "customer" : collection === "services" ? "service" : "campaign"]._id));
      assert.ok(!result.some((item) => item._id === other.resources[collection === "customers" ? "customer" : collection === "services" ? "service" : "campaign"]._id));
      pass(`${actor.label} ${collection} list excludes the other business fixture`);
    }
    const foreign = other.resources;
    for (const path of [
      `/customers/${foreign.customer._id}`, `/customers/${foreign.customer._id}/inbox-context`,
      `/messages/conversations/${foreign.customer._id}`, `/messages/conversations/${foreign.customer._id}/notes`,
      `/services/${foreign.service._id}`, `/bookings/${foreign.booking._id}`,
      `/campaigns/${foreign.campaign._id}`, `/campaigns/${foreign.campaign._id}/report`, `/campaigns/${foreign.campaign._id}/outcomes`,
    ]) {
      await call(actor, path, { statuses: [404] }); pass(`${actor.label} cannot read foreign ${path.split("/")[1]} data`);
    }
    for (const [path, method, body] of [
      [`/customers/${foreign.customer._id}`, "PATCH", { name: "Forbidden foreign edit" }],
      [`/services/${foreign.service._id}`, "PATCH", { price: 999 }],
      [`/bookings/${foreign.booking._id}/status`, "PATCH", { status: "cancelled", reason: "other" }],
      [`/bookings/${foreign.booking._id}/payments`, "POST", { amount: 1, method: "cash" }],
      [`/bookings/${foreign.booking._id}/refunds`, "POST", { amount: 1, method: "cash", reason: "Forbidden QA edit", requestId: randomUUID() }],
      [`/messages/conversations/${foreign.customer._id}/notes`, "POST", { text: "Forbidden foreign note" }],
      [`/campaigns/${foreign.campaign._id}/cost`, "PATCH", { amount: 1 }],
      [`/campaigns/${foreign.campaign._id}/launch`, "POST", { dryRun: true, sendMode: "text" }],
    ]) {
      await call(actor, path, { method, body, statuses: [404] }); pass(`${actor.label} cannot mutate foreign ${path.split("/")[1]} data`);
    }
    await call(actor, "/bookings", { method: "POST", body: { customerId: foreign.customer._id, serviceId: actor.resources.service._id, scheduledAt: futureSlot(actor.business) }, statuses: [404] });
    await call(actor, "/bookings", { method: "POST", body: { customerId: actor.resources.customer._id, serviceId: foreign.service._id, scheduledAt: futureSlot(actor.business) }, statuses: [404] });
    pass(`${actor.label} cannot mix another tenant's customer/service into a booking`);
    assert.deepEqual((await call(actor, `/bookings?customerId=${foreign.customer._id}&limit=100`)).data.bookings, []);
    pass(`${actor.label} foreign customer booking filter returns no records`);
  }
  for (const actor of actors) {
    const r = actor.resources;
    assert.equal((await call(actor, `/customers/${r.customer._id}`)).data.customer.name, `${prefix} ${actor.label}`);
    assert.equal((await call(actor, `/services/${r.service._id}`)).data.service.price, 100);
    const booking = (await call(actor, `/bookings/${r.booking._id}`)).data.booking;
    assert.equal(booking.status, "pending"); assert.equal(booking.amountPaid, 0);
    const campaign = (await call(actor, `/campaigns/${r.campaign._id}`)).data;
    assert.equal(campaign.status, "draft"); assert.equal(campaign.costRecord?.amount ?? null, null);
    const notes = (await call(actor, `/messages/conversations/${r.customer._id}/notes`)).data.notes;
    assert.equal(notes.length, 1); assert.equal(notes[0].text, `${prefix} private note ${actor.label}`);
    pass(`${actor.label} owned records and private notes are unchanged after foreign edit attempts`);
  }
} catch (error) {
  console.error(`Isolation smoke failed: ${error.message}`); process.exitCode = 1;
} finally {
  for (const actor of actors) {
    if (!actor.token) continue;
    const r = actor.resources;
    for (const [kind, id] of [["campaign", r.campaign?._id], ["booking", r.booking?._id], ["customer", r.customer?._id], ["service", r.service?._id]]) {
      if (!id) continue;
      try {
        if (kind === "campaign") await call(actor, `/campaigns/${id}/cancel`, { method: "POST", body: { reason: "QA tenant isolation cleanup - never sent" } });
        if (kind === "booking") { await call(actor, `/bookings/${id}/status`, { method: "PATCH", body: { status: "cancelled", reason: "other" } }); await call(actor, `/bookings/${id}`, { method: "DELETE" }); }
        if (kind === "customer") await call(actor, `/customers/${id}`, { method: "DELETE" });
        if (kind === "service") await call(actor, `/services/${id}`, { method: "DELETE" });
        cleanup.push(`${actor.label}:${kind}`);
      } catch (error) { console.error(`Cleanup failed for ${actor.label} ${kind}: ${error.message}`); process.exitCode = 1; }
    }
    try { await call(actor, "/auth/logout", { method: "POST", origin: frontend }); }
    catch { console.error(`Session cleanup failed for ${actor.label}`); process.exitCode = 1; }
  }
  const report = { checkedAt: new Date().toISOString(), prefix, checks, passed: checks.length, cleanup, success: !process.exitCode, businesses: actors.map((actor) => ({ label: actor.label, id: actor.business?._id, resources: Object.fromEntries(Object.entries(actor.resources).map(([kind, value]) => [kind, value._id])) })) };
  const directory = new URL("../node_modules/.cache/", import.meta.url);
  await mkdir(directory, { recursive: true });
  await writeFile(new URL("staging-isolation-result.json", directory), JSON.stringify(report, null, 2));
  console.log(`${checks.length} onboarding/isolation checks passed; ${cleanup.length} owned QA fixtures cancelled/archived/deactivated.`);
}
