import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { rateLimit } from "express-rate-limit";
import { randomUUID, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { one, all, run, transaction } from "./db.ts";
import {
  ensure,
  AppError,
  hashPassword,
  verifyPassword,
  digest,
  validateWindow,
  calculateEnergy,
  deriveArrivalCode,
  hashArrivalCode,
  verifyArrivalCodeHash,
  hashOtp,
  verifyOtpHash,
  isWithinArrivalWindow,
  normalizeIndianRegistration,
  maskMobile,
  evaluateChargerCompatibility,
  evaluateMeterPlausibility,
  deriveChargerAvailabilityState,
  ARRIVAL_WINDOW_MINUTES,
  BOOKING_APPROVAL_TTL_MINUTES,
  MAX_ARRIVAL_CODE_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
  LOGIN_LOCKOUT_MINUTES,
} from "./domain.ts";
import { getIdentityVerificationProvider } from "./identityProvider.ts";
import { registerDamageProtectionRoutes } from "./damageProtectionRoutes.ts";
import { registerHardeningRoutes } from "./hardeningRoutes.ts";
import { computeCommissionSplit, getPaymentGateway } from "./paymentProvider.ts";
import { getSolarForecastProvider } from "./solarService.ts";

export const app = express();
const production = process.env.NODE_ENV === "production";

app.use(
  helmet({
    contentSecurityPolicy: production
      ? {
        directives: {
          imgSrc: ["'self'", "data:", "https://*.tile.openstreetmap.org"],
          fontSrc: ["'self'", "https://fonts.gstatic.com"],
          styleSrc: [
            "'self'",
            "'unsafe-inline'",
            "https://fonts.googleapis.com",
          ],
        },
      }
      : false,
  }),
);
app.use(express.json({ limit: "3mb" }));
app.use(cookieParser());
app.use(
  "/api",
  rateLimit({
    windowMs: 60000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
  }),
);

app.use("/api", (req, res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.get("origin");
    const allowed = process.env.APP_ORIGIN || "http://localhost:5173";
    if (origin && origin !== allowed)
      return res.status(403).json({ error: "Request origin is not allowed." });
    if (req.get("x-voltghar") !== "1")
      return res
        .status(403)
        .json({ error: "Missing request protection header." });
  }
  next();
});

app.use((req: any, _res, next) => {
  const token = req.cookies.vg_session;
  if (token) {
    const tokenHash = digest(token);
    req.user = one(
      "SELECT u.id,u.name,u.email,u.role,u.suspended,u.email_verified,u.is_demo FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.revoked_at IS NULL AND s.expires>?",
      tokenHash,
      Date.now(),
    );
    if (req.user) {
      run(
        "UPDATE sessions SET last_seen_at=? WHERE token=?",
        new Date().toISOString(),
        tokenHash,
      );
    }
  }
  next();
});

export function cleanupExpiredSessions() {
  run(
    "DELETE FROM sessions WHERE expires<=? OR revoked_at IS NOT NULL",
    Date.now(),
  );
}

const auth = (req: any, _res: any, next: any) => {
  try {
    ensure(req.user, 401, "Sign in to continue.");
    next();
  } catch (e) {
    next(e);
  }
};

const role =
  (...roles: string[]) =>
    (req: any, _res: any, next: any) => {
      try {
        ensure(req.user, 401, "Sign in to continue.");
        ensure(
          roles.includes(req.user.role),
          403,
          "This action is not available to your account.",
        );
        next();
      } catch (e) {
        next(e);
      }
    };

const audit = (user: string | null, action: string, target: string) =>
  run(
    "INSERT INTO audit(id,actor_id,action,target_id) VALUES(?,?,?,?)",
    randomUUID(),
    user,
    action,
    target,
  );

const auditSecurity = (
  actorId: string | null,
  eventType: string,
  targetType: string,
  targetId: string,
  summary: string,
  metadata: Record<string, unknown> = {},
) => {
  audit(actorId, eventType, targetId);
  run(
    "INSERT INTO security_audit_events(id,actor_id,event_type,target_type,target_id,summary,metadata_json) VALUES(?,?,?,?,?,?,?)",
    randomUUID(),
    actorId,
    eventType,
    targetType,
    targetId,
    summary,
    JSON.stringify(metadata),
  );
};

const sseUserClients = new Map<string, Set<() => void>>();
const ssePublicClients = new Set<() => void>();

function emitSseToUser(userId: string) {
  const listeners = sseUserClients.get(userId);
  if (listeners) for (const send of listeners) send();
}

function emitSsePublic() {
  for (const send of ssePublicClients) send();
}

const notify = (
  user: string,
  message: string,
  category = "booking",
  relatedBookingId: string | null = null,
) => {
  run(
    "INSERT INTO notifications(id,user_id,message,category,related_booking_id) VALUES(?,?,?,?,?)",
    randomUUID(),
    user,
    message,
    category,
    relatedBookingId,
  );
  emitSseToUser(user);
};

function getUserVerification(userId: string) {
  const row = one(
    "SELECT id,user_id,full_name,mobile_masked,mobile_verified,mobile_verified_at,gov_id_type,gov_id_masked,provider_id,provider_name,provider_reference,is_demo,consent_accepted,consent_at,status,status_reason,verified_at,created_at,updated_at FROM identity_verifications WHERE user_id=?",
    userId,
  );
  if (!row) {
    return {
      user_id: userId,
      full_name: "",
      mobile_masked: "",
      mobile_verified: 0,
      mobile_verified_at: null,
      gov_id_type: null,
      gov_id_masked: "",
      provider_id: "nxtcharge_demo_kyc",
      provider_name:
        "NXTCharge Demo KYC (Synthetic Ideathon Verification — Not Official Aadhaar Auth)",
      provider_reference: null,
      is_demo: 1,
      consent_accepted: 0,
      consent_at: null,
      status: "not_verified",
      status_reason: "Verification not started.",
      verified_at: null,
    };
  }
  return row;
}

function isUserFullyVerified(userId: string): boolean {
  const iv = one(
    "SELECT status,mobile_verified FROM identity_verifications WHERE user_id=?",
    userId,
  );
  return Boolean(iv && iv.status === "verified" && iv.mobile_verified === 1);
}

function isBlockedBetween(userA: string, userB: string): boolean {
  return Boolean(
    one(
      "SELECT id FROM blocked_users WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)",
      userA,
      userB,
      userB,
      userA,
    ),
  );
}

export function expirePendingBookings(nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const stale = all(
    `SELECT b.id,b.user_id,c.host_id,c.name charger_name
     FROM bookings b
     JOIN chargers c ON c.id=b.charger_id
     WHERE b.status='pending_approval' AND ((b.expires_at IS NOT NULL AND b.expires_at<=?) OR b.start_at<=?)`,
    nowIso,
    nowIso,
  );
  if (!stale.length) return 0;
  transaction(() => {
    for (const row of stale) {
      const updated = run(
        "UPDATE bookings SET status='expired', access_hash='INVALIDATED', code_nonce=NULL, code_locked=1, decision_reason='Expired awaiting homeowner approval' WHERE id=? AND status='pending_approval'",
        row.id,
      );
      if (updated.changes > 0) {
        notify(
          row.user_id,
          `Your booking request at ${row.charger_name} expired before host approval.`,
        );
        notify(
          row.host_id,
          `Pending booking request at ${row.charger_name} expired.`,
        );
        auditSecurity(
          null,
          "booking.expired",
          "booking",
          row.id,
          `Pending booking at ${row.charger_name} automatically expired`,
        );
      }
    }
  });
  return stale.length;
}

const credentials = z.object({
  email: z
    .email()
    .max(200)
    .transform((v) => v.toLowerCase().trim()),
  password: z.string().min(10).max(128),
});
const authLimit = rateLimit({ windowMs: 15 * 60000, limit: 60 });

function login(res: any, user: any, req?: any) {
  cleanupExpiredSessions();
  const token = randomBytes(32).toString("hex");
  const sessionId = randomUUID();
  const nowIso = new Date().toISOString();
  const ua = req ? String(req.get?.("user-agent") || "").slice(0, 120) : "";
  const ipHint = req?.ip ? String(req.ip).slice(0, 48) : "local";
  run(
    "INSERT INTO sessions(token,user_id,expires,id,created_at,last_seen_at,user_agent,ip_hint) VALUES(?,?,?,?,?,?,?,?)",
    digest(token),
    user.id,
    Date.now() + 7 * 86400000,
    sessionId,
    nowIso,
    nowIso,
    ua,
    ipHint,
  );
  res.cookie("vg_session", token, {
    httpOnly: true,
    secure: production,
    sameSite: "lax",
    maxAge: 7 * 86400000,
    path: "/",
  });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    email_verified: Boolean(user.email_verified),
  };
}

app.use("/api", (req: any, res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method))
    res.once("finish", () => {
      if (res.statusCode < 300) {
        if (req.user?.id) emitSseToUser(req.user.id);
        if (
          req.path.startsWith("/chargers") ||
          req.path.startsWith("/host/chargers") ||
          req.path.startsWith("/admin/chargers")
        ) {
          emitSsePublic();
        }
      }
    });
  next();
});

app.get("/api/health", (_req, res) =>
  res.json({
    status: "ok",
    metering: "host_entered",
    payments: getPaymentGateway().isLiveConfigured ? "razorpay_configured" : "demo_checkout",
    securityModule: "NXTCharge Secure Access",
    arrivalWindowMinutes: ARRIVAL_WINDOW_MINUTES,
    bookingApprovalTtlMinutes: BOOKING_APPROVAL_TTL_MINUTES,
  }),
);

app.get("/api/me", (req: any, res) => {
  if (!req.user) return res.json({ user: null });
  const iv = getUserVerification(req.user.id);
  res.json({
    user: {
      ...req.user,
      email_verified: Boolean(req.user.email_verified),
      verification_status: iv.status,
      mobile_verified: Boolean(iv.mobile_verified),
    },
  });
});

