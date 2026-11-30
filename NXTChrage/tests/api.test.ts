import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_PATH = ":memory:";
process.env.ENABLE_SIMULATOR = "true";
process.env.ARRIVAL_WINDOW_MINUTES = "60";

const { app, expirePendingBookings } = await import("../server/app.ts");
const { run, one } = await import("../server/db.ts");
const { hashPassword, calculateEnergy, validateWindow } = await import(
  "../server/domain.ts"
);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const port = (server.address() as any).port;
after(() => server.close());

const password = "testing-a-secure-password";

async function req(path: string, method = "GET", body?: any, cookie = "") {
  const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Voltghar": "1", cookie },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return {
    status: response.status,
    data: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0] || "",
  };
}

async function verifyUserViaDemoFlow(
  cookie: string,
  fullName: string,
  mobile: string,
  demoReferenceInput = "DEMO-IND-1001",
) {
  const otpRes = await req(
    "/security/phone/send-otp",
    "POST",
    { mobile },
    cookie,
  );
  assert.equal(otpRes.status, 201);
  const verifyOtp = await req(
    "/security/phone/verify-otp",
    "POST",
    { challengeId: otpRes.data.challengeId, otp: otpRes.data.demoOtp },
    cookie,
  );
  assert.equal(verifyOtp.status, 200);

  const idRes = await req(
    "/security/identity",
    "POST",
    {
      fullName,
      govIdType: "demo_aadhaar",
      demoReferenceInput,
      consentAccepted: true,
    },
    cookie,
  );
  assert.equal(idRes.status, 200);
  return idRes.data.identity;
}

let driver = "",
  driverId = "",
  other = "",
  otherId = "",
  host = "",
  hostId = "",
  admin = "",
  charger = "",
  vehicle = "",
  booking = "";

const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const start = tomorrow + "T10:00:00+05:30",
  end = tomorrow + "T12:00:00+05:30";
const altStart = tomorrow + "T14:00:00+05:30",
  altEnd = tomorrow + "T16:00:00+05:30";

test("registration creates accounts and never permits administrator self-registration", async () => {
  let r = await req("/auth/register", "POST", {
    name: "Driver One",
    email: "driver@test.com",
    password,
    role: "driver",
  });
  assert.equal(r.status, 201);
  driver = r.cookie;
  driverId = r.data.user.id;

  r = await req("/auth/register", "POST", {
    name: "Driver Two",
    email: "other@test.com",
    password,
    role: "driver",
  });
  assert.equal(r.status, 201);
  other = r.cookie;
  otherId = r.data.user.id;

  r = await req("/auth/register", "POST", {
    name: "Host One",
    email: "host@test.com",
    password,
    role: "host",
  });
  assert.equal(r.status, 201);
  host = r.cookie;
  hostId = r.data.user.id;

  assert.equal(
    (
      await req("/auth/register", "POST", {
        name: "Evil Admin",
        email: "admin@bad.com",
        password,
        role: "admin",
      })
    ).status,
    400,
  );

  run(
    "INSERT INTO users(id,name,email,password,role) VALUES(?,?,?,?,?)",
    "admin",
    "Admin",
    "admin@test.com",
    hashPassword(password),
    "admin",
  );
  admin = (
    await req("/auth/login", "POST", { email: "admin@test.com", password })
  ).cookie;
});

