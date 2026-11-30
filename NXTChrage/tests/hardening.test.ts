import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.ARRIVAL_WINDOW_MINUTES = "60";
process.env.ENABLE_DEMO_SEED = "true";

const { app, cleanupExpiredSessions } = await import("../server/app.ts");
const { one, run } = await import("../server/db.ts");
const {
  hashPassword,
  evaluateMeterPlausibility,
  evaluateChargerCompatibility,
} = await import("../server/domain.ts");
const { getPaymentGateway, computeCommissionSplit } = await import(
  "../server/paymentProvider.ts"
);
const { getSolarForecastProvider } = await import("../server/solarService.ts");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const port = (server.address() as any).port;
after(() => server.close());

const pwd = "hardening-secure-password-123";

async function req(path: string, method = "GET", body?: any, cookie = "") {
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Voltghar": "1", cookie },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    data: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0] || "",
  };
}

async function verifyDemoUser(cookie: string, name: string, mobile: string, ref: string) {
  const otp = await req("/security/phone/send-otp", "POST", { mobile }, cookie);
  assert.equal(otp.status, 201);
  await req(
    "/security/phone/verify-otp",
    "POST",
    { challengeId: otp.data.challengeId, otp: otp.data.demoOtp },
    cookie,
  );
  await req(
    "/security/identity",
    "POST",
    { fullName: name, govIdType: "demo_aadhaar", demoReferenceInput: ref, consentAccepted: true },
    cookie,
  );
}

let driver = "",
  host = "",
  admin = "",
  chargerId = "",
  vehicleType2 = "",
  vehicleCcs2 = "";