app.post("/api/auth/register", authLimit, (req, res) => {
  const body = credentials
    .extend({
      name: z.string().trim().min(2).max(80),
      role: z.enum(["driver", "host"]),
    })
    .parse(req.body);
  ensure(
    !one("SELECT id FROM users WHERE email=?", body.email),
    409,
    "An account with this email already exists.",
  );
  const id = randomUUID();
  run(
    "INSERT INTO users(id,name,email,password,role,email_verified) VALUES(?,?,?,?,?,0)",
    id,
    body.name,
    body.email,
    hashPassword(body.password),
    body.role,
  );
  auditSecurity(id, "user.registered", "user", id, `Account created (${body.role})`);
  res.status(201).json({
    user: login(res, { id, ...body, email_verified: 0 }, req),
  });
});

app.post("/api/auth/login", authLimit, (req, res) => {
  const body = credentials
    .extend({
      adminPin: z.string().trim().max(32).optional(),
    })
    .parse(req.body);
  const user = one("SELECT * FROM users WHERE email=?", body.email);
  const emailHash = digest(body.email);

  if (user?.locked_until && Date.parse(user.locked_until) > Date.now()) {
    throw new AppError(
      423,
      `Account temporarily locked due to repeated failed sign-ins. Try again after ${LOGIN_LOCKOUT_MINUTES} minutes or reset your password.`,
    );
  }

  const dummy = "a".repeat(32) + ":" + "0".repeat(128);
  const valid = verifyPassword(body.password, user?.password || dummy);

  if (!user || !valid) {
    run(
      "INSERT INTO login_attempts(id,email_hash,ip_hint,success,reason) VALUES(?,?,?,0,'invalid_credentials')",
      randomUUID(),
      emailHash,
      String(req.ip || "").slice(0, 48),
    );
    if (user) {
      const nextFails = (user.failed_login_attempts || 0) + 1;
      const lockUntil =
        nextFails >= MAX_LOGIN_ATTEMPTS
          ? new Date(Date.now() + LOGIN_LOCKOUT_MINUTES * 60000).toISOString()
          : null;
      run(
        "UPDATE users SET failed_login_attempts=?, locked_until=? WHERE id=?",
        nextFails,
        lockUntil,
        user.id,
      );
      if (lockUntil) {
        auditSecurity(
          user.id,
          "auth.account_locked",
          "user",
          user.id,
          `Account locked for ${LOGIN_LOCKOUT_MINUTES}m after ${MAX_LOGIN_ATTEMPTS} failed login attempts`,
        );
      }
    }
    throw new AppError(401, "Email or password is incorrect.");
  }

  if (user.role === "admin" && process.env.ADMIN_STEPUP_PIN) {
    ensure(
      body.adminPin === process.env.ADMIN_STEPUP_PIN,
      403,
      "Administrator sign-in requires valid step-up security PIN.",
    );
  }

  run(
    "UPDATE users SET failed_login_attempts=0, locked_until=NULL WHERE id=?",
    user.id,
  );
  run(
    "INSERT INTO login_attempts(id,email_hash,ip_hint,success,reason) VALUES(?,?,?,1,'ok')",
    randomUUID(),
    emailHash,
    String(req.ip || "").slice(0, 48),
  );
  res.json({ user: login(res, user, req) });
});

app.post("/api/auth/logout", (req, res) => {
  if (req.cookies.vg_session) {
    run(
      "UPDATE sessions SET revoked_at=? WHERE token=?",
      new Date().toISOString(),
      digest(req.cookies.vg_session),
    );
  }
  res.clearCookie("vg_session", { path: "/" }).json({ ok: true });
});

// ============================================================================
// NXTCharge Secure Access — Identity & Mobile Verification
// ============================================================================

app.get("/api/security/identity", auth, (req: any, res) => {
  const provider = getIdentityVerificationProvider();
  res.json({
    identity: getUserVerification(req.user.id),
    provider: {
      id: provider.id,
      displayName: provider.displayName,
      isOfficialProductionProvider: provider.isOfficialProductionProvider,
    },
  });
});

app.get("/api/security/verifications/:userId", auth, (req: any, res) => {
  ensure(
    req.params.userId === req.user.id || req.user.role === "admin",
    403,
    "You are not authorized to access another user's verification records.",
  );
  res.json({ identity: getUserVerification(req.params.userId) });
});

app.post("/api/security/phone/send-otp", auth, authLimit, (req: any, res) => {
  const { mobile } = z
    .object({
      mobile: z
        .string()
        .trim()
        .regex(
          /^(?:\+91[\s-]?)?[6-9]\d{9}$/,
          "Enter a valid 10-digit Indian mobile number.",
        ),
    })
    .parse(req.body);
  const challengeId = randomUUID();
  const otp = String(randomInt(100000, 1000000));
  const masked = maskMobile(mobile);
  const mobileDigits = mobile.replace(/\D/g, "").slice(-10);
  const expiresAt = new Date(Date.now() + 10 * 60000).toISOString();

  run(
    "INSERT INTO phone_verifications(id,user_id,mobile_masked,mobile_hash,otp_hash,expires_at) VALUES(?,?,?,?,?,?)",
    challengeId,
    req.user.id,
    masked,
    digest(mobileDigits),
    hashOtp(challengeId, otp),
    expiresAt,
  );
  auditSecurity(
    req.user.id,
    "phone.otp_requested",
    "user",
    req.user.id,
    `Demo mobile OTP requested for ${masked}`,
  );
  res.status(201).json({
    challengeId,
    mobileMasked: masked,
    expiresAt,
    demoMode: true,
    demoOtp: otp,
    notice:
      "Ideathon demo OTP only. In production, deliver via an authorized SMS gateway.",
  });
});

app.post("/api/security/phone/verify-otp", auth, authLimit, (req: any, res) => {
  const { challengeId, otp } = z
    .object({
      challengeId: z.string().min(1),
      otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit OTP."),
    })
    .parse(req.body);

  const challenge = one(
    "SELECT * FROM phone_verifications WHERE id=? AND user_id=?",
    challengeId,
    req.user.id,
  );
  ensure(challenge, 404, "Verification challenge not found.");
  ensure(!challenge.verified, 409, "This OTP challenge has already been used.");
  ensure(
    Date.parse(challenge.expires_at) > Date.now(),
    400,
    "OTP expired. Request a new demonstration code.",
  );
  ensure(
    challenge.attempts < 5,
    423,
    "Too many incorrect OTP attempts. Request a new code.",
  );

  if (!verifyOtpHash(challenge.id, otp, challenge.otp_hash)) {
    run(
      "UPDATE phone_verifications SET attempts=attempts+1 WHERE id=?",
      challenge.id,
    );
    auditSecurity(
      req.user.id,
      "phone.otp_failed",
      "user",
      req.user.id,
      "Failed demo mobile OTP verification attempt",
    );
    throw new AppError(403, "Incorrect OTP code.");
  }

  const now = new Date().toISOString();
  transaction(() => {
    run("UPDATE phone_verifications SET verified=1 WHERE id=?", challenge.id);
    const existing = one(
      "SELECT id FROM identity_verifications WHERE user_id=?",
      req.user.id,
    );
    if (existing) {
      run(
        "UPDATE identity_verifications SET mobile_masked=?, mobile_verified=1, mobile_verified_at=?, updated_at=? WHERE user_id=?",
        challenge.mobile_masked,
        now,
        now,
        req.user.id,
      );
    } else {
      run(
        "INSERT INTO identity_verifications(id,user_id,full_name,mobile_masked,mobile_verified,mobile_verified_at,status,status_reason,updated_at) VALUES(?,?,?,?,1,?,'not_verified','Mobile verified; complete identity step.',?)",
        randomUUID(),
        req.user.id,
        req.user.name,
        challenge.mobile_masked,
        now,
        now,
      );
    }
    auditSecurity(
      req.user.id,
      "phone.verified",
      "user",
      req.user.id,
      `Mobile number verified (${challenge.mobile_masked})`,
    );
  });

  res.json({
    ok: true,
    mobileMasked: challenge.mobile_masked,
    identity: getUserVerification(req.user.id),
  });
});

app.post("/api/security/identity", auth, authLimit, async (req: any, res) => {
  const b = z
    .object({
      fullName: z.string().trim().min(2).max(100),
      govIdType: z.enum([
        "demo_aadhaar",
        "demo_dl",
        "demo_passport",
        "demo_voter_id",
        "manual_gov_id",
      ]),
      demoReferenceInput: z.string().trim().min(4).max(32),
      consentAccepted: z.literal(true, {
        error: "Verification consent is required.",
      }),
    })
    .parse(req.body);

  const existing = one(
    "SELECT * FROM identity_verifications WHERE user_id=?",
    req.user.id,
  );
  ensure(
    existing && existing.mobile_verified === 1,
    400,
    "Verify your mobile number before submitting identity verification.",
  );

  const provider = getIdentityVerificationProvider();
  const result = await provider.submitVerification({
    userId: req.user.id,
    fullName: b.fullName,
    govIdType: b.govIdType,
    demoReferenceInput: b.demoReferenceInput,
    consentAccepted: b.consentAccepted,
  });

  const now = new Date().toISOString();
  const verifiedAt = result.status === "verified" ? now : null;
  run(
    `UPDATE identity_verifications
     SET full_name=?, gov_id_type=?, gov_id_masked=?, provider_id=?, provider_name=?,
         provider_reference=?, is_demo=?, consent_accepted=1, consent_at=?, status=?,
         status_reason=?, verified_at=?, updated_at=?
     WHERE user_id=?`,
    b.fullName,
    b.govIdType,
    result.govIdMasked,
    result.providerId,
    result.providerName,
    result.providerReference,
    Number(result.isDemo),
    now,
    result.status,
    result.statusReason,
    verifiedAt,
    now,
    req.user.id,
  );

  notify(
    req.user.id,
    `Identity verification status updated: ${result.status.replace(/_/g, " ")}.`,
  );
  auditSecurity(
    req.user.id,
    `identity.${result.status}`,
    "user",
    req.user.id,
    `Demo identity submitted (${b.govIdType}): ${result.status}`,
    { providerReference: result.providerReference, isDemo: result.isDemo },
  );

  res.json({ identity: getUserVerification(req.user.id) });
});