test("unauthenticated and driver accounts cannot access host, admin, or another user's verification records", async () => {
  assert.equal((await req("/host/chargers")).status, 401);
  assert.equal(
    (await req("/admin/chargers", "GET", undefined, driver)).status,
    403,
  );
  assert.equal(
    (await req("/host/chargers", "GET", undefined, driver)).status,
    403,
  );
  // Unauthorized access to verification records
  assert.equal(
    (
      await req(
        `/security/verifications/${driverId}`,
        "GET",
        undefined,
        other,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await req(
        `/security/verifications/${driverId}`,
        "GET",
        undefined,
        driver,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await req(
        `/security/verifications/${driverId}`,
        "GET",
        undefined,
        admin,
      )
    ).status,
    200,
  );
});

test("identity verification blocks real 12-digit Aadhaar numbers and enforces checklist & host KYC before admin listing approval", async () => {
  // Verify mobile for host first
  const hostOtp = await req(
    "/security/phone/send-otp",
    "POST",
    { mobile: "9876543210" },
    host,
  );
  await req(
    "/security/phone/verify-otp",
    "POST",
    { challengeId: hostOtp.data.challengeId, otp: hostOtp.data.demoOtp },
    host,
  );

  // Real 12-digit Aadhaar rejected in demo mode
  const badAadhaar = await req(
    "/security/identity",
    "POST",
    {
      fullName: "Host One",
      govIdType: "demo_aadhaar",
      demoReferenceInput: "123456789012",
      consentAccepted: true,
    },
    host,
  );
  assert.equal(badAadhaar.status, 400);

  // Missing safety checklist rejected
  const missingChecklist = await req(
    "/host/chargers",
    "POST",
    {
      name: "Garden Charger",
      area: "Test Neighborhood",
      address: "Private house 123, test road",
      lat: 12.971234,
      lng: 77.641234,
      connector: "Type 2",
      kw: 7.4,
      price: 900,
      solar: true,
      open_hour: 6,
      close_hour: 23,
      instructions: "Private gate instructions",
      location_type: "dedicated_parking",
      checklist_no_living_access: false,
      checklist_visitor_suitable: true,
      checklist_permission_confirmed: true,
      checklist_instructions_accurate: true,
      checklist_electrical_safety: "satisfied",
    },
    host,
  );
  assert.equal(missingChecklist.status, 400);

  // Submit valid charger with checklist BEFORE host identity verified
  const r = await req(
    "/host/chargers",
    "POST",
    {
      name: "Garden Charger",
      area: "Test Neighborhood",
      address: "Private house 123, test road",
      lat: 12.971234,
      lng: 77.641234,
      connector: "Type 2",
      kw: 7.4,
      price: 900,
      solar: true,
      open_hour: 6,
      close_hour: 23,
      instructions: "Private gate instructions",
      location_type: "separate_garage",
      checklist_no_living_access: true,
      checklist_visitor_suitable: true,
      checklist_permission_confirmed: true,
      checklist_instructions_accurate: true,
      checklist_electrical_safety: "satisfied",
    },
    host,
  );
  assert.equal(r.status, 201);
  charger = r.data.id;

  // Admin cannot approve while host identity is still unverified
  const blockedApprove = await req(
    `/admin/chargers/${charger}/review`,
    "POST",
    { status: "approved" },
    admin,
  );
  assert.equal(blockedApprove.status, 409);

  // Host completes synthetic KYC
  const hostIdentity = await verifyUserViaDemoFlow(
    host,
    "Host One",
    "9876543210",
    "DEMO-HOST-1001",
  );
  assert.equal(hostIdentity.status, "verified");

  // Public discovery hides pending listing
  assert.equal((await req("/chargers")).data.length, 0);

  // Admin approves verified host's charger
  assert.equal(
    (
      await req(
        `/admin/chargers/${charger}/review`,
        "POST",
        { status: "approved" },
        admin,
      )
    ).status,
    200,
  );

  // Public discovery shows approximate coords and hides exact address/instructions
  const publicCharger = (await req("/chargers")).data[0];
  assert.equal(publicCharger.address, undefined);
  assert.equal(publicCharger.instructions, undefined);
  assert.equal(publicCharger.lat, 12.97);
  assert.equal(publicCharger.host_verified, 1);
});

test("vehicles validate Indian registration formats, support manual exceptions, and enforce strict ownership", async () => {
  // Invalid plate without manual exception fails
  const badPlate = await req(
    "/vehicles",
    "POST",
    {
      registration_number: "INVALID-123",
      manufacturer: "Tata Motors",
      model: "Nexon EV",
      vehicle_type: "SUV EV",
      connector: "Type 2",
      max_kw: 7.2,
    },
    driver,
  );
  assert.equal(badPlate.status, 400);

  // Manual review exception creates pending_verification vehicle
  const manualRes = await req(
    "/vehicles",
    "POST",
    {
      registration_number: "TR-26-TEMP-99",
      manufacturer: "MG Motor",
      model: "ZS EV",
      vehicle_type: "SUV EV",
      connector: "Type 2",
      max_kw: 7.4,
      manual_review_exception: true,
      exception_reason: "Newly delivered vehicle with temporary registration",
    },
    driver,
  );
  assert.equal(manualRes.status, 201);
  assert.equal(manualRes.data.verification_status, "pending_verification");
  assert.equal(manualRes.data.is_gov_verified, 0);

  // Valid Indian plate passes format check (still is_gov_verified = 0!)
  const r = await req(
    "/vehicles",
    "POST",
    {
      registration_number: "MH12AB1234",
      manufacturer: "Tata Motors",
      model: "Nexon EV",
      vehicle_type: "SUV EV",
      connector: "Type 2",
      max_kw: 7.2,
    },
    driver,
  );
  assert.equal(r.status, 201);
  assert.equal(r.data.registration_number, "MH 12 AB 1234");
  assert.equal(r.data.verification_status, "verified");
  assert.equal(r.data.is_gov_verified, 0);
  vehicle = r.data.id;

  // Another user cannot view driver's vehicle
  assert.equal(
    (await req("/vehicles", "GET", undefined, other)).data.length,
    0,
  );
  assert.equal(
    (await req(`/vehicles/${vehicle}`, "GET", undefined, other)).status,
    403,
  );
});

test("unverified EV owner booking is rejected while verified owner creates pending_approval request", async () => {
  // Unverified driver tries to book -> 403
  const unverifiedAttempt = await req(
    "/bookings",
    "POST",
    {
      charger_id: charger,
      vehicle_id: vehicle,
      start_at: start,
      end_at: end,
    },
    driver,
  );
  assert.equal(unverifiedAttempt.status, 403);

  // Verify driver identity & mobile via Demo KYC
  const drvIdentity = await verifyUserViaDemoFlow(
    driver,
    "Driver One",
    "9811111111",
    "DEMO-DRV-1001",
  );
  assert.equal(drvIdentity.status, "verified");

  // Other verified user still cannot use driver's vehicle
  await verifyUserViaDemoFlow(other, "Driver Two", "9822222222", "DEMO-OTH-2002");
  assert.equal(
    (
      await req(
        "/bookings",
        "POST",
        {
          charger_id: charger,
          vehicle_id: vehicle,
          start_at: start,
          end_at: end,
        },
        other,
      )
    ).status,
    400,
  );
});

test("simultaneous booking requests allow only one conflicting pending_approval reservation", async () => {
  const results = await Promise.all([
    req(
      "/bookings",
      "POST",
      {
        charger_id: charger,
        vehicle_id: vehicle,
        start_at: start,
        end_at: end,
      },
      driver,
    ),
    req(
      "/bookings",
      "POST",
      {
        charger_id: charger,
        vehicle_id: vehicle,
        start_at: start,
        end_at: end,
      },
      driver,
    ),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const created = results.find((r) => r.status === 201)!;
  assert.equal(created.data.status, "pending_approval");
  booking = created.data.id;
});

test("address stays hidden before approval, before arrival window, and plaintext arrival code is never stored in DB", async () => {
  // Before approval: exact address and code are null
  let b = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === booking,
  );
  assert.equal(b.status, "pending_approval");
  assert.equal(b.address, null);
  assert.equal(b.instructions, null);
  assert.equal(b.access_code, null);
  assert.equal(b.address_privacy_state, "hidden_pending_approval");

  // Unauthorized user (driver or admin) cannot approve booking
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/decision`,
        "POST",
        { decision: "approve" },
        driver,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/decision`,
        "POST",
        { decision: "approve" },
        admin,
      )
    ).status,
    403,
  );

  // Homeowner approves booking
  const approveRes = await req(
    `/host/bookings/${booking}/decision`,
    "POST",
    { decision: "approve" },
    host,
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.status, "confirmed");

  // Check SQLite row directly: plaintext access_code MUST be empty string!
  const dbRow = one(
    "SELECT access_code, access_hash, code_nonce FROM bookings WHERE id=?",
    booking,
  );
  assert.equal(dbRow.access_code, "");
  assert.ok(dbRow.code_nonce);
  assert.ok(dbRow.access_hash.length === 64);

  // Confirmed, but tomorrow is outside 60-minute arrival window -> address & code remain hidden!
  b = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === booking,
  );
  assert.equal(b.status, "confirmed");
  assert.equal(b.address, null);
  assert.equal(b.access_code, null);
  assert.equal(b.address_privacy_state, "hidden_until_window");

  // Host view exposes verified driver & EV details, never arrival code or hash
  const hb = (await req("/host/bookings", "GET", undefined, host)).data.find(
    (x: any) => x.id === booking,
  );
  assert.equal(hb.access_code, undefined);
  assert.equal(hb.access_hash, undefined);
  assert.equal(hb.driver_identity_status, "verified");
  assert.equal(hb.registration_number, "MH 12 AB 1234");

  // Move booking into active arrival window (start in 10 minutes) -> address & code unlock!
  run(
    "UPDATE bookings SET start_at=?,end_at=? WHERE id=?",
    new Date(Date.now() + 10 * 60000).toISOString(),
    new Date(Date.now() + 70 * 60000).toISOString(),
    booking,
  );
  b = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === booking,
  );
  assert.equal(b.address, "Private house 123, test road");
  assert.equal(b.instructions, "Private gate instructions");
  assert.match(b.access_code, /^\d{6}$/);
  assert.equal(b.address_privacy_state, "unlocked");

  // Non-owner cannot view booking
  assert.equal(
    (await req("/bookings", "GET", undefined, other)).data.length,
    0,
  );
  assert.equal(
    (await req(`/bookings/${booking}/cancel`, "POST", {}, other)).status,
    403,
  );
});