test("auth hardening: email verification, login lockout, anti-enumeration reset, session revocation, and admin PIN", async () => {
  const drvRes = await req("/auth/register", "POST", {
    name: "Hardened Driver",
    email: "drv@hardening.test",
    password: pwd,
    role: "driver",
  });
  assert.equal(drvRes.status, 201);
  driver = drvRes.cookie;

  const hostRes = await req("/auth/register", "POST", {
    name: "Hardened Host",
    email: "host@hardening.test",
    password: pwd,
    role: "host",
  });
  assert.equal(hostRes.status, 201);
  host = hostRes.cookie;

  run(
    "INSERT INTO users(id,name,email,password,role,email_verified) VALUES(?,?,?,?,?,1)",
    "adm-hard-1",
    "Admin Hard",
    "admin@hardening.test",
    hashPassword(pwd),
    "admin",
  );

  // Admin optional step-up PIN enforcement
  process.env.ADMIN_STEPUP_PIN = "998877";
  assert.equal(
    (await req("/auth/login", "POST", { email: "admin@hardening.test", password: pwd })).status,
    403,
  );
  const admLogin = await req("/auth/login", "POST", {
    email: "admin@hardening.test",
    password: pwd,
    adminPin: "998877",
  });
  assert.equal(admLogin.status, 200);
  admin = admLogin.cookie;
  delete process.env.ADMIN_STEPUP_PIN;

  // Email verification challenge + code check
  const emailSend = await req("/auth/email/send-code", "POST", {}, driver);
  assert.equal(emailSend.status, 201);
  assert.equal(emailSend.data.isOfficialProductionProvider, false);
  const badEmail = await req(
    "/auth/email/verify",
    "POST",
    { challengeId: emailSend.data.challengeId, code: "000000" },
    driver,
  );
  assert.equal(badEmail.status, 403);
  const okEmail = await req(
    "/auth/email/verify",
    "POST",
    { challengeId: emailSend.data.challengeId, code: emailSend.data.demoCode },
    driver,
  );
  assert.equal(okEmail.status, 200);
  assert.equal(okEmail.data.email_verified, true);

  // Anti-enumeration on forgot-password + login lockout after 5 wrong attempts
  const unknownForgot = await req("/auth/forgot-password", "POST", {
    email: "nobody-exists@hardening.test",
  });
  assert.equal(unknownForgot.status, 200);
  assert.equal(unknownForgot.data.demoResetToken, undefined);

  for (let i = 0; i < 5; i++) {
    assert.equal(
      (await req("/auth/login", "POST", { email: "drv@hardening.test", password: "wrong-password-123" })).status,
      401,
    );
  }
  const lockedLogin = await req("/auth/login", "POST", {
    email: "drv@hardening.test",
    password: pwd,
  });
  assert.equal(lockedLogin.status, 423);

  // Account recovery resets password, clears lockout, and revokes old sessions!
  const forgot = await req("/auth/forgot-password", "POST", {
    email: "drv@hardening.test",
  });
  assert.equal(forgot.status, 200);
  assert.ok(forgot.data.demoResetToken);

  const newPwd = "brand-new-strong-pass-456";
  const reset = await req("/auth/reset-password", "POST", {
    token: forgot.data.demoResetToken,
    newPassword: newPwd,
  });
  assert.equal(reset.status, 200);

  // Old driver cookie must now be rejected (session revoked on reset)
  assert.equal((await req("/auth/sessions", "GET", undefined, driver)).status, 401);

  // Multi-session listing, individual revocation, and logout-all
  const s1 = await req("/auth/login", "POST", { email: "drv@hardening.test", password: newPwd });
  const s2 = await req("/auth/login", "POST", { email: "drv@hardening.test", password: newPwd });
  assert.equal(s1.status, 200);
  assert.equal(s2.status, 200);
  driver = s2.cookie;

  const sessList = await req("/auth/sessions", "GET", undefined, driver);
  assert.equal(sessList.status, 200);
  assert.equal(sessList.data.length, 2);

  const otherSess = sessList.data.find((x: any) => !x.is_current);
  assert.equal((await req(`/auth/sessions/${otherSess.id}`, "DELETE", undefined, driver)).status, 200);
  assert.equal((await req("/auth/sessions", "GET", undefined, s1.cookie)).status, 401);

  // Logout all & re-login cleanly
  assert.equal((await req("/auth/logout-all", "POST", {}, driver)).status, 200);
  assert.equal((await req("/auth/sessions", "GET", undefined, driver)).status, 401);
  cleanupExpiredSessions();

  driver = (await req("/auth/login", "POST", { email: "drv@hardening.test", password: newPwd })).cookie;
});