// ============================================================================
// Chargers & Restricted Residential Access
// ============================================================================

app.get("/api/chargers", (_req, res) => {
  expirePendingBookings();
  const solarForecaster = getSolarForecastProvider();
  const rows = all(
    `SELECT c.id,c.name,c.area,c.connector,c.kw,c.price,c.solar,c.solar_capacity_kw,
            c.solar_window_start,c.solar_window_end,c.solar_source,
            c.open_hour,c.close_hour,c.location_type,c.charging_mode,
            c.require_deposit,c.deposit_amount_paise,c.enabled,c.suspended,c.maintenance_mode,
            round(c.lat,2) lat, round(c.lng,2) lng,
            u.name host_name,
            CASE WHEN iv.status='verified' AND iv.mobile_verified=1 THEN 1 ELSE 0 END host_verified,
            COALESCE(csi.professional_inspection_status,'self_reported') electrical_inspection_status,
            COALESCE(csi.earthing_status,'self_reported') earthing_status
     FROM chargers c
     JOIN users u ON u.id=c.host_id
     LEFT JOIN identity_verifications iv ON iv.user_id=c.host_id
     LEFT JOIN charger_safety_inspections csi ON csi.charger_id=c.id
     WHERE c.status='approved' AND c.enabled=1 AND c.suspended=0 AND c.maintenance_mode=0`,
  );
  const nowIso = new Date().toISOString();
  res.json(
    rows.map((c) => {
      const rev = one(
        "SELECT count(*) cnt, avg(overall_rating) avg_rating FROM booking_reviews WHERE charger_id=? AND reviewer_role='driver' AND status='published'",
        c.id,
      );
      const activeCharging = one(
        "SELECT count(*) c FROM bookings WHERE charger_id=? AND status='charging'",
        c.id,
      ).c;
      const activeReserved = one(
        "SELECT count(*) c FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed') AND end_at>?",
        c.id,
        nowIso,
      ).c;
      return {
        ...c,
        availability_state: deriveChargerAvailabilityState({
          status: "approved",
          enabled: c.enabled,
          suspended: c.suspended,
          maintenance_mode: c.maintenance_mode,
          active_charging_count: activeCharging,
          active_reserved_count: activeReserved,
        }),
        solar_estimate: solarForecaster.estimateForWindow({
          solar: Boolean(c.solar),
          solarCapacityKw: c.solar_capacity_kw || (c.solar ? 3.5 : 0),
          solarWindowStart: c.solar_window_start ?? 9,
          solarWindowEnd: c.solar_window_end ?? 16,
          solarSource: c.solar_source || (c.solar ? "self_reported" : "none"),
          chargerKw: c.kw,
        }),
        review_count: rev?.cnt || 0,
        average_rating: rev?.avg_rating ? Number(rev.avg_rating.toFixed(1)) : null,
      };
    }),
  );
});

app.get("/api/chargers/:id/slots", (req, res) => {
  expirePendingBookings();
  res.json(
    all(
      "SELECT start_at,end_at,status,expires_at FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed','charging') AND end_at>?",
      req.params.id,
      new Date().toISOString(),
    ),
  );
});

// ============================================================================
// Vehicles & Registration Format Verification
// ============================================================================

app.get("/api/vehicles", auth, (req: any, res) =>
  res.json(
    all(
      "SELECT id,user_id,name,registration_number,manufacturer,model,vehicle_type,connector,max_kw,verification_status,verification_method,verification_note,is_gov_verified,verified_at,created_at FROM vehicles WHERE user_id=? ORDER BY created_at DESC",
      req.user.id,
    ),
  ),
);

app.get("/api/vehicles/:id", auth, (req: any, res) => {
  const v = one("SELECT * FROM vehicles WHERE id=?", req.params.id);
  ensure(v, 404, "Vehicle not found.");
  ensure(
    v.user_id === req.user.id || req.user.role === "admin",
    403,
    "You are not authorized to access another user's vehicle details.",
  );
  res.json(v);
});

app.post("/api/vehicles", auth, (req: any, res) => {
  const b = z
    .object({
      registration_number: z.string().trim().min(4).max(20),
      manufacturer: z.string().trim().min(2).max(60),
      model: z.string().trim().min(1).max(60),
      vehicle_type: z
        .enum(["2W EV", "3W EV", "4W EV", "SUV EV", "Commercial EV"])
        .default("4W EV"),
      connector: z.enum(["Type 2", "CCS2", "Bharat AC"]),
      max_kw: z.number().positive().max(350),
      name: z.string().trim().min(2).max(80).optional(),
      manual_review_exception: z.boolean().optional().default(false),
      exception_reason: z.string().trim().max(240).optional(),
    })
    .parse(req.body);

  const { normalized, validFormat } = normalizeIndianRegistration(
    b.registration_number,
  );
  if (!validFormat && !b.manual_review_exception) {
    throw new AppError(
      400,
      "Enter a valid Indian registration plate (e.g. MH 12 AB 1234 or 22 BH 1234 AA), or tick Manual Review Exception.",
    );
  }
  if (!validFormat && b.manual_review_exception) {
    ensure(
      b.exception_reason && b.exception_reason.length >= 5,
      400,
      "Explain why this registration requires a manual review exception.",
    );
  }

  const verificationStatus = validFormat ? "verified" : "pending_verification";
  const verificationMethod = validFormat ? "format_check" : "manual_review";
  const verificationNote = validFormat
    ? "Indian plate format checked (Demo check — not officially Vahan/Government verified)."
    : `Manual review requested: ${b.exception_reason}`;
  const now = new Date().toISOString();
  const verifiedAt = validFormat ? now : null;
  const displayName = b.name || `${b.manufacturer} ${b.model}`;
  const id = randomUUID();

  run(
    `INSERT INTO vehicles(id,user_id,name,connector,max_kw,registration_number,manufacturer,model,vehicle_type,verification_status,verification_method,verification_note,is_gov_verified,verified_at,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
    id,
    req.user.id,
    displayName,
    b.connector,
    b.max_kw,
    normalized,
    b.manufacturer,
    b.model,
    b.vehicle_type,
    verificationStatus,
    verificationMethod,
    verificationNote,
    verifiedAt,
    now,
  );
  auditSecurity(
    req.user.id,
    `vehicle.${verificationStatus}`,
    "vehicle",
    id,
    `Vehicle ${displayName} (${normalized}) added (${verificationMethod})`,
  );

  res.status(201).json({
    id,
    user_id: req.user.id,
    name: displayName,
    registration_number: normalized,
    manufacturer: b.manufacturer,
    model: b.model,
    vehicle_type: b.vehicle_type,
    connector: b.connector,
    max_kw: b.max_kw,
    verification_status: verificationStatus,
    verification_method: verificationMethod,
    verification_note: verificationNote,
    is_gov_verified: 0,
    verified_at: verifiedAt,
  });
});

// ============================================================================
// Bookings, Homeowner Approval, Address Privacy & Arrival Codes
// ============================================================================

app.get("/api/bookings", auth, (req: any, res) => {
  expirePendingBookings();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const fullyVerified = isUserFullyVerified(req.user.id);

  const rows = all(
    `SELECT b.*, c.name charger_name, c.area, c.kw, c.connector, c.open_hour, c.close_hour,
            c.address raw_address, c.instructions raw_instructions, c.lat exact_lat, c.lng exact_lng,
            c.location_type, c.photos_json, c.host_id, u.name host_name,
            v.name vehicle_name, v.max_kw, v.registration_number, v.manufacturer, v.model, v.vehicle_type, v.verification_status vehicle_verification_status,
            s.id session_id, s.started_at, s.ended_at, s.energy_kwh, s.cost_paise, s.source
     FROM bookings b
     JOIN chargers c ON c.id=b.charger_id
     JOIN users u ON u.id=c.host_id
     JOIN vehicles v ON v.id=b.vehicle_id
     LEFT JOIN charging_sessions s ON s.booking_id=b.id
     WHERE b.user_id=?
     ORDER BY b.start_at DESC`,
    req.user.id,
  );

  const sanitized = rows.map((row) => {
    const withinWindow = isWithinArrivalWindow(
      row.start_at,
      row.end_at,
      nowMs,
      ARRIVAL_WINDOW_MINUTES,
    );
    const canRevealAddress =
      fullyVerified &&
      ["confirmed", "charging"].includes(row.status) &&
      withinWindow;

    if (canRevealAddress && !row.address_revealed_at) {
      run(
        "UPDATE bookings SET address_revealed_at=? WHERE id=?",
        nowIso,
        row.id,
      );
      auditSecurity(
        req.user.id,
        "address.revealed",
        "booking",
        row.id,
        `Exact residential address unlocked for booking at ${row.charger_name}`,
      );
      row.address_revealed_at = nowIso;
    }

    const canRevealCode =
      fullyVerified &&
      row.status === "confirmed" &&
      withinWindow &&
      !row.code_locked &&
      !row.code_used_at &&
      Boolean(row.code_nonce);

    const arrivalCode = canRevealCode
      ? deriveArrivalCode(
        row.id,
        row.user_id,
        row.code_nonce,
        row.code_version || 1,
      )
      : null;

    let privacyState = "revoked";
    if (row.status === "pending_approval") {
      privacyState = "hidden_pending_approval";
    } else if (["confirmed", "charging"].includes(row.status)) {
      privacyState = canRevealAddress ? "unlocked" : "hidden_until_window";
    }

    let photos: string[] = [];
    if (canRevealAddress) {
      try {
        photos = JSON.parse(row.photos_json || "[]");
      } catch {
        photos = [];
      }
    }

    const {
      access_hash: _ah,
      code_nonce: _cn,
      raw_address,
      raw_instructions,
      exact_lat,
      exact_lng,
      photos_json: _pj,
      ...rest
    } = row;

    return {
      ...rest,
      address: canRevealAddress ? raw_address : null,
      instructions: canRevealAddress ? raw_instructions : null,
      exact_lat: canRevealAddress ? exact_lat : null,
      exact_lng: canRevealAddress ? exact_lng : null,
      photos,
      access_code: arrivalCode,
      address_privacy_state: privacyState,
      address_unlock_at: new Date(
        Date.parse(row.start_at) - ARRIVAL_WINDOW_MINUTES * 60000,
      ).toISOString(),
    };
  });

  res.json(sanitized);
});

app.post("/api/bookings", auth, (req: any, res) => {
  expirePendingBookings();
  const b = z
    .object({
      charger_id: z.string(),
      vehicle_id: z.string(),
      start_at: z.iso.datetime({ offset: true }),
      end_at: z.iso.datetime({ offset: true }),
    })
    .parse(req.body);

  const result = transaction(() => {
    ensure(
      !req.user.suspended,
      403,
      "Your account is currently restricted from making new reservations.",
    );
    ensure(
      isUserFullyVerified(req.user.id),
      403,
      "Complete identity and mobile verification in Secure Access before requesting a residential booking.",
    );

    const c = one(
      "SELECT * FROM chargers WHERE id=? AND status='approved'",
      b.charger_id,
    );
    ensure(c, 404, "Charger is unavailable.");
    ensure(
      !c.suspended,
      409,
      "This charger is temporarily suspended pending electrical or safety review.",
    );
    ensure(c.enabled === 1, 409, "Charger is currently paused by host.");
    ensure(
      !c.maintenance_mode,
      409,
      "This charger is currently under scheduled maintenance.",
    );
    ensure(
      c.host_id !== req.user.id,
      400,
      "You cannot reserve your own charger.",
    );
    ensure(
      !isBlockedBetween(req.user.id, c.host_id),
      403,
      "Booking unavailable: one of the accounts has restricted interactions with the other.",
    );

    const v = one(
      "SELECT * FROM vehicles WHERE id=? AND user_id=?",
      b.vehicle_id,
      req.user.id,
    );
    ensure(v, 400, "Select your vehicle.");
    ensure(
      v.verification_status === "verified",
      403,
      "Your vehicle must pass registration verification before booking a residential charger.",
    );
    const compat = evaluateChargerCompatibility(c, v);
    ensure(compat.compatible, 400, compat.message);

    const start = new Date(b.start_at).toISOString(),
      end = new Date(b.end_at).toISOString();
    validateWindow(start, end, c.open_hour, c.close_hour);

    ensure(
      !one(
        "SELECT id FROM charger_unavailability WHERE charger_id=? AND start_at<? AND end_at>?",
        c.id,
        end,
        start,
      ),
      409,
      "This charger has a scheduled maintenance or unavailable period during your requested time.",
    );

    ensure(
      !one(
        "SELECT id FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed','charging') AND start_at<? AND end_at>?",
        c.id,
        end,
        start,
      ),
      409,
      "That time overlaps another pending or confirmed reservation.",
    );

    const id = randomUUID();
    const expiresAt = new Date(
      Math.min(
        Date.now() + BOOKING_APPROVAL_TTL_MINUTES * 60000,
        Date.parse(start),
      ),
    ).toISOString();

    run(
      `INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,expires_at)
       VALUES(?,?,?,?,?,?,'pending_approval',?,'PENDING_APPROVAL','',?)`,
      id,
      req.user.id,
      c.id,
      v.id,
      start,
      end,
      c.price,
      expiresAt,
    );

    const nowIso = new Date().toISOString();
    const depAmount = c.require_deposit ? (c.deposit_amount_paise || 20000) : 0;
    const estCharge = Math.round(
      ((Date.parse(end) - Date.parse(start)) / 3600000) * c.kw * c.price,
    );
    run(
      `INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,ledger_note,updated_at,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      id,
      req.user.id,
      estCharge,
      depAmount,
      estCharge + depAmount,
      c.require_deposit ? "pending" : "not_required",
      1,
      "Simulated payment ledger (demo only — no real money collected)",
      nowIso,
      nowIso,
    );

    notify(
      c.host_id,
      `New booking request from ${req.user.name} at ${c.name}. Review their verified identity and vehicle before ${expiresAt}.`,
    );
    notify(
      req.user.id,
      `Your booking request at ${c.name} was sent to the homeowner for approval.`,
    );
    auditSecurity(
      req.user.id,
      "booking.requested",
      "booking",
      id,
      `Requested booking at ${c.name} awaiting host approval`,
    );

    return {
      id,
      status: "pending_approval",
      expires_at: expiresAt,
    };
  });
  res.status(201).json(result);
});