test("rejected and automatically expired pending requests release slots and keep address private", async () => {
  // Reject flow
  const req1 = await req(
    "/bookings",
    "POST",
    {
      charger_id: charger,
      vehicle_id: vehicle,
      start_at: altStart,
      end_at: altEnd,
    },
    driver,
  );
  assert.equal(req1.status, 201);
  const b1 = req1.data.id;

  const rej = await req(
    `/host/bookings/${b1}/decision`,
    "POST",
    { decision: "reject", reason: "Driveway maintenance" },
    host,
  );
  assert.equal(rej.status, 200);
  const b1Row = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === b1,
  );
  assert.equal(b1Row.status, "rejected");
  assert.equal(b1Row.address, null);

  // Expiration flow: slot can be re-requested, force expires_at in the past, trigger expiry
  const req2 = await req(
    "/bookings",
    "POST",
    {
      charger_id: charger,
      vehicle_id: vehicle,
      start_at: altStart,
      end_at: altEnd,
    },
    driver,
  );
  assert.equal(req2.status, 201);
  const b2 = req2.data.id;

  run(
    "UPDATE bookings SET expires_at=? WHERE id=?",
    new Date(Date.now() - 5000).toISOString(),
    b2,
  );
  expirePendingBookings();

  const b2Row = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === b2,
  );
  assert.equal(b2Row.status, "expired");
  assert.equal(b2Row.address, null);

  // Slot is now free again!
  const req3 = await req(
    "/bookings",
    "POST",
    {
      charger_id: charger,
      vehicle_id: vehicle,
      start_at: altStart,
      end_at: altEnd,
    },
    driver,
  );
  assert.equal(req3.status, 201);
  // Cancel req3 so alt slot is clean
  assert.equal(
    (await req(`/bookings/${req3.data.id}/cancel`, "POST", {}, driver)).status,
    200,
  );
});