test("vehicle compatibility, solar recommendation labels, unavailability calendar & active session safety", async () => {
  await verifyDemoUser(host, "Hardened Host", "9877770001", "DEMO-HH-10");
  await verifyDemoUser(driver, "Hardened Driver", "9877770002", "DEMO-HD-20");

  const ch = await req(
    "/host/chargers",
    "POST",
    {
      name: "Whitefield Solar Dock",
      area: "Whitefield",
      address: "101 ITPL Main Road",
      lat: 12.97,
      lng: 77.75,
      connector: "Type 2",
      kw: 7.4,
      price: 1000,
      solar: true,
      open_hour: 6,
      close_hour: 23,
      instructions: "Bay A2 near gate.",
      location_type: "dedicated_parking",
      checklist_no_living_access: true,
      checklist_visitor_suitable: true,
      checklist_permission_confirmed: true,
      checklist_instructions_accurate: true,
      checklist_electrical_safety: "satisfied",
      require_deposit: true,
      deposit_amount_paise: 20000,
    },
    host,
  );
  assert.equal(ch.status, 201);
  chargerId = ch.data.id;
  await req(`/admin/chargers/${chargerId}/review`, "POST", { status: "approved" }, admin);

  // Configure solar capacity + window
  assert.equal(
    (
      await req(
        `/host/chargers/${chargerId}/schedule`,
        "PUT",
        {
          open_hour: 6,
          close_hour: 23,
          maintenance_mode: false,
          solar: true,
          solar_capacity_kw: 5.0,
          solar_window_start: 9,
          solar_window_end: 16,
        },
        host,
      )
    ).status,
    200,
  );

  // Two vehicles: compatible Type 2 (3.3kW power-limited scooter) & incompatible CCS2
  vehicleType2 = (
    await req(
      "/vehicles",
      "POST",
      {
        registration_number: "KA03AB1111",
        manufacturer: "Ather",
        model: "450X",
        vehicle_type: "2W EV",
        connector: "Type 2",
        max_kw: 3.3,
      },
      driver,
    )
  ).data.id;
  vehicleCcs2 = (
    await req(
      "/vehicles",
      "POST",
      {
        registration_number: "KA03CD2222",
        manufacturer: "Hyundai",
        model: "Ioniq 5",
        vehicle_type: "SUV EV",
        connector: "CCS2",
        max_kw: 50,
      },
      driver,
    )
  ).data.id;

  // Unit compatibility check
  const incompat = evaluateChargerCompatibility(
    { connector: "Type 2", kw: 7.4 },
    { connector: "CCS2", max_kw: 50 },
  );
  assert.equal(incompat.compatible, false);

  // Recommendation endpoint returns transparent forecast & never claims 100% solar
  const rec = await req(
    `/chargers/recommend?priority=solar&vehicle_id=${vehicleType2}&lat=12.97&lng=77.75`,
    "GET",
    undefined,
    driver,
  );
  assert.equal(rec.status, 200);
  const firstRec = rec.data.recommendations[0];
  assert.equal(firstRec.solar_estimate.isActualMeasurement, false);
  assert.ok(firstRec.solar_estimate.estimatedSolarSharePct <= 85);
  assert.equal(firstRec.compatibility.code, "power_limited");

  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  // Incompatible vehicle booking rejected
  assert.equal(
    (
      await req(
        "/bookings",
        "POST",
        {
          charger_id: chargerId,
          vehicle_id: vehicleCcs2,
          start_at: tomorrow + "T10:00:00+05:30",
          end_at: tomorrow + "T12:00:00+05:30",
        },
        driver,
      )
    ).status,
    400,
  );

  // Pending booking + overlapping unavailability window cancels pending & notifies
  const pendingBk = await req(
    "/bookings",
    "POST",
    {
      charger_id: chargerId,
      vehicle_id: vehicleType2,
      start_at: tomorrow + "T10:00:00+05:30",
      end_at: tomorrow + "T12:00:00+05:30",
    },
    driver,
  );
  assert.equal(pendingBk.status, 201);

  const maintBlock = await req(
    `/host/chargers/${chargerId}/unavailability`,
    "POST",
    {
      start_at: tomorrow + "T09:30:00+05:30",
      end_at: tomorrow + "T13:00:00+05:30",
      kind: "maintenance",
      reason: "Breaker panel upgrade",
    },
    host,
  );
  assert.equal(maintBlock.status, 201);
  assert.equal(maintBlock.data.cancelledPending, 1);

  // New booking overlapping unavailable window rejected -> 409
  assert.equal(
    (
      await req(
        "/bookings",
        "POST",
        {
          charger_id: chargerId,
          vehicle_id: vehicleType2,
          start_at: tomorrow + "T10:00:00+05:30",
          end_at: tomorrow + "T12:00:00+05:30",
        },
        driver,
      )
    ).status,
    409,
  );
  assert.equal(
    (await req(`/host/chargers/${chargerId}/unavailability/${maintBlock.data.id}`, "DELETE", undefined, host)).status,
    200,
  );
});