app.post("/api/host/bookings/:id/decision", role("host", "admin"), authLimit, (req: any, res) => {
  expirePendingBookings();
  const bInput = z
    .object({
      decision: z.enum(["approve", "reject"]),
      reason: z.string().trim().max(300).optional().default(""),
    })
    .parse(req.body);

  const outcome = transaction(() => {
    const b = one(
      "SELECT b.*,c.host_id,c.name charger_name FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking request not found.");
    ensure(
      b.host_id === req.user.id,
      403,
      "Only the homeowner who owns this charger can approve or reject requests.",
    );
    ensure(
      b.status === "pending_approval",
      409,
      `Booking request is already ${b.status.replace(/_/g, " ")}.`,
    );

    const now = new Date().toISOString();
    if (bInput.decision === "approve") {
      ensure(
        !isBlockedBetween(b.user_id, req.user.id),
        409,
        "Cannot approve booking while a user block is active.",
      );
      ensure(
        isUserFullyVerified(b.user_id),
        409,
        "Driver identity verification is no longer active.",
      );
      const nonce = randomBytes(16).toString("hex");
      const version = 1;
      const derivedCode = deriveArrivalCode(b.id, b.user_id, nonce, version);
      const codeHash = hashArrivalCode(b.id, nonce, version, derivedCode);

      run(
        `UPDATE bookings
         SET status='confirmed', reviewed_at=?, reviewed_by=?, decision_reason=?,
             code_nonce=?, code_version=?, access_hash=?, access_code='',
             code_attempts=0, code_locked=0
         WHERE id=? AND status='pending_approval'`,
        now,
        req.user.id,
        bInput.reason,
        nonce,
        version,
        codeHash,
        b.id,
      );
      notify(
        b.user_id,
        `Your booking at ${b.charger_name} was approved! Address & arrival code unlock ${ARRIVAL_WINDOW_MINUTES} mins before arrival.`,
      );
      auditSecurity(
        req.user.id,
        "booking.approved",
        "booking",
        b.id,
        `Homeowner approved booking request at ${b.charger_name}`,
      );
      return { status: "confirmed" };
    }

    run(
      `UPDATE bookings
       SET status='rejected', reviewed_at=?, reviewed_by=?, decision_reason=?,
           access_hash='INVALIDATED', access_code='', code_nonce=NULL, code_locked=1
       WHERE id=? AND status='pending_approval'`,
      now,
      req.user.id,
      bInput.reason || "Declined by homeowner",
      b.id,
    );
    notify(
      b.user_id,
      `Your booking request at ${b.charger_name} was declined by the homeowner.`,
    );
    auditSecurity(
      req.user.id,
      "booking.rejected",
      "booking",
      b.id,
      `Homeowner declined booking request at ${b.charger_name}`,
      { reason: bInput.reason },
    );
    return { status: "rejected" };
  });

  res.json({ ok: true, ...outcome });
});

app.post("/api/bookings/:id/cancel", auth, (req: any, res) => {
  expirePendingBookings();
  transaction(() => {
    const b = one(
      "SELECT b.*,c.host_id,c.name charger_name FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      [b.user_id, b.host_id].includes(req.user.id) || req.user.role === "admin",
      403,
      "This reservation belongs to another user.",
    );
    ensure(
      ["pending_approval", "confirmed"].includes(b.status),
      409,
      "Only pending or confirmed bookings can be cancelled.",
    );
    run(
      "UPDATE bookings SET status='cancelled', access_hash='INVALIDATED', access_code='', code_nonce=NULL, code_locked=1 WHERE id=?",
      b.id,
    );
    notify(
      b.user_id,
      "Your reservation was cancelled. Arrival access has been invalidated.",
    );
    notify(b.host_id, `A reservation at ${b.charger_name} was cancelled.`);
    auditSecurity(
      req.user.id,
      "booking.cancelled",
      "booking",
      b.id,
      `Booking cancelled by ${req.user.role}`,
    );
  });
  res.json({ ok: true });
});

app.post("/api/bookings/:id/regenerate-code", auth, authLimit, (req: any, res) => {
  expirePendingBookings();
  const updated = transaction(() => {
    const b = one(
      "SELECT b.*,c.host_id,c.name charger_name FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      b.user_id === req.user.id || b.host_id === req.user.id,
      403,
      "Only the driver or homeowner can regenerate this arrival code.",
    );
    ensure(
      b.status === "confirmed",
      409,
      "Codes can only be regenerated for confirmed bookings.",
    );
    ensure(!b.code_used_at, 409, "Arrival code has already been used.");
    ensure(
      Date.parse(b.end_at) > Date.now(),
      409,
      "Cannot regenerate code after booking end time.",
    );

    const nonce = randomBytes(16).toString("hex");
    const nextVersion = (b.code_version || 1) + 1;
    const derived = deriveArrivalCode(b.id, b.user_id, nonce, nextVersion);
    const hash = hashArrivalCode(b.id, nonce, nextVersion, derived);

    run(
      "UPDATE bookings SET code_nonce=?, code_version=?, access_hash=?, access_code='', code_attempts=0, code_locked=0 WHERE id=?",
      nonce,
      nextVersion,
      hash,
      b.id,
    );
    notify(
      b.user_id,
      `A new 6-digit arrival code (v${nextVersion}) was generated for ${b.charger_name}.`,
    );
    notify(
      b.host_id,
      `Arrival code rotated (v${nextVersion}) for booking at ${b.charger_name}.`,
    );
    auditSecurity(
      req.user.id,
      "access_code.regenerated",
      "booking",
      b.id,
      `Arrival code regenerated (v${nextVersion})`,
    );
    return { version: nextVersion };
  });
  res.json({ ok: true, ...updated });
});