test("arrival code lockout, safe regeneration, window enforcement, replay prevention, and billing", async () => {
  // Driver cannot check in
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: "000000", reading: 100 },
        driver,
      )
    ).status,
    403,
  );

  // Outside active booking start_at and missing before-inspection -> 409
  let b = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === booking,
  );
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    409,
  );

  // Move booking into active window (started 1s ago)
  run(
    "UPDATE bookings SET start_at=?,end_at=? WHERE id=?",
    new Date(Date.now() - 1000).toISOString(),
    new Date(Date.now() + 3600000).toISOString(),
    booking,
  );

  // Charging cannot start before before-charging inspection + driver confirmation (409)
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    409,
  );

  // Host submits before-charging inspection; driver confirms it
  const beforeInsp = await req(
    `/bookings/${booking}/inspections/before`,
    "POST",
    {
      charger_condition: "good",
      cable_condition: "excellent",
      connector_condition: "good",
      area_condition: "Clean sheltered porch",
      visible_damage: false,
      meter_reading: 100,
      notes: "All seals intact before session.",
    },
    host,
  );
  assert.equal(beforeInsp.status, 201);

  // Still blocked until driver confirms the inspection
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    409,
  );

  const driverConf = await req(
    `/bookings/${booking}/inspections/${beforeInsp.data.id}/confirm`,
    "POST",
    { status: "confirmed", note: "Checked charger and cable in person." },
    driver,
  );
  assert.equal(driverConf.status, 201);

  const wrongCode = b.access_code === "111111" ? "222222" : "111111";
  // 4 failed attempts -> 403
  for (let i = 0; i < 4; i++) {
    const fail = await req(
      `/host/bookings/${booking}/start`,
      "POST",
      { code: wrongCode, reading: 100 },
      host,
    );
    assert.equal(fail.status, 403);
  }
  // 5th failed attempt locks code -> 423
  const lockAttempt = await req(
    `/host/bookings/${booking}/start`,
    "POST",
    { code: wrongCode, reading: 100 },
    host,
  );
  assert.equal(lockAttempt.status, 423);

  // Even the old valid code cannot bypass lock
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    423,
  );

  // Safe regeneration rotates code and resets lock
  const regen = await req(
    `/bookings/${booking}/regenerate-code`,
    "POST",
    {},
    driver,
  );
  assert.equal(regen.status, 200);
  const oldCode = b.access_code;
  b = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === booking,
  );
  assert.match(b.access_code, /^\d{6}$/);

  // Old code rejected if different
  if (oldCode !== b.access_code) {
    assert.equal(
      (
        await req(
          `/host/bookings/${booking}/start`,
          "POST",
          { code: oldCode, reading: 100 },
          host,
        )
      ).status,
      403,
    );
  }

  // Valid new code succeeds
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    200,
  );

  // Replay attempt fails
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/start`,
        "POST",
        { code: b.access_code, reading: 100 },
        host,
      )
    ).status,
    409,
  );

  // Closing reading validation & billing
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/finish`,
        "POST",
        { reading: 99 },
        host,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await req(
        `/host/bookings/${booking}/finish`,
        "POST",
        { reading: 103.6 },
        host,
      )
    ).status,
    200,
  );

  // After completion: exact address access removed!
  const completed = (await req("/bookings", "GET", undefined, driver)).data.find(
    (row: any) => row.id === booking,
  );
  assert.equal(completed.status, "completed");
  assert.equal(completed.address, null);
  assert.equal(completed.access_code, null);
  assert.ok(completed.cost_paise >= 3240 && completed.cost_paise < 3250);

  const impact = (await req("/impact", "GET", undefined, driver)).data;
  assert.ok(Math.abs(impact.metered_kwh - 3.6) < 0.001);
});

test("cancellation frees slot, revokes address & arrival code, and cannot be repeated", async () => {
  const reqRes = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: start, end_at: end },
    driver,
  );
  assert.equal(reqRes.status, 201);
  const bkId = reqRes.data.id;
  await req(
    `/host/bookings/${bkId}/decision`,
    "POST",
    { decision: "approve" },
    host,
  );

  assert.equal(
    (await req(`/bookings/${bkId}/cancel`, "POST", {}, driver)).status,
    200,
  );
  assert.equal(
    (await req(`/bookings/${bkId}/cancel`, "POST", {}, driver)).status,
    409,
  );

  const cancelledRow = (
    await req("/bookings", "GET", undefined, driver)
  ).data.find((x: any) => x.id === bkId);
  assert.equal(cancelledRow.status, "cancelled");
  assert.equal(cancelledRow.address, null);
  assert.equal(cancelledRow.access_code, null);
});