test("payments, webhook verification, duplicate prevention, meter plausibility, billing adjustment, reviews & admin overview", async () => {
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const bk = await req(
    "/bookings",
    "POST",
    {
      charger_id: chargerId,
      vehicle_id: vehicleType2,
      start_at: tomorrow + "T15:00:00+05:30",
      end_at: tomorrow + "T17:00:00+05:30",
    },
    driver,
  );
  assert.equal(bk.status, 201);
  const bookingId = bk.data.id;
  await req(`/host/bookings/${bookingId}/decision`, "POST", { decision: "approve" }, host);

  // Payment order creation + idempotency + authoritative server calculation
  const orderRes = await req(
    "/payments/orders",
    "POST",
    { booking_id: bookingId, purpose: "charging_and_deposit", idempotency_key: "idem-hard-1" },
    driver,
  );
  assert.equal(orderRes.status, 201);
  const ordId = orderRes.data.order.id;

  const sameOrder = await req(
    "/payments/orders",
    "POST",
    { booking_id: bookingId, purpose: "charging_and_deposit", idempotency_key: "idem-hard-1" },
    driver,
  );
  assert.equal(sameOrder.data.order.id, ordId);

  // Reject bad signature -> 400
  assert.equal(
    (
      await req(
        "/payments/verify",
        "POST",
        {
          order_id: ordId,
          provider_payment_id: "pay_bad_sig",
          provider_signature: "0".repeat(64),
        },
        driver,
      )
    ).status,
    400,
  );

  // Valid signature succeeds & creates receipt + host settlement (7% fee)
  const payVerify = await req(
    "/payments/verify",
    "POST",
    {
      order_id: ordId,
      provider_payment_id: orderRes.data.demoCheckoutHelper.samplePaymentId,
      provider_signature: orderRes.data.demoCheckoutHelper.sampleSignature,
    },
    driver,
  );
  assert.equal(payVerify.status, 200);
  assert.equal(payVerify.data.order.status, "successful");

  // Duplicate verification is idempotent and does not double charge
  const dupVerify = await req(
    "/payments/verify",
    "POST",
    {
      order_id: ordId,
      provider_payment_id: orderRes.data.demoCheckoutHelper.samplePaymentId,
      provider_signature: orderRes.data.demoCheckoutHelper.sampleSignature,
    },
    driver,
  );
  assert.equal(dupVerify.status, 200);
  assert.equal(dupVerify.data.idempotent, true);

  // Webhook rejects invalid HMAC signature -> 401; accepts valid HMAC -> 200 idempotent
  const gw = getPaymentGateway();
  const webhookPayload = {
    event_id: "evt_demo_001",
    event: "payment.captured",
    provider_order_id: orderRes.data.order.provider_order_id,
  };
  const badWebhook = await fetch(`http://127.0.0.1:${port}/api/payments/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Voltghar": "1",
      "x-razorpay-signature": "f".repeat(64),
    },
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(badWebhook.status, 401);

  const validSig = gw.signDemoWebhook(JSON.stringify(webhookPayload));
  const okWebhook = await fetch(`http://127.0.0.1:${port}/api/payments/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Voltghar": "1",
      "x-razorpay-signature": validSig,
    },
    body: JSON.stringify(webhookPayload),
  });
  assert.equal(okWebhook.status, 200);

  // Start -> physically implausible closing meter reading gets flagged, locked, and adjusted cleanly
  run(
    "UPDATE bookings SET start_at=?,end_at=? WHERE id=?",
    new Date(Date.now() - 1800000).toISOString(),
    new Date(Date.now() + 3600000).toISOString(),
    bookingId,
  );
  const bi = await req(
    `/bookings/${bookingId}/inspections/before`,
    "POST",
    {
      charger_condition: "good",
      cable_condition: "good",
      connector_condition: "good",
      area_condition: "Bay clear",
      visible_damage: false,
      meter_reading: 100,
    },
    host,
  );
  await req(`/bookings/${bookingId}/inspections/${bi.data.id}/confirm`, "POST", { status: "confirmed" }, driver);
  const bkView = (await req("/bookings", "GET", undefined, driver)).data.find((x: any) => x.id === bookingId);
  await req(`/host/bookings/${bookingId}/start`, "POST", { code: bkView.access_code, reading: 100 }, host);

  // Closing reading +40 kWh on 3.3kW vehicle in 30m -> triggers high_energy_warning plausibility flag!
  assert.equal(
    (await req(`/host/bookings/${bookingId}/finish`, "POST", { reading: 140 }, host)).status,
    200,
  );
  const meterRow = one("SELECT * FROM meter_log WHERE booking_id=?", bookingId);
  assert.equal(meterRow.plausibility_flag, "high_energy_warning");
  assert.equal(meterRow.locked_finalized, 1);

  // Host cannot silently overwrite completed session -> 409
  assert.equal(
    (await req(`/host/bookings/${bookingId}/finish`, "POST", { reading: 102 }, host)).status,
    409,
  );

  // Authorized billing adjustment workflow
  const adjReq = await req(
    `/bookings/${bookingId}/billing-adjustment-request`,
    "POST",
    { adjusted_cost_paise: 1500, reason: "Meter typo corrected after site photograph check" },
    host,
  );
  assert.equal(adjReq.status, 201);
  assert.equal(
    (await req(`/admin/billing-adjustments/${adjReq.data.id}/review`, "POST", { status: "approved" }, admin)).status,
    200,
  );
  assert.equal(one("SELECT cost_paise FROM charging_sessions WHERE booking_id=?", bookingId).cost_paise, 1500);

  // Two-sided verified review + duplicate rejection
  const rev = await req(
    `/bookings/${bookingId}/reviews`,
    "POST",
    { category_1: 5, category_2: 5, category_3: 5, category_4: 5, overall_rating: 5, comment: "Great covered charging bay!" },
    driver,
  );
  assert.equal(rev.status, 201);
  assert.equal(
    (await req(`/bookings/${bookingId}/reviews`, "POST", { category_1: 4, category_2: 4, category_3: 4, category_4: 4, overall_rating: 4 }, driver)).status,
    409,
  );

  // Notification read-all + Admin overview & Demo seed + non-admin guard
  assert.equal((await req("/notifications/read-all", "PATCH", {}, driver)).status, 200);
  assert.equal((await req("/admin/overview", "GET", undefined, driver)).status, 403);
  const ov = await req("/admin/overview", "GET", undefined, admin);
  assert.equal(ov.status, 200);
  assert.ok(ov.data.demoPaymentTotalPaise > 0);
  assert.equal(ov.data.livePaymentTotalPaise, 0);

  assert.equal((await req("/admin/demo/seed", "POST", {}, admin)).status, 201);

  // One-click demo-login & demo quickstart generate Confirmed, Active Charging, Completed & Pending bookings
  const demoDrvLogin = await req("/auth/demo-login", "POST", { role: "driver" });
  assert.equal(demoDrvLogin.status, 200);
  const demoBookings = (await req("/bookings", "GET", undefined, demoDrvLogin.cookie)).data;
  const statuses = new Set(demoBookings.map((b: any) => b.status));
  assert.ok(statuses.has("confirmed"), "Expected confirmed demo booking");
  assert.ok(statuses.has("charging"), "Expected active charging demo booking");
  assert.ok(statuses.has("completed"), "Expected completed demo booking");
  assert.ok(statuses.has("pending_approval"), "Expected pending demo booking");

  // Demo bookings can immediately initiate checkout & raise a dispute
  const completedBk = demoBookings.find((b: any) => b.status === "completed");
  const demoOrder = await req(
    "/payments/orders",
    "POST",
    { booking_id: completedBk.id, purpose: "charging_and_deposit", idempotency_key: "idem-demo-ui-1" },
    demoDrvLogin.cookie,
  );
  assert.equal(demoOrder.status, 201);
  const demoDispute = await req(
    "/disputes",
    "POST",
    {
      booking_id: completedBk.id,
      category: "payment_issue",
      description: "Testing dispute creation directly on quickstart demo booking.",
      claimed_loss_paise: 2500,
      requested_resolution: "refund",
    },
    demoDrvLogin.cookie,
  );
  assert.equal(demoDispute.status, 201);
});