app.get("/api/updates", (req: any, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const send = () => res.write("data: refresh\n\n");
  const uid = req.user?.id as string | undefined;
  if (uid) {
    if (!sseUserClients.has(uid)) sseUserClients.set(uid, new Set());
    sseUserClients.get(uid)!.add(send);
  } else {
    ssePublicClients.add(send);
  }
  const heartbeat = setInterval(() => res.write(": alive\n\n"), 25000);
  req.on("close", () => {
    clearInterval(heartbeat);
    if (uid) {
      const set = sseUserClients.get(uid);
      if (set) {
        set.delete(send);
        if (set.size === 0) sseUserClients.delete(uid);
      }
    } else {
      ssePublicClients.delete(send);
    }
  });
});

app.post(
  "/api/host/bookings/:id/:action",
  role("host", "admin"),
  authLimit,
  (req: any, res) => {
    expirePendingBookings();
    const reading = z.number().finite().min(0).max(1e9).parse(req.body.reading);
    const b = one(
      `SELECT b.*,c.host_id,c.name charger_name,c.status charger_status,c.enabled charger_enabled,
              c.suspended charger_suspended,c.maintenance_mode charger_maintenance,c.kw charger_kw,
              v.max_kw vehicle_max_kw
       FROM bookings b
       JOIN chargers c ON c.id=b.charger_id
       JOIN vehicles v ON v.id=b.vehicle_id
       WHERE b.id=? AND c.host_id=?`,
      req.params.id,
      req.user.id,
    );
    ensure(b, 404, "Reservation not found.");
    const now = new Date().toISOString();

    if (req.params.action === "start") {
      ensure(
        b.charger_status === "approved" &&
          b.charger_enabled === 1 &&
          !b.charger_suspended &&
          !b.charger_maintenance,
        409,
        "Charger is currently paused, suspended, or under maintenance and cannot start sessions.",
      );
      ensure(
        !one(
          "SELECT id FROM charger_unavailability WHERE charger_id=? AND start_at<=? AND end_at>?",
          b.charger_id,
          now,
          now,
        ),
        409,
        "Charger is inside an unavailable maintenance block.",
      );
      const beforeInsp = one(
        "SELECT id, visible_damage FROM charging_inspections WHERE booking_id=? AND phase='before'",
        b.id,
      );
      ensure(
        beforeInsp,
        409,
        "Complete the before-charging inspection checklist before starting charging.",
      );
      const driverConf = one(
        "SELECT status FROM inspection_confirmations WHERE inspection_id=? AND user_id=?",
        beforeInsp.id,
        b.user_id,
      );
      ensure(
        driverConf,
        409,
        "The EV owner must review and confirm the before-charging inspection before charging can start.",
      );
      ensure(
        driverConf.status === "confirmed",
        409,
        "Existing damage was reported on the before-charging inspection. Resolve or raise a dispute before charging.",
      );

      ensure(
        b.status === "confirmed" && b.start_at <= now && now < b.end_at,
        409,
        "Check in during the reserved time.",
      );
      ensure(!b.code_used_at, 409, "Arrival code cannot be reused.");
      ensure(
        !b.code_locked && b.code_attempts < MAX_ARRIVAL_CODE_ATTEMPTS,
        423,
        "Arrival code is locked after repeated failed attempts. Regenerate a new code to verify arrival.",
      );
      ensure(
        !one(
          "SELECT id FROM bookings WHERE charger_id=? AND status='charging'",
          b.charger_id,
        ),
        409,
        "Another session is active.",
      );

      const candidateCode = z
        .string()
        .regex(/^\d{6}$/, "Enter the 6-digit arrival code.")
        .parse(req.body.code);

      const valid = verifyArrivalCodeHash(
        b.id,
        b.code_nonce || "",
        b.code_version || 1,
        candidateCode,
        b.access_hash,
      );

      if (!valid) {
        // Persist failed attempt outside rollback so brute-force tracking sticks!
        const nextAttempts = (b.code_attempts || 0) + 1;
        const locked = nextAttempts >= MAX_ARRIVAL_CODE_ATTEMPTS ? 1 : 0;
        run(
          "UPDATE bookings SET code_attempts=?, code_locked=?, access_hash=CASE WHEN ?=1 THEN 'LOCKED' ELSE access_hash END WHERE id=?",
          nextAttempts,
          locked,
          locked,
          b.id,
        );
        run(
          "INSERT INTO access_code_attempts(id,booking_id,actor_id,success,reason) VALUES(?,?,?,0,?)",
          randomUUID(),
          b.id,
          req.user.id,
          locked ? "locked_max_attempts" : "invalid_code",
        );
        auditSecurity(
          req.user.id,
          locked ? "access_code.locked" : "access_code.failed",
          "booking",
          b.id,
          locked
            ? `Arrival code locked after ${MAX_ARRIVAL_CODE_ATTEMPTS} failed attempts`
            : `Failed arrival code attempt (${nextAttempts}/${MAX_ARRIVAL_CODE_ATTEMPTS})`,
        );
        if (locked) {
          notify(
            b.user_id,
            `Arrival code for ${b.charger_name} was locked after too many failed attempts. Regenerate a new code.`,
          );
          throw new AppError(
            423,
            "Arrival code locked after 5 incorrect attempts. Regenerate a fresh code.",
          );
        }
        const left = MAX_ARRIVAL_CODE_ATTEMPTS - nextAttempts;
        throw new AppError(
          403,
          `Incorrect driver arrival code. ${left} attempt${left === 1 ? "" : "s"} remaining.`,
        );
      }

      transaction(() => {
        ensure(
          !one(
            "SELECT id FROM bookings WHERE charger_id=? AND status='charging'",
            b.charger_id,
          ),
          409,
          "Another session is active.",
        );
        run(
          "INSERT INTO charging_sessions(id,booking_id,started_at,source) VALUES(?,?,?,'metered')",
          randomUUID(),
          b.id,
          now,
        );
        run(
          "INSERT INTO meter_log(booking_id,opening,measurement_source,rated_charger_kw,vehicle_max_kw) VALUES(?,?,'host_entered_meter_readings',?,?)",
          b.id,
          reading,
          b.charger_kw || 7.4,
          b.vehicle_max_kw || 7.4,
        );
        run(
          "UPDATE bookings SET status='charging', code_used_at=?, access_hash='USED' WHERE id=? AND status='confirmed'",
          now,
          b.id,
        );
        run(
          "INSERT INTO access_code_attempts(id,booking_id,actor_id,success,reason) VALUES(?,?,?,1,'verified')",
          randomUUID(),
          b.id,
          req.user.id,
        );
        notify(
          b.user_id,
          "Host verified arrival and started your session.",
          "charging",
          b.id,
        );
        auditSecurity(
          req.user.id,
          "meter.start",
          "booking",
          b.id,
          `Verified arrival code and recorded opening reading ${reading} kWh`,
        );
      });
    } else {
      ensure(req.params.action === "finish", 404, "Unknown action.");
      ensure(b.status === "charging", 409, "Session is not active.");
      transaction(() => {
        const meter = one(
          "SELECT opening, rated_charger_kw, vehicle_max_kw, locked_finalized FROM meter_log WHERE booking_id=?",
          b.id,
        );
        ensure(
          !meter?.locked_finalized,
          409,
          "Completed billing statement is locked; request an administrator billing adjustment if a correction is needed.",
        );
        ensure(
          meter && reading >= meter.opening,
          400,
          "Closing reading must equal or exceed opening reading.",
        );
        const energy = reading - meter.opening;
        const costPaise = Math.round(energy * b.rate);
        const cs = one(
          "SELECT started_at FROM charging_sessions WHERE booking_id=?",
          b.id,
        );
        const durationMin = cs
          ? Math.max(1, (Date.parse(now) - Date.parse(cs.started_at)) / 60000)
          : 30;
        const plaus = evaluateMeterPlausibility({
          energyKwh: energy,
          chargerKw: meter.rated_charger_kw || b.charger_kw || 7.4,
          vehicleMaxKw: meter.vehicle_max_kw || b.vehicle_max_kw || 7.4,
          durationMinutes: durationMin,
        });
        run(
          "UPDATE meter_log SET closing=?, session_duration_minutes=?, plausibility_flag=?, plausibility_note=?, locked_finalized=1 WHERE booking_id=?",
          reading,
          Number(durationMin.toFixed(1)),
          plaus.flag,
          plaus.note,
          b.id,
        );
        run(
          "UPDATE charging_sessions SET ended_at=?,energy_kwh=?,cost_paise=? WHERE booking_id=?",
          now,
          energy,
          costPaise,
          b.id,
        );
        run("UPDATE bookings SET status='completed' WHERE id=?", b.id);
        const dep = one("SELECT * FROM deposit_records WHERE booking_id=?", b.id);
        if (dep) {
          run(
            "UPDATE deposit_records SET charging_cost_paise=?, total_demo_paise=?, updated_at=? WHERE booking_id=?",
            costPaise,
            costPaise + dep.deposit_amount_paise,
            now,
            b.id,
          );
        }
        const split = computeCommissionSplit(costPaise);
        const settleExisting = one(
          "SELECT id FROM host_settlements WHERE booking_id=?",
          b.id,
        );
        if (!settleExisting && costPaise > 0) {
          run(
            "INSERT INTO host_settlements(id,booking_id,host_id,gross_paise,platform_fee_paise,net_payout_paise,status,is_simulated,created_at,updated_at) VALUES(?,?,?,?,?,?,'ready',1,?,?)",
            randomUUID(),
            b.id,
            b.host_id,
            costPaise,
            split.platformFeePaise,
            split.hostNetPaise,
            now,
            now,
          );
        }
        notify(
          b.user_id,
          plaus.flag === "normal"
            ? "Your session statement is available. Exact address access is now closed."
            : `Your session statement is ready (${plaus.note}). You can confirm or raise a billing dispute.`,
          "charging",
          b.id,
        );
        auditSecurity(
          req.user.id,
          plaus.flag === "normal" ? "meter.finish" : "meter.plausibility_flagged",
          "booking",
          b.id,
          plaus.flag === "normal"
            ? `Completed charging session (${energy.toFixed(2)} kWh)`
            : `Completed charging session (${energy.toFixed(2)} kWh) with flag: ${plaus.note}`,
        );
      });
    }
    res.json({ ok: true });
  },
);