test("report and block users prevent new bookings and cancel unsafe upcoming bookings", async () => {
  // Driver creates pending request
  const r = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: start, end_at: end },
    driver,
  );
  assert.equal(r.status, 201);
  const unsafeBookingId = r.data.id;

  // Driver reports concern & chooses to cancel unsafe upcoming booking
  const rep = await req(
    "/security/reports",
    "POST",
    {
      category: "unsafe_facility",
      description: "Observed exposed wiring near the parking bay during visit check.",
      booking_id: unsafeBookingId,
      cancel_unsafe_booking: true,
    },
    driver,
  );
  assert.equal(rep.status, 201);

  const afterCancel = (
    await req("/bookings", "GET", undefined, driver)
  ).data.find((x: any) => x.id === unsafeBookingId);
  assert.equal(afterCancel.status, "cancelled");

  // Host blocks driver
  const blk = await req(
    "/security/blocks",
    "POST",
    { blocked_user_id: driverId, reason: "Policy violation" },
    host,
  );
  assert.equal(blk.status, 201);

  // Blocked driver cannot submit a new booking request to host
  const blockedAttempt = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: start, end_at: end },
    driver,
  );
  assert.equal(blockedAttempt.status, 403);

  // Trust & Safety dashboard reflects report and block
  const hostSec = (await req("/security/dashboard", "GET", undefined, host)).data;
  assert.equal(hostSec.blockedUsers.length, 1);

  // Admin can resolve safety report
  const adminReports = (await req("/admin/reports", "GET", undefined, admin)).data;
  assert.ok(adminReports.length >= 1);
  assert.equal(
    (
      await req(
        `/admin/reports/${rep.data.id}/resolve`,
        "POST",
        { status: "resolved", resolution_note: "Host instructed to fix wiring" },
        admin,
      )
    ).status,
    200,
  );

  // Host unblocks driver -> booking allowed again
  assert.equal(
    (await req(`/security/blocks/${driverId}`, "DELETE", undefined, host))
      .status,
    200,
  );
  assert.equal(
    (
      await req(
        "/bookings",
        "POST",
        { charger_id: charger, vehicle_id: vehicle, start_at: start, end_at: end },
        driver,
      )
    ).status,
    201,
  );
});

test("schedule respects IST opening hours and duration bounds", () => {
  assert.throws(() =>
    validateWindow(
      tomorrow + "T04:00:00+05:30",
      tomorrow + "T05:00:00+05:30",
      6,
      23,
    ),
  );
  assert.throws(() =>
    validateWindow(start, tomorrow + "T10:10:00+05:30", 6, 23),
  );
  assert.doesNotThrow(() => validateWindow(start, end, 6, 23));
});

test("energy is capped at booking end and never negative", () => {
  assert.equal(
    calculateEnergy(
      "2026-01-01T10:00:00Z",
      "2026-01-01T11:00:00Z",
      7,
      Date.parse("2026-01-01T12:00:00Z"),
    ),
    7,
  );
  assert.equal(
    calculateEnergy(
      "2026-01-01T10:00:00Z",
      "2026-01-01T11:00:00Z",
      7,
      Date.parse("2026-01-01T09:00:00Z"),
    ),
    0,
  );
});

test("private evidence management validates magic bytes, size limits, strips JPEG EXIF metadata, and blocks unauthorized downloads", async () => {
  // Spoofed/plain text pretending to be JPEG -> 400
  const spoofed = await req(
    "/evidence",
    "POST",
    {
      category: "damage_photo",
      original_name: "fake.jpg",
      data_base64: Buffer.from("<html><script>alert(1)</script></html>").toString("base64"),
    },
    driver,
  );
  assert.equal(spoofed.status, 400);

  // Oversized payload (>2MB) -> 400
  const bigBuf = Buffer.alloc(2 * 1024 * 1024 + 512, 0);
  bigBuf[0] = 0xff;
  bigBuf[1] = 0xd8;
  bigBuf[2] = 0xff;
  bigBuf[3] = 0xe0;
  const tooBig = await req(
    "/evidence",
    "POST",
    {
      category: "damage_photo",
      original_name: "huge.jpg",
      data_base64: bigBuf.toString("base64"),
    },
    driver,
  );
  assert.equal(tooBig.status, 400);

  // Valid minimal JPEG with APP1 EXIF segment (should be stripped)
  const jpegWithExif = Buffer.from([
    0xff, 0xd8,
    0xff, 0xe1, 0x00, 0x0a, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xdb, 0x00, 0x04, 0x00, 0x01,
    0xff, 0xd9,
  ]);
  const validJpg = await req(
    "/evidence",
    "POST",
    {
      category: "damage_photo",
      original_name: "connector-photo.jpg",
      data_base64: jpegWithExif.toString("base64"),
      booking_id: booking,
    },
    driver,
  );
  assert.equal(validJpg.status, 201);
  assert.equal(validJpg.data.mime_type, "image/jpeg");
  assert.equal(validJpg.data.metadata_stripped, true);
  assert.match(validJpg.data.sha256, /^[a-f0-9]{64}$/);

  // PDF disallowed for photo categories -> 400
  const pdfBuf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF");
  const pdfAsPhoto = await req(
    "/evidence",
    "POST",
    {
      category: "before_photo",
      original_name: "doc.pdf",
      data_base64: pdfBuf.toString("base64"),
    },
    driver,
  );
  assert.equal(pdfAsPhoto.status, 400);

  // PDF allowed for supporting_document -> 201
  const validPdf = await req(
    "/evidence",
    "POST",
    {
      category: "supporting_document",
      original_name: "electrician-bill.pdf",
      data_base64: pdfBuf.toString("base64"),
      booking_id: booking,
    },
    host,
  );
  assert.equal(validPdf.status, 201);
  assert.equal(validPdf.data.mime_type, "application/pdf");

  // Unrelated user cannot download private evidence -> 403
  const unauthDl = await fetch(
    `http://127.0.0.1:${port}/api/evidence/${validJpg.data.id}/download`,
    { headers: { cookie: other } },
  );
  assert.equal(unauthDl.status, 403);

  // Booking participant can download with nosniff + no-store
  const authDl = await fetch(
    `http://127.0.0.1:${port}/api/evidence/${validJpg.data.id}/download`,
    { headers: { cookie: host } },
  );
  assert.equal(authDl.status, 200);
  assert.equal(authDl.headers.get("x-content-type-options"), "nosniff");
  assert.match(authDl.headers.get("cache-control") || "", /no-store/);
});