// ============================================================================
// Host Charger Management
// ============================================================================

const chargerInput = z
  .object({
    name: z.string().trim().min(3).max(100),
    area: z.string().trim().min(3).max(100),
    address: z.string().trim().min(8).max(300),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    connector: z.enum(["Type 2", "CCS2", "Bharat AC"]),
    kw: z.number().positive().max(350),
    price: z.number().int().min(100).max(10000),
    solar: z.boolean(),
    open_hour: z.number().int().min(0).max(22),
    close_hour: z.number().int().min(1).max(23),
    instructions: z.string().max(500),
    location_type: z.enum([
      "outdoor_driveway",
      "dedicated_parking",
      "separate_garage",
      "housing_society",
      "commercial_parking",
    ]),
    checklist_no_living_access: z.literal(true, {
      error: "Confirm visitors do not need access to private living areas.",
    }),
    checklist_visitor_suitable: z.literal(true, {
      error: "Confirm the charging space is suitable for visitor access.",
    }),
    checklist_permission_confirmed: z.literal(true, {
      error: "Confirm property permission to host charging.",
    }),
    checklist_instructions_accurate: z.literal(true, {
      error: "Confirm entry instructions are accurate.",
    }),
    checklist_electrical_safety: z.enum([
      "satisfied",
      "awaiting_verification",
    ]),
    photos: z
      .array(
        z
          .string()
          .regex(
            /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/,
            "Only JPEG, PNG, or WebP photos are supported.",
          )
          .max(300_000, "Each photo must be under 220 KB."),
      )
      .max(3)
      .optional()
      .default([]),
    require_deposit: z.boolean().optional().default(false),
    deposit_amount_paise: z.number().int().min(0).max(500000).optional().default(20000),
    manufacturer: z.string().trim().max(80).optional().default(""),
    model: z.string().trim().max(80).optional().default(""),
    installation_location: z.string().trim().max(160).optional().default(""),
    professional_inspection_status: z
      .enum(["self_reported", "scheduled", "verified_by_electrician", "documentation_requested"])
      .optional()
      .default("self_reported"),
    last_maintenance_date: z.string().trim().max(40).optional().default(""),
    safety_equipment_status: z.string().trim().max(160).optional().default("MCB + RCD self-reported"),
    earthing_status: z
      .enum(["self_reported", "verified", "needs_check"])
      .optional()
      .default("self_reported"),
    emergency_contact: z.string().trim().max(60).optional().default(""),
    installation_doc_ref: z.string().trim().max(160).optional().default(""),
  })
  .refine(
    (b) => b.close_hour > b.open_hour,
    "Closing time must follow opening time.",
  );

app.get("/api/host/chargers", role("host", "admin"), (req: any, res) =>
  res.json(
    all(
      "SELECT * FROM chargers WHERE host_id=? ORDER BY created_at DESC",
      req.user.id,
    ).map((c) => {
      let photos: string[] = [];
      try {
        photos = JSON.parse(c.photos_json || "[]");
      } catch {
        photos = [];
      }
      const { photos_json: _pj, ...rest } = c;
      return { ...rest, photos };
    }),
  ),
);

app.post("/api/host/chargers", role("host", "admin"), (req: any, res) => {
  const b = chargerInput.parse(req.body),
    id = randomUUID();
  const now = new Date().toISOString();
  transaction(() => {
    run(
      `INSERT INTO chargers(
         id,host_id,name,area,address,lat,lng,connector,kw,price,solar,
         open_hour,close_hour,instructions,location_type,
         checklist_no_living_access,checklist_visitor_suitable,
         checklist_permission_confirmed,checklist_instructions_accurate,
         checklist_electrical_safety,photos_json,require_deposit,deposit_amount_paise
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      req.user.id,
      b.name,
      b.area,
      b.address,
      b.lat,
      b.lng,
      b.connector,
      b.kw,
      b.price,
      Number(b.solar),
      b.open_hour,
      b.close_hour,
      b.instructions,
      b.location_type,
      1,
      1,
      1,
      1,
      b.checklist_electrical_safety,
      JSON.stringify(b.photos || []),
      Number(b.require_deposit),
      b.deposit_amount_paise,
    );
    run(
      `INSERT INTO charger_safety_inspections(
         id,charger_id,manufacturer,model,rated_power_kw,connector_type,
         installation_location,professional_inspection_status,last_maintenance_date,
         safety_equipment_status,earthing_status,emergency_contact,installation_doc_ref,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      randomUUID(),
      id,
      b.manufacturer,
      b.model,
      b.kw,
      b.connector,
      b.installation_location || b.location_type,
      b.professional_inspection_status,
      b.last_maintenance_date,
      b.safety_equipment_status,
      b.earthing_status,
      b.emergency_contact,
      b.installation_doc_ref,
      now,
    );
    auditSecurity(
      req.user.id,
      "charger.submitted",
      "charger",
      id,
      `Charger ${b.name} submitted with restricted access checklist (${b.location_type})`,
    );
  });
  res.status(201).json({ id });
});

app.patch("/api/host/chargers/:id", role("host", "admin"), (req: any, res) => {
  const b = z
    .object({
      enabled: z.boolean(),
      pause_reason: z.string().trim().max(240).optional().default(""),
    })
    .parse(req.body);
  const charger = one(
    "SELECT id, name FROM chargers WHERE id=? AND host_id=?",
    req.params.id,
    req.user.id,
  );
  ensure(charger, 404, "Charger not found.");

  transaction(() => {
    run(
      "UPDATE chargers SET enabled=?, pause_reason=? WHERE id=?",
      Number(b.enabled),
      b.enabled ? "" : b.pause_reason || "Temporarily paused by homeowner",
      req.params.id,
    );
    if (!b.enabled) {
      const pending = all(
        "SELECT id, user_id FROM bookings WHERE charger_id=? AND status='pending_approval'",
        charger.id,
      );
      for (const p of pending) {
        run(
          "UPDATE bookings SET status='cancelled', access_hash='INVALIDATED', decision_reason=? WHERE id=?",
          b.pause_reason || "Charger paused by homeowner before approval",
          p.id,
        );
        notify(
          p.user_id,
          `Pending booking at ${charger.name} was released because the homeowner paused the charger.`,
          "maintenance",
          p.id,
        );
      }
      const confirmed = all(
        "SELECT id, user_id FROM bookings WHERE charger_id=? AND status='confirmed' AND end_at>?",
        charger.id,
        new Date().toISOString(),
      );
      for (const cb of confirmed) {
        notify(
          cb.user_id,
          `Homeowner paused new bookings on ${charger.name} (${b.pause_reason || "host update"}). Check booking details or contact support if affected.`,
          "maintenance",
          cb.id,
        );
      }
    }
    auditSecurity(
      req.user.id,
      "charger.availability_changed",
      "charger",
      req.params.id,
      `Charger availability toggled to ${b.enabled ? "enabled" : "paused"}`,
    );
  });
  res.json({ ok: true });
});

app.get("/api/host/bookings", role("host", "admin"), (req: any, res) => {
  expirePendingBookings();
  res.json(
    all(
      `SELECT b.id, b.user_id driver_id, b.charger_id, b.start_at, b.end_at, b.status,
              b.rate, b.expires_at, b.decision_reason, b.code_attempts, b.code_locked,
              b.code_used_at, b.created_at,
              c.name charger_name, c.kw charger_kw,
              u.name driver_name,
              COALESCE(iv.status, 'not_verified') driver_identity_status,
              COALESCE(iv.mobile_verified, 0) driver_mobile_verified,
              COALESCE(iv.is_demo, 1) driver_is_demo,
              v.name vehicle_name, v.registration_number, v.manufacturer, v.model,
              v.vehicle_type, v.connector vehicle_connector, v.max_kw vehicle_max_kw,
              v.verification_status vehicle_verification_status, v.is_gov_verified vehicle_is_gov_verified,
              s.energy_kwh, s.cost_paise, s.source
       FROM bookings b
       JOIN chargers c ON c.id=b.charger_id
       JOIN users u ON u.id=b.user_id
       LEFT JOIN identity_verifications iv ON iv.user_id=b.user_id
       JOIN vehicles v ON v.id=b.vehicle_id
       LEFT JOIN charging_sessions s ON s.booking_id=b.id
       WHERE c.host_id=?
       ORDER BY b.created_at DESC, b.start_at DESC`,
      req.user.id,
    ),
  );
});

// ============================================================================
// Safety Reports, Blocking & Trust Dashboard
// ============================================================================

app.post("/api/security/reports", auth, authLimit, (req: any, res) => {
  const b = z
    .object({
      category: z.enum([
        "inappropriate_behavior",
        "unauthorized_access",
        "suspicious_activity",
        "unsafe_facility",
        "platform_support",
      ]),
      description: z.string().trim().min(10).max(1000),
      booking_id: z.string().optional(),
      reported_user_id: z.string().optional(),
      charger_id: z.string().optional(),
      cancel_unsafe_booking: z.boolean().optional().default(false),
    })
    .parse(req.body);

  const id = randomUUID();
  let resolvedReportedUserId = b.reported_user_id || null;
  let resolvedChargerId = b.charger_id || null;

  transaction(() => {
    if (b.booking_id) {
      const booking = one(
        "SELECT b.*,c.host_id,c.name charger_name FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
        b.booking_id,
      );
      ensure(booking, 404, "Referenced booking not found.");
      ensure(
        booking.user_id === req.user.id ||
        booking.host_id === req.user.id ||
        req.user.role === "admin",
        403,
        "You can only report bookings you participate in.",
      );
      resolvedChargerId = booking.charger_id;
      if (!resolvedReportedUserId) {
        resolvedReportedUserId =
          req.user.id === booking.user_id ? booking.host_id : booking.user_id;
      }
      if (
        b.cancel_unsafe_booking &&
        ["pending_approval", "confirmed"].includes(booking.status)
      ) {
        run(
          "UPDATE bookings SET status='cancelled', access_hash='INVALIDATED', access_code='', code_nonce=NULL, code_locked=1, decision_reason='Cancelled via safety report' WHERE id=?",
          booking.id,
        );
        notify(
          booking.user_id,
          `Booking at ${booking.charger_name} was cancelled for safety review.`,
        );
        notify(
          booking.host_id,
          `Booking at ${booking.charger_name} was cancelled via safety report.`,
        );
        auditSecurity(
          req.user.id,
          "booking.cancelled_unsafe",
          "booking",
          booking.id,
          "Upcoming booking cancelled alongside safety report",
        );
      }
    }

    run(
      "INSERT INTO safety_reports(id,reporter_id,reported_user_id,booking_id,charger_id,category,description) VALUES(?,?,?,?,?,?,?)",
      id,
      req.user.id,
      resolvedReportedUserId,
      b.booking_id || null,
      resolvedChargerId,
      b.category,
      b.description,
    );
    auditSecurity(
      req.user.id,
      "safety.report_submitted",
      "report",
      id,
      `Submitted ${b.category.replace(/_/g, " ")} report`,
      { bookingId: b.booking_id || null },
    );
  });

  res.status(201).json({ id, status: "open" });
});

app.get("/api/security/reports", auth, (req: any, res) => {
  res.json(
    all(
      `SELECT r.*, u.name reported_user_name, c.name charger_name
       FROM safety_reports r
       LEFT JOIN users u ON u.id=r.reported_user_id
       LEFT JOIN chargers c ON c.id=r.charger_id
       WHERE r.reporter_id=?
       ORDER BY r.created_at DESC`,
      req.user.id,
    ),
  );
});

app.get("/api/security/blocks", auth, (req: any, res) => {
  res.json(
    all(
      `SELECT b.id, b.blocked_id, b.reason, b.created_at, u.name blocked_name, u.role blocked_role
       FROM blocked_users b
       JOIN users u ON u.id=b.blocked_id
       WHERE b.blocker_id=?
       ORDER BY b.created_at DESC`,
      req.user.id,
    ),
  );
});

app.post("/api/security/blocks", auth, authLimit, (req: any, res) => {
  const b = z
    .object({
      blocked_user_id: z.string().min(1),
      reason: z.string().trim().max(300).optional().default(""),
    })
    .parse(req.body);

  ensure(
    b.blocked_user_id !== req.user.id,
    400,
    "You cannot block your own account.",
  );
  const target = one("SELECT id,name FROM users WHERE id=?", b.blocked_user_id);
  ensure(target, 404, "User not found.");

  transaction(() => {
    const existing = one(
      "SELECT id FROM blocked_users WHERE blocker_id=? AND blocked_id=?",
      req.user.id,
      b.blocked_user_id,
    );
    if (!existing) {
      run(
        "INSERT INTO blocked_users(id,blocker_id,blocked_id,reason) VALUES(?,?,?,?)",
        randomUUID(),
        req.user.id,
        b.blocked_user_id,
        b.reason,
      );
    }

    // Cancel any future pending or confirmed bookings between the two accounts
    const affected = all(
      `SELECT bk.id, bk.user_id, bk.status, c.host_id, c.name charger_name
       FROM bookings bk
       JOIN chargers c ON c.id=bk.charger_id
       WHERE bk.status IN ('pending_approval','confirmed')
         AND ((bk.user_id=? AND c.host_id=?) OR (bk.user_id=? AND c.host_id=?))`,
      req.user.id,
      b.blocked_user_id,
      b.blocked_user_id,
      req.user.id,
    );

    for (const bk of affected) {
      run(
        "UPDATE bookings SET status='cancelled', access_hash='INVALIDATED', access_code='', code_nonce=NULL, code_locked=1, decision_reason='Cancelled due to user block' WHERE id=?",
        bk.id,
      );
      notify(
        bk.user_id === req.user.id ? bk.host_id : bk.user_id,
        `An upcoming booking at ${bk.charger_name} was cancelled.`,
      );
    }

    // Flag any active charging session between them for admin review
    const active = all(
      `SELECT bk.id, c.id charger_id
       FROM bookings bk
       JOIN chargers c ON c.id=bk.charger_id
       WHERE bk.status='charging'
         AND ((bk.user_id=? AND c.host_id=?) OR (bk.user_id=? AND c.host_id=?))`,
      req.user.id,
      b.blocked_user_id,
      b.blocked_user_id,
      req.user.id,
    );
    for (const actBk of active) {
      run(
        "INSERT INTO safety_reports(id,reporter_id,reported_user_id,booking_id,charger_id,category,description) VALUES(?,?,?,?,?,?,?)",
        randomUUID(),
        req.user.id,
        b.blocked_user_id,
        actBk.id,
        actBk.charger_id,
        "suspicious_activity",
        "Auto-flagged active charging session when user block was triggered.",
      );
    }

    auditSecurity(
      req.user.id,
      "user.blocked",
      "user",
      b.blocked_user_id,
      `Blocked interactions with ${target.name} (${affected.length} future bookings cancelled)`,
    );
  });

  res.status(201).json({ ok: true });
});

app.delete("/api/security/blocks/:blockedUserId", auth, (req: any, res) => {
  const result = run(
    "DELETE FROM blocked_users WHERE blocker_id=? AND blocked_id=?",
    req.user.id,
    req.params.blockedUserId,
  );
  ensure(result.changes > 0, 404, "Block entry not found.");
  auditSecurity(
    req.user.id,
    "user.unblocked",
    "user",
    req.params.blockedUserId,
    "Removed user block",
  );
  res.json({ ok: true });
});

app.get("/api/security/dashboard", auth, (req: any, res) => {
  expirePendingBookings();
  const identity = getUserVerification(req.user.id);
  const vehicles = all(
    "SELECT id,name,registration_number,manufacturer,model,vehicle_type,connector,max_kw,verification_status,verification_method,is_gov_verified,verified_at FROM vehicles WHERE user_id=?",
    req.user.id,
  );
  const hasVerifiedVehicle = vehicles.some(
    (v) => v.verification_status === "verified",
  );

  const hostChargers =
    req.user.role === "host" || req.user.role === "admin"
      ? all(
        "SELECT id,name,status,location_type,checklist_no_living_access,checklist_visitor_suitable,checklist_permission_confirmed,checklist_instructions_accurate FROM chargers WHERE host_id=?",
        req.user.id,
      )
      : [];

  const checklistItems = [
    {
      key: "mobile",
      label: "Mobile number verification",
      completed: Boolean(identity.mobile_verified),
      required: true,
    },
    {
      key: "identity",
      label: "Identity verification (Demo KYC)",
      completed: identity.status === "verified",
      required: true,
    },
    ...(req.user.role === "driver"
      ? [
        {
          key: "vehicle",
          label: "Verified EV registration in garage",
          completed: hasVerifiedVehicle,
          required: true,
        },
      ]
      : [
        {
          key: "property",
          label: "Restricted residential access checklist submitted",
          completed: hostChargers.some(
            (c) =>
              c.checklist_no_living_access &&
              c.checklist_visitor_suitable &&
              c.checklist_permission_confirmed,
          ),
          required: false,
        },
      ]),
  ];

  const completedCount = checklistItems.filter((i) => i.completed).length;

  const upcomingVisits =
    req.user.role === "host"
      ? all(
        `SELECT b.id,b.start_at,b.end_at,b.status,c.name charger_name,u.name counterpart_name
           FROM bookings b JOIN chargers c ON c.id=b.charger_id JOIN users u ON u.id=b.user_id
           WHERE c.host_id=? AND b.status IN ('confirmed','charging') AND b.end_at>?
           ORDER BY b.start_at ASC LIMIT 10`,
        req.user.id,
        new Date().toISOString(),
      )
      : all(
        `SELECT b.id,b.start_at,b.end_at,b.status,c.name charger_name,u.name counterpart_name
           FROM bookings b JOIN chargers c ON c.id=b.charger_id JOIN users u ON u.id=c.host_id
           WHERE b.user_id=? AND b.status IN ('confirmed','charging') AND b.end_at>?
           ORDER BY b.start_at ASC LIMIT 10`,
        req.user.id,
        new Date().toISOString(),
      );

  const pendingRequests =
    req.user.role === "host"
      ? all(
        `SELECT b.id,b.start_at,b.end_at,b.expires_at,b.status,c.name charger_name,u.name counterpart_name
           FROM bookings b JOIN chargers c ON c.id=b.charger_id JOIN users u ON u.id=b.user_id
           WHERE c.host_id=? AND b.status='pending_approval'
           ORDER BY b.start_at ASC LIMIT 10`,
        req.user.id,
      )
      : all(
        `SELECT b.id,b.start_at,b.end_at,b.expires_at,b.status,c.name charger_name,u.name counterpart_name
           FROM bookings b JOIN chargers c ON c.id=b.charger_id JOIN users u ON u.id=c.host_id
           WHERE b.user_id=? AND b.status='pending_approval'
           ORDER BY b.start_at ASC LIMIT 10`,
        req.user.id,
      );

  const recentSecurityActivity = all(
    `SELECT s.id, s.event_type, s.target_type, s.target_id, s.summary, s.created_at
     FROM security_audit_events s
     WHERE s.actor_id=? OR s.target_id=?
     ORDER BY s.created_at DESC LIMIT 20`,
    req.user.id,
    req.user.id,
  );

  const reports = all(
    `SELECT r.*, u.name reported_user_name, c.name charger_name
     FROM safety_reports r
     LEFT JOIN users u ON u.id=r.reported_user_id
     LEFT JOIN chargers c ON c.id=r.charger_id
     WHERE r.reporter_id=?
     ORDER BY r.created_at DESC`,
    req.user.id,
  );

  const blockedUsers = all(
    `SELECT b.id, b.blocked_id, b.reason, b.created_at, u.name blocked_name, u.role blocked_role
     FROM blocked_users b
     JOIN users u ON u.id=b.blocked_id
     WHERE b.blocker_id=?
     ORDER BY b.created_at DESC`,
    req.user.id,
  );

  res.json({
    identity,
    verificationCompletion: {
      items: checklistItems,
      completedCount,
      totalCount: checklistItems.length,
      percentage: Math.round((completedCount / checklistItems.length) * 100),
      disclaimer:
        "Completion reflects verified checklist steps rather than a numerical safety score.",
    },
    vehicles,
    upcomingVisits,
    pendingRequests,
    recentSecurityActivity,
    reports,
    blockedUsers,
    safetyGuidelines:
      req.user.role === "host"
        ? [
          "Keep EV charging limited to driveways, dedicated bays, or separate garages with zero living-space access.",
          "Always review driver identity and verified vehicle details before accepting a request.",
          "Verify the 6-digit arrival code in person before unlocking charging power.",
          "Remember: once the arrival window opens and an address is displayed, previously viewed addresses cannot be recalled.",
        ]
        : [
          "Only park in the designated charging area specified by the homeowner.",
          "Never enter private living spaces or restricted residential areas.",
          "Keep your vehicle registration accurate and provide your 6-digit arrival code on site.",
          "Exact residential addresses appear only during your authorized arrival window and are removed afterward.",
        ],
  });
});

// ============================================================================
// Admin Operations (Chargers, Verifications, Reports, Security Audit)
// ============================================================================

app.get("/api/admin/chargers", role("admin"), (_req, res) =>
  res.json(
    all(
      `SELECT c.*, u.name host_name,
              COALESCE(iv.status, 'not_verified') host_identity_status,
              COALESCE(iv.mobile_verified, 0) host_mobile_verified,
              csi.manufacturer safety_manufacturer,
              csi.model safety_model,
              csi.professional_inspection_status,
              csi.last_maintenance_date,
              csi.safety_equipment_status,
              csi.earthing_status,
              csi.emergency_contact,
              csi.installation_doc_ref,
              csi.admin_safety_status,
              csi.admin_safety_note
       FROM chargers c
       JOIN users u ON u.id=c.host_id
       LEFT JOIN identity_verifications iv ON iv.user_id=c.host_id
       LEFT JOIN charger_safety_inspections csi ON csi.charger_id=c.id
       ORDER BY c.created_at DESC`,
    ).map((c) => {
      let photos: string[] = [];
      try {
        photos = JSON.parse(c.photos_json || "[]");
      } catch {
        photos = [];
      }
      const { photos_json: _pj, ...rest } = c;
      return { ...rest, photos };
    }),
  ),
);

app.post("/api/admin/chargers/:id/review", role("admin"), (req: any, res) => {
  const { status } = z
    .object({ status: z.enum(["approved", "rejected"]) })
    .parse(req.body);
  const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
  ensure(c, 404, "Charger not found.");

  if (status === "approved") {
    ensure(
      isUserFullyVerified(c.host_id),
      409,
      "Homeowner must complete identity and mobile verification before this listing can receive administrator approval.",
    );
    ensure(
      c.checklist_no_living_access &&
      c.checklist_visitor_suitable &&
      c.checklist_permission_confirmed &&
      c.checklist_instructions_accurate,
      409,
      "Listing must complete the restricted residential access safety checklist before approval.",
    );
  }

  run("UPDATE chargers SET status=? WHERE id=?", status, c.id);
  auditSecurity(
    req.user.id,
    `charger.${status}`,
    "charger",
    c.id,
    `Administrator marked charger ${c.name} as ${status}`,
  );
  notify(c.host_id, `${c.name} was ${status}.`);
  res.json({ ok: true });
});

app.get("/api/admin/verifications", role("admin"), (_req, res) => {
  res.json({
    identities: all(
      `SELECT iv.*, u.email, u.role
       FROM identity_verifications iv
       JOIN users u ON u.id=iv.user_id
       ORDER BY iv.updated_at DESC`,
    ),
    vehicles: all(
      `SELECT v.*, u.name owner_name, u.email owner_email
       FROM vehicles v
       JOIN users u ON u.id=v.user_id
       ORDER BY v.created_at DESC`,
    ),
  });
});

app.post(
  "/api/admin/verifications/:userId/review",
  role("admin"),
  (req: any, res) => {
    const b = z
      .object({
        status: z.enum(["verified", "rejected", "action_required"]),
        reason: z.string().trim().min(3).max(300),
      })
      .parse(req.body);
    const iv = one(
      "SELECT * FROM identity_verifications WHERE user_id=?",
      req.params.userId,
    );
    ensure(iv, 404, "Identity verification submission not found.");
    const now = new Date().toISOString();
    run(
      "UPDATE identity_verifications SET status=?, status_reason=?, verified_at=?, reviewed_by=?, updated_at=? WHERE user_id=?",
      b.status,
      b.reason,
      b.status === "verified" ? now : null,
      req.user.id,
      now,
      req.params.userId,
    );
    notify(
      req.params.userId,
      `Administrator updated your identity verification status to ${b.status.replace(/_/g, " ")}: ${b.reason}`,
    );
    auditSecurity(
      req.user.id,
      `identity.admin_${b.status}`,
      "user",
      req.params.userId,
      `Admin reviewed identity verification: ${b.status}`,
      { reason: b.reason },
    );
    res.json({ ok: true });
  },
);

app.post(
  "/api/admin/vehicles/:id/review",
  role("admin"),
  (req: any, res) => {
    const b = z
      .object({
        status: z.enum(["verified", "rejected", "action_required"]),
        note: z.string().trim().min(3).max(240),
      })
      .parse(req.body);
    const v = one("SELECT * FROM vehicles WHERE id=?", req.params.id);
    ensure(v, 404, "Vehicle not found.");
    const now = new Date().toISOString();
    run(
      "UPDATE vehicles SET verification_status=?, verification_note=?, verified_at=? WHERE id=?",
      b.status,
      b.note,
      b.status === "verified" ? now : null,
      v.id,
    );
    notify(
      v.user_id,
      `Vehicle ${v.name} (${v.registration_number}) status: ${b.status.replace(/_/g, " ")}.`,
    );
    auditSecurity(
      req.user.id,
      `vehicle.admin_${b.status}`,
      "vehicle",
      v.id,
      `Admin reviewed vehicle ${v.registration_number}: ${b.status}`,
    );
    res.json({ ok: true });
  },
);

app.get("/api/admin/reports", role("admin"), (_req, res) => {
  res.json(
    all(
      `SELECT r.*, rep.name reporter_name, rpd.name reported_user_name, c.name charger_name
       FROM safety_reports r
       JOIN users rep ON rep.id=r.reporter_id
       LEFT JOIN users rpd ON rpd.id=r.reported_user_id
       LEFT JOIN chargers c ON c.id=r.charger_id
       ORDER BY r.created_at DESC`,
    ),
  );
});

app.post("/api/admin/reports/:id/resolve", role("admin"), (req: any, res) => {
  const b = z
    .object({
      status: z.enum(["under_review", "resolved", "dismissed"]),
      resolution_note: z.string().trim().min(3).max(500),
    })
    .parse(req.body);
  const report = one("SELECT * FROM safety_reports WHERE id=?", req.params.id);
  ensure(report, 404, "Safety report not found.");
  run(
    "UPDATE safety_reports SET status=?, resolution_note=?, resolved_by=?, updated_at=? WHERE id=?",
    b.status,
    b.resolution_note,
    req.user.id,
    new Date().toISOString(),
    report.id,
  );
  notify(
    report.reporter_id,
    `Your safety report #${report.id.slice(0, 8)} is now ${b.status.replace(/_/g, " ")}.`,
  );
  auditSecurity(
    req.user.id,
    `safety.report_${b.status}`,
    "report",
    report.id,
    `Safety report marked ${b.status}`,
  );
  res.json({ ok: true });
});

app.get("/api/admin/audit", role("admin"), (req, res) => {
  const q = String(req.query.q || "").trim();
  const eventType = String(req.query.event_type || "").trim();
  const conds: string[] = [];
  const params: any[] = [];
  if (q) {
    conds.push("(s.summary LIKE ? OR s.event_type LIKE ? OR u.name LIKE ?)");
    const like = `%${q}%`;
    params.push(like, like, like);
  }
  if (eventType) {
    conds.push("s.event_type=?");
    params.push(eventType);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  res.json(
    all(
      `SELECT s.id, s.actor_id, s.event_type action, s.target_type, s.target_id, s.summary, s.created_at,
              COALESCE(u.name, 'System') actor_name
       FROM security_audit_events s
       LEFT JOIN users u ON u.id=s.actor_id
       ${where}
       ORDER BY s.created_at DESC LIMIT 120`,
      ...params,
    ),
  );
});

app.get("/api/notifications", auth, (req: any, res) =>
  res.json(
    all(
      "SELECT id,message,category,related_booking_id,read_at,created_at FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 40",
      req.user.id,
    ),
  ),
);

app.get("/api/impact", auth, (req: any, res) => {
  const rows = all(
    "SELECT s.* FROM charging_sessions s JOIN bookings b ON b.id=s.booking_id WHERE b.user_id=?",
    req.user.id,
  );
  res.json({
    sessions: rows.length,
    simulated_kwh: rows
      .filter((r) => r.source === "simulated")
      .reduce((a, r) => a + r.energy_kwh, 0),
    metered_kwh: rows
      .filter((r) => r.source === "metered")
      .reduce((a, r) => a + r.energy_kwh, 0),
    verified_solar_kwh: null,
    avoided_emissions_kg: null,
  });
});

registerDamageProtectionRoutes(app, {
  auth,
  role,
  authLimit,
  notify,
  auditSecurity,
});

registerHardeningRoutes(app, {
  auth,
  role,
  authLimit,
  notify,
  auditSecurity,
  issueSession: login,
});

app.use("/api", (_req, res) =>
  res.status(404).json({ error: "API endpoint not found." }),
);

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof z.ZodError)
    return res.status(400).json({ error: err.issues[0].message });
  if (String(err.message).includes("slot_conflict"))
    return res
      .status(409)
      .json({ error: "That slot overlaps another pending or confirmed booking." });
  if (!(err instanceof AppError)) console.error(err);
  res.status(err instanceof AppError ? err.status : 500).json({
    error:
      err instanceof AppError
        ? err.message
        : "An unexpected error occurred. Please try again.",
  });
});