test("Damage Protection: before-damage block, immutable inspections, session monitor, after-inspection, deposits, disputes, appeals & safety suspension", async () => {
  // Enable refundable security deposit + update electrical safety record on charger
  const safetyRes = await req(
    `/host/chargers/${charger}/safety`,
    "PUT",
    {
      manufacturer: "ABB",
      model: "Terra AC W7",
      rated_power_kw: 7.4,
      connector_type: "Type 2",
      installation_location: "Covered residential car porch",
      professional_inspection_status: "verified_by_electrician",
      last_maintenance_date: "2026-10-15",
      safety_equipment_status: "Type-A 30mA RCBO + MCB + Surge Protector",
      earthing_status: "verified",
      emergency_contact: "+91 9876543210",
      installation_doc_ref: "ELEC-CERT-2026-88",
      require_deposit: true,
      deposit_amount_paise: 20000,
    },
    host,
  );
  assert.equal(safetyRes.status, 200);
  assert.equal(safetyRes.data.earthing_status, "verified");

  // Clean booking slot 1: test reporting existing damage on before-inspection blocks charging start
  const s1Start = tomorrow + "T07:00:00+05:30";
  const s1End = tomorrow + "T09:00:00+05:30";
  const bDmgReq = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: s1Start, end_at: s1End },
    driver,
  );
  assert.equal(bDmgReq.status, 201);
  const bDmgId = bDmgReq.data.id;
  await req(`/host/bookings/${bDmgId}/decision`, "POST", { decision: "approve" }, host);
  run(
    "UPDATE bookings SET start_at=?,end_at=? WHERE id=?",
    new Date(Date.now() - 1000).toISOString(),
    new Date(Date.now() + 3600000).toISOString(),
    bDmgId,
  );

  // Driver cannot submit before-inspection (host only) -> 403
  assert.equal(
    (
      await req(
        `/bookings/${bDmgId}/inspections/before`,
        "POST",
        {
          charger_condition: "good",
          cable_condition: "good",
          connector_condition: "good",
          area_condition: "clean",
          visible_damage: false,
          meter_reading: 200,
        },
        driver,
      )
    ).status,
    403,
  );

  const inspDmg = await req(
    `/bookings/${bDmgId}/inspections/before`,
    "POST",
    {
      charger_condition: "fair",
      cable_condition: "fair",
      connector_condition: "good",
      area_condition: "clean",
      visible_damage: true,
      meter_reading: 200,
      notes: "Minor outer scuff",
    },
    host,
  );
  assert.equal(inspDmg.status, 201);

  // Duplicate before-inspection cannot overwrite original -> 409
  assert.equal(
    (
      await req(
        `/bookings/${bDmgId}/inspections/before`,
        "POST",
        {
          charger_condition: "excellent",
          cable_condition: "excellent",
          connector_condition: "excellent",
          area_condition: "clean",
          visible_damage: false,
          meter_reading: 200,
        },
        host,
      )
    ).status,
    409,
  );

  // Driver notices existing damage & reports it -> start blocked (409)
  assert.equal(
    (
      await req(
        `/bookings/${bDmgId}/inspections/${inspDmg.data.id}/confirm`,
        "POST",
        { status: "damage_reported", note: "Latch clip looks cracked before plug-in" },
        driver,
      )
    ).status,
    201,
  );
  const bDmgView = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === bDmgId,
  );
  assert.equal(
    (
      await req(
        `/host/bookings/${bDmgId}/start`,
        "POST",
        { code: bDmgView.access_code, reading: 200 },
        host,
      )
    ).status,
    409,
  );
  await req(`/bookings/${bDmgId}/cancel`, "POST", {}, driver);

  // Booking slot 2: full end-to-end Damage Protection + Deposit + Dispute + Admin Decision flow
  const b2Req = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: s1Start, end_at: s1End },
    driver,
  );
  assert.equal(b2Req.status, 201);
  const b2Id = b2Req.data.id;

  // Driver collects simulated refundable deposit
  const depCollect = await req(
    `/bookings/${b2Id}/deposit/collect`,
    "POST",
    { deposit_amount_paise: 20000 },
    driver,
  );
  assert.equal(depCollect.status, 200);
  assert.equal(depCollect.data.status, "collected");
  assert.equal(depCollect.data.is_simulated, 1);

  await req(`/host/bookings/${b2Id}/decision`, "POST", { decision: "approve" }, host);
  run(
    "UPDATE bookings SET start_at=?,end_at=? WHERE id=?",
    new Date(Date.now() - 2000).toISOString(),
    new Date(Date.now() + 3600000).toISOString(),
    b2Id,
  );

  const b2Before = await req(
    `/bookings/${b2Id}/inspections/before`,
    "POST",
    {
      charger_condition: "excellent",
      cable_condition: "excellent",
      connector_condition: "excellent",
      area_condition: "Dry covered carport",
      visible_damage: false,
      meter_reading: 300,
    },
    host,
  );
  assert.equal(b2Before.status, 201);
  assert.equal(
    (
      await req(
        `/bookings/${b2Id}/inspections/${b2Before.data.id}/confirm`,
        "POST",
        { status: "confirmed" },
        driver,
      )
    ).status,
    201,
  );

  const b2Row = (await req("/bookings", "GET", undefined, driver)).data.find(
    (x: any) => x.id === b2Id,
  );
  assert.equal(
    (
      await req(
        `/host/bookings/${b2Id}/start`,
        "POST",
        { code: b2Row.access_code, reading: 300 },
        host,
      )
    ).status,
    200,
  );

  // Session monitor reflects Host-entered meter readings and OCPP planned gateway
  const monitor = await req(`/bookings/${b2Id}/session-monitor`, "GET", undefined, driver);
  assert.equal(monitor.status, 200);
  assert.equal(monitor.data.measurement_label, "Host-entered meter readings.");
  assert.equal(monitor.data.is_hardware_metered, false);
  assert.equal(monitor.data.ocpp.hardwareConnected, false);
  assert.equal(monitor.data.ocpp.protocolVersion, "OCPP 2.0.1 (Planned)");

  // After-inspection rejects newly_observed_damage without photo evidence -> 400
  assert.equal(
    (
      await req(
        `/bookings/${b2Id}/inspections/after`,
        "POST",
        {
          charger_condition: "good",
          cable_condition: "damaged",
          connector_condition: "good",
          area_condition: "clean",
          newly_observed_damage: true,
          meter_reading: 305,
          evidence_ids: [],
        },
        host,
      )
    ).status,
    400,
  );

  // Invalid closing meter reading (< opening) -> 400
  const jpgBuf = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ]);
  const afterPhoto = await req(
    "/evidence",
    "POST",
    {
      category: "damage_photo",
      original_name: "cable-scuff.jpg",
      data_base64: jpgBuf.toString("base64"),
      booking_id: b2Id,
    },
    host,
  );
  assert.equal(afterPhoto.status, 201);

  assert.equal(
    (
      await req(
        `/bookings/${b2Id}/inspections/after`,
        "POST",
        {
          charger_condition: "good",
          cable_condition: "damaged",
          connector_condition: "good",
          area_condition: "clean",
          newly_observed_damage: true,
          meter_reading: 250,
          evidence_ids: [afterPhoto.data.id],
        },
        host,
      )
    ).status,
    400,
  );

  // Valid after-inspection finishes session, bills energy, and places deposit under_dispute
  const afterOk = await req(
    `/bookings/${b2Id}/inspections/after`,
    "POST",
    {
      charger_condition: "good",
      cable_condition: "damaged",
      connector_condition: "good",
      area_condition: "clean",
      newly_observed_damage: true,
      meter_reading: 305,
      notes: "Outer cable jacket nicked near plug",
      evidence_ids: [afterPhoto.data.id],
    },
    host,
  );
  assert.equal(afterOk.status, 201);
  assert.equal(afterOk.data.energy_kwh, 5);
  assert.equal(afterOk.data.cost_paise, 4500);

  // Duplicate after-inspection blocked -> 409
  assert.equal(
    (
      await req(
        `/bookings/${b2Id}/inspections/after`,
        "POST",
        {
          charger_condition: "good",
          cable_condition: "good",
          connector_condition: "good",
          area_condition: "clean",
          newly_observed_damage: false,
          meter_reading: 305,
        },
        host,
      )
    ).status,
    409,
  );

  // Unrelated user cannot raise dispute -> 403
  assert.equal(
    (
      await req(
        "/disputes",
        "POST",
        {
          booking_id: b2Id,
          category: "charging_cable_damage",
          description: "Unrelated person trying to file a dispute",
          claimed_loss_paise: 10000,
          requested_resolution: "damage_compensation",
        },
        other,
      )
    ).status,
    403,
  );

  // Host raises dispute with supporting photo
  const dispCreate = await req(
    "/disputes",
    "POST",
    {
      booking_id: b2Id,
      category: "charging_cable_damage",
      description: "Cable outer sheath showed fresh cut after completion of charging session.",
      claimed_loss_paise: 12000,
      requested_resolution: "damage_compensation",
      contact_preference: "in_app",
      evidence_ids: [afterPhoto.data.id],
    },
    host,
  );
  assert.equal(dispCreate.status, 201);
  assert.match(dispCreate.data.reference_no, /^DSP-\d{4}-[A-F0-9]{6}$/);
  assert.equal(dispCreate.data.status, "submitted");
  const disputeId = dispCreate.data.id;

  // Duplicate same-category dispute rejected -> 409
  assert.equal(
    (
      await req(
        "/disputes",
        "POST",
        {
          booking_id: b2Id,
          category: "charging_cable_damage",
          description: "Duplicate attempt for same category on the same booking",
          claimed_loss_paise: 12000,
          requested_resolution: "damage_compensation",
        },
        host,
      )
    ).status,
    409,
  );

  // Deposit cannot be refunded while dispute is open -> 409
  assert.equal(
    (await req(`/bookings/${b2Id}/deposit/refund`, "POST", {}, driver)).status,
    409,
  );

  // Admin filters disputes
  const adminList = await req(
    "/admin/disputes?category=charging_cable_damage&status=submitted",
    "GET",
    undefined,
    admin,
  );
  assert.equal(adminList.status, 200);
  assert.ok(adminList.data.disputes.some((d: any) => d.id === disputeId));

  // Admin requests evidence -> transitions to awaiting_response; driver replies -> evidence_review
  assert.equal(
    (
      await req(
        `/admin/disputes/${disputeId}/decision`,
        "POST",
        {
          decision_type: "request_evidence",
          notes: "Please confirm cable state during unplugging.",
        },
        admin,
      )
    ).status,
    200,
  );
  let dispDetail = await req(`/disputes/${disputeId}`, "GET", undefined, driver);
  assert.equal(dispDetail.data.dispute.status, "awaiting_response");

  assert.equal(
    (
      await req(
        `/disputes/${disputeId}/messages`,
        "POST",
        { message: "Here is my response regarding unplugging the connector cleanly." },
        driver,
      )
    ).status,
    201,
  );
  dispDetail = await req(`/disputes/${disputeId}`, "GET", undefined, driver);
  assert.equal(dispDetail.data.dispute.status, "evidence_review");

  // Admin resolves with partial compensation from simulated deposit
  const resolveRes = await req(
    `/admin/disputes/${disputeId}/decision`,
    "POST",
    {
      decision_type: "resolve",
      notes: "Minor outer jacket wear verified; approving partial compensation.",
      proposed_resolution: "Deduct ₹50 from simulated deposit and refund ₹150.",
      compensation_paise: 5000,
    },
    admin,
  );
  assert.equal(resolveRes.status, 200);

  dispDetail = await req(`/disputes/${disputeId}`, "GET", undefined, host);
  assert.equal(dispDetail.data.dispute.status, "resolved");
  assert.equal(dispDetail.data.dispute.approved_compensation_paise, 5000);
  assert.equal(dispDetail.data.deposit.status, "adjustment_approved");
  assert.equal(dispDetail.data.deposit.adjustment_paise, 5000);
  assert.equal(dispDetail.data.deposit.refunded_paise, 15000);

  // Repeated resolution on closed dispute rejected -> 409
  assert.equal(
    (
      await req(
        `/admin/disputes/${disputeId}/decision`,
        "POST",
        { decision_type: "resolve", notes: "Double resolve attempt" },
        admin,
      )
    ).status,
    409,
  );

  // Appeal escalates status to appealed
  assert.equal(
    (
      await req(
        `/disputes/${disputeId}/appeal`,
        "POST",
        { reason: "Appealing assessment with electrician repair invoice." },
        host,
      )
    ).status,
    200,
  );
  dispDetail = await req(`/disputes/${disputeId}`, "GET", undefined, admin);
  assert.equal(dispDetail.data.dispute.status, "appealed");

  // Clean cancellation & deposit refund on a separate booking
  const bClean = await req(
    "/bookings",
    "POST",
    { charger_id: charger, vehicle_id: vehicle, start_at: altStart, end_at: altEnd },
    driver,
  );
  assert.equal(bClean.status, 201);
  await req(`/bookings/${bClean.data.id}/deposit/collect`, "POST", {}, driver);
  await req(`/bookings/${bClean.data.id}/cancel`, "POST", {}, driver);
  const refundClean = await req(
    `/bookings/${bClean.data.id}/deposit/refund`,
    "POST",
    {},
    driver,
  );
  assert.equal(refundClean.status, 200);
  assert.equal(refundClean.data.status, "refunded");

  // Unsafe charger suspension hides charger from discovery & blocks new bookings -> unsuspend restores it
  assert.equal(
    (
      await req(
        `/admin/chargers/${charger}/safety-review`,
        "POST",
        { action: "suspend", note: "MCB trip hazard reported; awaiting electrician sign-off." },
        admin,
      )
    ).status,
    200,
  );
  assert.equal((await req("/chargers")).data.length, 0);
  assert.equal(
    (
      await req(
        "/bookings",
        "POST",
        { charger_id: charger, vehicle_id: vehicle, start_at: start, end_at: end },
        driver,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await req(
        `/admin/chargers/${charger}/safety-review`,
        "POST",
        { action: "unsuspend", note: "Verified electrician clearance certificate received." },
        admin,
      )
    ).status,
    200,
  );
  assert.equal((await req("/chargers")).data.length, 1);
});

test("mutation protection rejects cross-origin requests and missing headers", async () => {
  let r = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, {
    method: "POST",
    headers: {
      origin: "https://attacker.example",
      "X-Voltghar": "1",
      cookie: driver,
    },
  });
  assert.equal(r.status, 403);
  r = await fetch(`http://127.0.0.1:${port}/api/auth/logout`, {
    method: "POST",
    headers: { cookie: driver },
  });
  assert.equal(r.status, 403);
});

test("logout invalidates the server-side session", async () => {
  assert.equal((await req("/auth/logout", "POST", {}, driver)).status, 200);
  assert.equal((await req("/bookings", "GET", undefined, driver)).status, 401);
});
