import type { Express } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { all, db, one, run, transaction } from "./db.ts";
import {
  AppError,
  deriveArrivalCode,
  deriveChargerAvailabilityState,
  digest,
  ensure,
  evaluateChargerCompatibility,
  hashArrivalCode,
  hashOtp,
  hashPassword,
  hashSecretToken,
  verifyOtpHash,
} from "./domain.ts";
import { getEmailVerificationProvider } from "./emailProvider.ts";
import { computeCommissionSplit, getPaymentGateway } from "./paymentProvider.ts";
import { getSolarForecastProvider, haversineKm } from "./solarService.ts";
import { getSmartChargerGateway } from "./ocppIntegration.ts";

export type HardeningDeps = {
  auth: any;
  role: (...roles: string[]) => any;
  authLimit: any;
  issueSession?: (res: any, user: any, req?: any) => any;
  notify: (
    userId: string,
    message: string,
    category?: string,
    relatedBookingId?: string | null,
  ) => void;
  auditSecurity: (
    actorId: string | null,
    eventType: string,
    targetType: string,
    targetId: string,
    summary: string,
    metadata?: Record<string, unknown>,
  ) => void;
};

export function registerHardeningRoutes(app: Express, deps: HardeningDeps) {
  const { auth, role, authLimit, notify, auditSecurity, issueSession } = deps;

  // ==========================================================================
  // 1. Auth Hardening: Email Verification, Account Recovery & Sessions
  // ==========================================================================

  app.post("/api/auth/email/send-code", auth, authLimit, (req: any, res) => {
    const provider = getEmailVerificationProvider();
    const dispatch = provider.issueVerificationCode(req.user.email);
    const challengeId = randomUUID();
    const expiresAt = new Date(Date.now() + 15 * 60000).toISOString();

    run(
      "INSERT INTO email_verifications(id,user_id,email,token_hash,expires_at) VALUES(?,?,?,?,?)",
      challengeId,
      req.user.id,
      req.user.email,
      hashOtp(challengeId, dispatch.code),
      expiresAt,
    );
    auditSecurity(
      req.user.id,
      "auth.email_code_requested",
      "user",
      req.user.id,
      "Email verification challenge issued",
    );

    const isDemoEnv =
      process.env.NODE_ENV !== "production" ||
      process.env.ENABLE_DEMO_SEED === "true";

    res.status(201).json({
      challengeId,
      expiresAt,
      providerName: dispatch.providerName,
      isOfficialProductionProvider: dispatch.isOfficialProductionProvider,
      demoMode: !dispatch.isOfficialProductionProvider,
      ...(isDemoEnv ? { demoCode: dispatch.code } : {}),
      notice: dispatch.notice,
    });
  });

  app.post("/api/auth/email/verify", auth, authLimit, (req: any, res) => {
    const { challengeId, code } = z
      .object({
        challengeId: z.string().min(1),
        code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code."),
      })
      .parse(req.body);

    const row = one(
      "SELECT * FROM email_verifications WHERE id=? AND user_id=?",
      challengeId,
      req.user.id,
    );
    ensure(row, 404, "Email verification challenge not found.");
    ensure(!row.verified, 409, "This verification code was already used.");
    ensure(Date.parse(row.expires_at) > Date.now(), 400, "Verification code expired.");
    ensure(row.attempts < 5, 423, "Too many failed verification attempts.");

    if (!verifyOtpHash(row.id, code, row.token_hash)) {
      run("UPDATE email_verifications SET attempts=attempts+1 WHERE id=?", row.id);
      throw new AppError(403, "Incorrect verification code.");
    }

    const now = new Date().toISOString();
    transaction(() => {
      run("UPDATE email_verifications SET verified=1 WHERE id=?", row.id);
      run(
        "UPDATE users SET email_verified=1, email_verified_at=? WHERE id=?",
        now,
        req.user.id,
      );
      notify(
        req.user.id,
        "Your email address has been verified.",
        "account",
        null,
      );
      auditSecurity(
        req.user.id,
        "auth.email_verified",
        "user",
        req.user.id,
        "Verified email address",
      );
    });

    res.json({ ok: true, email_verified: true, verified_at: now });
  });

  app.post("/api/auth/forgot-password", authLimit, (req, res) => {
    const { email } = z
      .object({ email: z.string().trim().toLowerCase().email() })
      .parse(req.body);

    const user = one("SELECT id, email FROM users WHERE email=?", email);
    let demoResetToken: string | undefined;

    if (user) {
      const rawToken = randomBytes(24).toString("hex");
      const tokenHash = hashSecretToken(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60000).toISOString();
      run(
        "INSERT INTO password_reset_tokens(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)",
        randomUUID(),
        user.id,
        tokenHash,
        expiresAt,
      );
      auditSecurity(
        user.id,
        "auth.recovery_requested",
        "user",
        user.id,
        "Password recovery token generated",
      );
      if (
        process.env.NODE_ENV !== "production" ||
        process.env.ENABLE_DEMO_SEED === "true"
      ) {
        demoResetToken = rawToken;
      }
    }

    // Anti-enumeration: identical generic message regardless of account existence
    res.json({
      ok: true,
      message:
        "If an account matches that email address, recovery instructions have been prepared.",
      ...(demoResetToken
        ? {
            demoMode: true,
            demoResetToken,
            notice: "Demonstration token returned for local prototype testing only.",
          }
        : {}),
    });
  });

  app.post("/api/auth/reset-password", authLimit, (req, res) => {
    const { token, newPassword } = z
      .object({
        token: z.string().trim().min(16),
        newPassword: z.string().min(10).max(128),
      })
      .parse(req.body);

    const tokenHash = hashSecretToken(token);
    const row = one(
      "SELECT * FROM password_reset_tokens WHERE token_hash=?",
      tokenHash,
    );
    ensure(row, 400, "Invalid or expired recovery token.");
    ensure(!row.used_at, 400, "This recovery token has already been used.");
    ensure(
      Date.parse(row.expires_at) > Date.now(),
      400,
      "Recovery token has expired.",
    );

    const now = new Date().toISOString();
    transaction(() => {
      run(
        "UPDATE users SET password=?, failed_login_attempts=0, locked_until=NULL WHERE id=?",
        hashPassword(newPassword),
        row.user_id,
      );
      run(
        "UPDATE password_reset_tokens SET used_at=? WHERE id=?",
        now,
        row.id,
      );
      run(
        "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
        now,
        row.user_id,
      );
      auditSecurity(
        row.user_id,
        "auth.password_reset",
        "user",
        row.user_id,
        "Password reset completed and all existing sessions revoked",
      );
    });

    res.clearCookie("vg_session", { path: "/" }).json({ ok: true });
  });

  app.get("/api/auth/sessions", auth, (req: any, res) => {
    const currentHash = req.cookies.vg_session
      ? digest(req.cookies.vg_session)
      : "";
    const rows = all(
      `SELECT id, token, expires, created_at, last_seen_at, user_agent, ip_hint, revoked_at
       FROM sessions
       WHERE user_id=? AND revoked_at IS NULL AND expires>?
       ORDER BY COALESCE(last_seen_at, created_at) DESC`,
      req.user.id,
      Date.now(),
    );
    res.json(
      rows.map((r) => ({
        id: r.id || r.token.slice(0, 12),
        created_at: r.created_at,
        last_seen_at: r.last_seen_at,
        expires_at: new Date(r.expires).toISOString(),
        user_agent: r.user_agent || "Browser session",
        ip_hint: r.ip_hint || "local",
        is_current: r.token === currentHash,
      })),
    );
  });

  app.delete("/api/auth/sessions/:id", auth, (req: any, res) => {
    const now = new Date().toISOString();
    const s = one(
      "SELECT token, id FROM sessions WHERE (id=? OR token=?) AND user_id=? AND revoked_at IS NULL",
      req.params.id,
      req.params.id,
      req.user.id,
    );
    ensure(s, 404, "Active session not found.");
    run("UPDATE sessions SET revoked_at=? WHERE token=?", now, s.token);
    auditSecurity(
      req.user.id,
      "auth.session_revoked",
      "session",
      s.id || s.token.slice(0, 8),
      "User revoked an individual device session",
    );
    const isCurrent =
      req.cookies.vg_session && digest(req.cookies.vg_session) === s.token;
    if (isCurrent) res.clearCookie("vg_session", { path: "/" });
    res.json({ ok: true, revokedCurrent: Boolean(isCurrent) });
  });

  app.post("/api/auth/logout-all", auth, (req: any, res) => {
    const now = new Date().toISOString();
    run(
      "UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
      now,
      req.user.id,
    );
    auditSecurity(
      req.user.id,
      "auth.logout_all",
      "user",
      req.user.id,
      "Signed out of all active devices",
    );
    res.clearCookie("vg_session", { path: "/" }).json({ ok: true });
  });

  // ==========================================================================
  // 2. Charger Availability States, Calendar & Pause/Unsafe Handling
  // ==========================================================================

  app.get("/api/chargers/:id/availability", (req, res) => {
    const c = one(
      `SELECT id, status, enabled, suspended, suspension_reason, maintenance_mode, pause_reason, open_hour, close_hour
       FROM chargers WHERE id=?`,
      req.params.id,
    );
    ensure(c, 404, "Charger not found.");

    const nowIso = new Date().toISOString();
    const activeCharging = one(
      "SELECT count(*) c FROM bookings WHERE charger_id=? AND status='charging'",
      c.id,
    ).c;
    const activeReserved = one(
      "SELECT count(*) c FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed') AND end_at>?",
      c.id,
      nowIso,
    ).c;
    const ocpp = getSmartChargerGateway().getTelemetrySnapshot(c.id);

    const unavailableWindows = all(
      "SELECT id, start_at, end_at, kind, reason FROM charger_unavailability WHERE charger_id=? AND end_at>? ORDER BY start_at ASC",
      c.id,
      nowIso,
    );

    res.json({
      charger_id: c.id,
      availability_state: deriveChargerAvailabilityState({
        status: c.status,
        enabled: c.enabled,
        suspended: c.suspended,
        maintenance_mode: c.maintenance_mode,
        active_charging_count: activeCharging,
        active_reserved_count: activeReserved,
        hardware_connected: ocpp.hardwareConnected,
      }),
      open_hour: c.open_hour,
      close_hour: c.close_hour,
      unavailable_windows: unavailableWindows,
      hardware_status_note: ocpp.hardwareConnected
        ? "Live telemetry connected"
        : "No physical OCPP telemetry attached; availability reflects host schedule & reservations.",
    });
  });

  app.get(
    "/api/host/chargers/:id/unavailability",
    role("host", "admin"),
    (req: any, res) => {
      const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
      ensure(c, 404, "Charger not found.");
      ensure(c.host_id === req.user.id || req.user.role === "admin", 403, "Unauthorized.");
      res.json(
        all(
          "SELECT * FROM charger_unavailability WHERE charger_id=? ORDER BY start_at ASC",
          c.id,
        ),
      );
    },
  );

  app.post(
    "/api/host/chargers/:id/unavailability",
    role("host", "admin"),
    (req: any, res) => {
      const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
      ensure(c, 404, "Charger not found.");
      ensure(c.host_id === req.user.id || req.user.role === "admin", 403, "Unauthorized.");

      const b = z
        .object({
          start_at: z.iso.datetime({ offset: true }),
          end_at: z.iso.datetime({ offset: true }),
          kind: z.enum(["maintenance", "blocked_slot", "safety_hold"]),
          reason: z.string().trim().min(3).max(300),
          cancel_pending_requests: z.boolean().optional().default(true),
        })
        .parse(req.body);

      ensure(
        Date.parse(b.end_at) > Date.parse(b.start_at),
        400,
        "End time must be after start time.",
      );

      const id = randomUUID();
      const now = new Date().toISOString();

      const summary = transaction(() => {
        run(
          "INSERT INTO charger_unavailability(id,charger_id,start_at,end_at,kind,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
          id,
          c.id,
          new Date(b.start_at).toISOString(),
          new Date(b.end_at).toISOString(),
          b.kind,
          b.reason,
          req.user.id,
          now,
        );

        let cancelledPending = 0;
        let flaggedActive = 0;

        if (b.cancel_pending_requests || b.kind === "safety_hold") {
          const affected = all(
            `SELECT * FROM bookings
             WHERE charger_id=? AND status IN ('pending_approval','confirmed')
               AND start_at<? AND end_at>?`,
            c.id,
            new Date(b.end_at).toISOString(),
            new Date(b.start_at).toISOString(),
          );
          for (const bk of affected) {
            if (bk.status === "pending_approval" || b.kind === "safety_hold") {
              run(
                "UPDATE bookings SET status='cancelled', access_hash='INVALIDATED', access_code='', code_nonce=NULL, code_locked=1, decision_reason=? WHERE id=?",
                `Cancelled: charger ${b.kind.replace(/_/g, " ")} (${b.reason})`,
                bk.id,
              );
              cancelledPending++;
              notify(
                bk.user_id,
                `Reservation at ${c.name} was cancelled due to ${b.kind.replace(/_/g, " ")}: ${b.reason}`,
                "maintenance",
                bk.id,
              );
            } else {
              notify(
                bk.user_id,
                `Important notice: ${c.name} scheduled maintenance overlaps your confirmed booking (${b.reason}). Contact homeowner or Trust & Safety.`,
                "safety",
                bk.id,
              );
            }
          }
        }

        // Never silently cancel an active charging session; escalate instead!
        const activeSessions = all(
          "SELECT id, user_id FROM bookings WHERE charger_id=? AND status='charging'",
          c.id,
        );
        for (const act of activeSessions) {
          flaggedActive++;
          if (b.kind === "safety_hold") {
            run(
              "INSERT INTO safety_reports(id,reporter_id,reported_user_id,booking_id,charger_id,category,description) VALUES(?,?,?,?,?,?,?)",
              randomUUID(),
              req.user.id,
              act.user_id,
              act.id,
              c.id,
              "unsafe_facility",
              `Host triggered safety hold while session active (${b.reason}). Manual isolator inspection required.`,
            );
          }
          notify(
            act.user_id,
            `Charger alert on ${c.name}: host reported ${b.kind.replace(/_/g, " ")} (${b.reason}). Active session remains open until safely ended on site.`,
            "safety",
            act.id,
          );
        }

        auditSecurity(
          req.user.id,
          "charger.unavailability_added",
          "charger",
          c.id,
          `Added ${b.kind} window on ${c.name}: ${b.reason}`,
          { cancelledPending, flaggedActive },
        );

        return { cancelledPending, flaggedActive };
      });

      res.status(201).json({ id, ...summary });
    },
  );

  app.delete(
    "/api/host/chargers/:id/unavailability/:blockId",
    role("host", "admin"),
    (req: any, res) => {
      const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
      ensure(c, 404, "Charger not found.");
      ensure(c.host_id === req.user.id || req.user.role === "admin", 403, "Unauthorized.");
      const resDel = run(
        "DELETE FROM charger_unavailability WHERE id=? AND charger_id=?",
        req.params.blockId,
        c.id,
      );
      ensure(resDel.changes > 0, 404, "Unavailable period not found.");
      res.json({ ok: true });
    },
  );

  app.put(
    "/api/host/chargers/:id/schedule",
    role("host", "admin"),
    (req: any, res) => {
      const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
      ensure(c, 404, "Charger not found.");
      ensure(c.host_id === req.user.id || req.user.role === "admin", 403, "Unauthorized.");

      const b = z
        .object({
          open_hour: z.number().int().min(0).max(22),
          close_hour: z.number().int().min(1).max(23),
          maintenance_mode: z.boolean(),
          pause_reason: z.string().trim().max(240).optional().default(""),
          charging_mode: z.enum(["AC Level 2", "AC Slow", "DC Fast"]).optional(),
          solar: z.boolean().optional(),
          solar_capacity_kw: z.number().min(0).max(100).optional(),
          solar_window_start: z.number().int().min(5).max(18).optional(),
          solar_window_end: z.number().int().min(6).max(20).optional(),
          solar_source: z
            .enum(["none", "self_reported", "forecast", "inverter_metered"])
            .optional(),
        })
        .parse(req.body);

      ensure(b.close_hour > b.open_hour, 400, "Close hour must exceed open hour.");

      const sWinStart = b.solar_window_start ?? c.solar_window_start ?? 9;
      const sWinEnd = b.solar_window_end ?? c.solar_window_end ?? 16;
      if (b.solar) {
        ensure(
          sWinEnd > sWinStart,
          400,
          "Solar generation window end must be after start.",
        );
      }

      transaction(() => {
        run(
          `UPDATE chargers
           SET open_hour=?, close_hour=?, maintenance_mode=?, pause_reason=?,
               charging_mode=?, solar=?, solar_capacity_kw=?,
               solar_window_start=?, solar_window_end=?, solar_source=?
           WHERE id=?`,
          b.open_hour,
          b.close_hour,
          Number(b.maintenance_mode),
          b.pause_reason,
          b.charging_mode || c.charging_mode || "AC Level 2",
          b.solar === undefined ? c.solar : Number(b.solar),
          b.solar_capacity_kw ?? c.solar_capacity_kw ?? 0,
          sWinStart,
          sWinEnd,
          b.solar_source || (b.solar ? "self_reported" : c.solar_source || "none"),
          c.id,
        );

        if (b.maintenance_mode) {
          const upcoming = all(
            "SELECT id, user_id FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed') AND end_at>?",
            c.id,
            new Date().toISOString(),
          );
          for (const ub of upcoming) {
            notify(
              ub.user_id,
              `${c.name} entered maintenance mode (${b.pause_reason || "host scheduled maintenance"}). Check your booking status.`,
              "maintenance",
              ub.id,
            );
          }
        }

        auditSecurity(
          req.user.id,
          "charger.schedule_updated",
          "charger",
          c.id,
          `Updated schedule/solar/maintenance for ${c.name} (${b.open_hour}:00-${b.close_hour}:00, maintenance=${b.maintenance_mode})`,
        );
      });

      res.json({ ok: true });
    },
  );

  // ==========================================================================
  // 3. Solar-Aware Recommendation Engine & Vehicle Compatibility
  // ==========================================================================

  app.get("/api/chargers/recommend", (req: any, res) => {
    const q = req.query as Record<string, string>;
    const priority = ["price", "distance", "earliest", "solar"].includes(
      q.priority,
    )
      ? (q.priority as "price" | "distance" | "earliest" | "solar")
      : "price";

    const lat = Number(q.lat);
    const lng = Number(q.lng);
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
    const startIso = q.start_at && !Number.isNaN(Date.parse(q.start_at)) ? q.start_at : undefined;
    const endIso = q.end_at && !Number.isNaN(Date.parse(q.end_at)) ? q.end_at : undefined;

    let selectedVehicle: any = null;
    if (q.vehicle_id && req.user) {
      selectedVehicle = one(
        "SELECT * FROM vehicles WHERE id=? AND user_id=?",
        q.vehicle_id,
        req.user.id,
      );
    }

    const chargers = all(
      `SELECT c.id,c.name,c.area,c.connector,c.kw,c.price,c.solar,c.solar_capacity_kw,
              c.solar_window_start,c.solar_window_end,c.solar_source,
              c.open_hour,c.close_hour,c.location_type,c.charging_mode,
              c.require_deposit,c.deposit_amount_paise,c.enabled,c.suspended,c.maintenance_mode,
              round(c.lat,2) lat, round(c.lng,2) lng, u.name host_name,
              CASE WHEN iv.status='verified' AND iv.mobile_verified=1 THEN 1 ELSE 0 END host_verified,
              COALESCE(csi.professional_inspection_status,'self_reported') electrical_inspection_status,
              COALESCE(csi.earthing_status,'self_reported') earthing_status
       FROM chargers c
       JOIN users u ON u.id=c.host_id
       LEFT JOIN identity_verifications iv ON iv.user_id=c.host_id
       LEFT JOIN charger_safety_inspections csi ON csi.charger_id=c.id
       WHERE c.status='approved' AND c.suspended=0`,
    );

    const solarForecaster = getSolarForecastProvider();
    const nowIso = new Date().toISOString();

    const enriched = chargers.map((c) => {
      const distanceKm = hasCoords ? haversineKm(lat, lng, c.lat, c.lng) : null;
      const compatibility = evaluateChargerCompatibility(c, selectedVehicle);
      const solarEstimate = solarForecaster.estimateForWindow({
        solar: Boolean(c.solar),
        solarCapacityKw: c.solar_capacity_kw || (c.solar ? 3.5 : 0),
        solarWindowStart: c.solar_window_start ?? 9,
        solarWindowEnd: c.solar_window_end ?? 16,
        solarSource: c.solar_source || (c.solar ? "self_reported" : "none"),
        chargerKw: c.kw,
        startIso,
        endIso,
      });

      const activeCharging = one(
        "SELECT count(*) c FROM bookings WHERE charger_id=? AND status='charging'",
        c.id,
      ).c;
      const nextOccupied = one(
        "SELECT end_at FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed','charging') AND end_at>? ORDER BY end_at ASC LIMIT 1",
        c.id,
        nowIso,
      );
      const slotConflict =
        startIso && endIso
          ? Boolean(
              one(
                "SELECT id FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed','charging') AND start_at<? AND end_at>?",
                c.id,
                endIso,
                startIso,
              ) ||
                one(
                  "SELECT id FROM charger_unavailability WHERE charger_id=? AND start_at<? AND end_at>?",
                  c.id,
                  endIso,
                  startIso,
                ),
            )
          : false;

      const rev = one(
        "SELECT count(*) cnt, avg(overall_rating) avg_rating FROM booking_reviews WHERE charger_id=? AND status='published'",
        c.id,
      );

      const availabilityState = deriveChargerAvailabilityState({
        status: "approved",
        enabled: c.enabled,
        suspended: c.suspended,
        maintenance_mode: c.maintenance_mode,
        active_charging_count: activeCharging,
        active_reserved_count: nextOccupied ? 1 : 0,
      });

      const availableNow =
        availabilityState === "available" && !slotConflict;

      return {
        ...c,
        distance_km: distanceKm,
        compatibility,
        solar_estimate: solarEstimate,
        availability_state: availabilityState,
        available_for_requested_slot: availableNow,
        earliest_available_at: nextOccupied ? nextOccupied.end_at : nowIso,
        review_count: rev?.cnt || 0,
        average_rating: rev?.avg_rating ? Number(rev.avg_rating.toFixed(1)) : null,
      };
    });

    enriched.sort((a, b) => {
      if (a.compatibility.compatible !== b.compatibility.compatible) {
        return a.compatibility.compatible ? -1 : 1;
      }
      if (priority === "solar") {
        return (
          b.solar_estimate.estimatedSolarSharePct -
            a.solar_estimate.estimatedSolarSharePct || a.price - b.price
        );
      }
      if (priority === "distance" && hasCoords) {
        return (a.distance_km ?? 9999) - (b.distance_km ?? 9999);
      }
      if (priority === "earliest") {
        return (
          Date.parse(a.earliest_available_at) -
          Date.parse(b.earliest_available_at)
        );
      }
      return a.price - b.price;
    });

    res.json({
      priority,
      methodology:
        "Forecasts combine homeowner rooftop solar declarations, IST daylight windows, charger/vehicle limits, and CEA grid carbon factors (~0.71 kg CO2/kWh). Hardware telemetry is disconnected unless an authorized inverter/OCPP adapter is linked.",
      recommendations: enriched,
    });
  });

  // ==========================================================================
  // 4. Meter Confirmation & Authorized Billing Adjustments
  // ==========================================================================

  app.post("/api/bookings/:id/meter/confirm", auth, (req: any, res) => {
    const b = one(
      "SELECT b.*, c.host_id FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      b.user_id === req.user.id,
      403,
      "Only the EV owner on this booking can confirm the final meter statement.",
    );
    ensure(
      b.status === "completed",
      409,
      "Meter readings can be confirmed after charging completes.",
    );

    const now = new Date().toISOString();
    run("UPDATE meter_log SET driver_confirmed_at=? WHERE booking_id=?", now, b.id);
    notify(
      b.host_id,
      `EV driver confirmed closing meter reading for booking #${b.id.slice(0, 8)}.`,
      "charging",
      b.id,
    );
    auditSecurity(
      req.user.id,
      "meter.driver_confirmed",
      "booking",
      b.id,
      "EV owner confirmed final meter statement",
    );
    res.json({ ok: true, confirmed_at: now });
  });

  app.post(
    "/api/bookings/:id/billing-adjustment-request",
    auth,
    authLimit,
    (req: any, res) => {
      const b = one(
        "SELECT b.*, c.host_id FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
        req.params.id,
      );
      ensure(b, 404, "Booking not found.");
      ensure(
        b.user_id === req.user.id || b.host_id === req.user.id,
        403,
        "Unauthorized.",
      );
      ensure(
        b.status === "completed",
        409,
        "Billing adjustments only apply to completed sessions.",
      );

      const cs = one(
        "SELECT cost_paise FROM charging_sessions WHERE booking_id=?",
        b.id,
      );
      ensure(cs, 404, "Charging session statement not found.");

      const input = z
        .object({
          adjusted_cost_paise: z.number().int().min(0).max(10_000_000),
          reason: z.string().trim().min(10).max(500),
        })
        .parse(req.body);

      const adjId = randomUUID();
      const now = new Date().toISOString();
      run(
        "INSERT INTO billing_adjustments(id,booking_id,requested_by,original_cost_paise,adjusted_cost_paise,reason,status,created_at) VALUES(?,?,?,?,?,?,'pending',?)",
        adjId,
        b.id,
        req.user.id,
        cs.cost_paise,
        input.adjusted_cost_paise,
        input.reason,
        now,
      );
      auditSecurity(
        req.user.id,
        "billing.adjustment_requested",
        "booking",
        b.id,
        `Requested billing adjustment from ₹${(cs.cost_paise / 100).toFixed(2)} to ₹${(input.adjusted_cost_paise / 100).toFixed(2)}: ${input.reason}`,
      );
      res.status(201).json({ id: adjId, status: "pending" });
    },
  );

  app.post(
    "/api/admin/billing-adjustments/:id/review",
    role("admin"),
    (req: any, res) => {
      const adj = one(
        "SELECT * FROM billing_adjustments WHERE id=?",
        req.params.id,
      );
      ensure(adj, 404, "Billing adjustment request not found.");
      ensure(adj.status === "pending", 409, "Adjustment already processed.");

      const input = z
        .object({ status: z.enum(["approved", "rejected"]) })
        .parse(req.body);
      const now = new Date().toISOString();

      transaction(() => {
        run(
          "UPDATE billing_adjustments SET status=?, approved_by=?, resolved_at=? WHERE id=?",
          input.status,
          req.user.id,
          now,
          adj.id,
        );
        if (input.status === "approved") {
          run(
            "UPDATE charging_sessions SET cost_paise=? WHERE booking_id=?",
            adj.adjusted_cost_paise,
            adj.booking_id,
          );
          const dep = one(
            "SELECT * FROM deposit_records WHERE booking_id=?",
            adj.booking_id,
          );
          if (dep) {
            run(
              "UPDATE deposit_records SET charging_cost_paise=?, total_demo_paise=?, updated_at=? WHERE booking_id=?",
              adj.adjusted_cost_paise,
              adj.adjusted_cost_paise + dep.deposit_amount_paise,
              now,
              adj.booking_id,
            );
          }
          const split = computeCommissionSplit(adj.adjusted_cost_paise);
          run(
            "UPDATE host_settlements SET gross_paise=?, platform_fee_paise=?, net_payout_paise=?, updated_at=? WHERE booking_id=?",
            adj.adjusted_cost_paise,
            split.platformFeePaise,
            split.hostNetPaise,
            now,
            adj.booking_id,
          );
        }

        const bk = one(
          "SELECT b.user_id, c.host_id FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
          adj.booking_id,
        );
        if (bk) {
          notify(
            bk.user_id,
            `Administrator ${input.status} billing adjustment for booking #${adj.booking_id.slice(0, 8)}.`,
            "payment",
            adj.booking_id,
          );
          notify(
            bk.host_id,
            `Administrator ${input.status} billing adjustment for booking #${adj.booking_id.slice(0, 8)}.`,
            "payment",
            adj.booking_id,
          );
        }
        auditSecurity(
          req.user.id,
          `billing.adjustment_${input.status}`,
          "booking",
          adj.booking_id,
          `Billing adjustment ${input.status} (₹${(adj.adjusted_cost_paise / 100).toFixed(2)})`,
        );
      });

      res.json({ ok: true, status: input.status });
    },
  );

  // ==========================================================================
  // 5. Extensible Payment Architecture (Razorpay-Ready + Commission + Webhooks)
  // ==========================================================================

  app.get("/api/payments", auth, (req: any, res) => {
    const rows =
      req.user.role === "admin"
        ? all(
            `SELECT po.*, c.name charger_name, u.name driver_name
             FROM payment_orders po
             JOIN bookings b ON b.id=po.booking_id
             JOIN chargers c ON c.id=b.charger_id
             JOIN users u ON u.id=po.user_id
             ORDER BY po.created_at DESC`,
          )
        : req.user.role === "host"
          ? all(
              `SELECT po.*, c.name charger_name, u.name driver_name
               FROM payment_orders po
               JOIN bookings b ON b.id=po.booking_id
               JOIN chargers c ON c.id=b.charger_id
               JOIN users u ON u.id=po.user_id
               WHERE c.host_id=?
               ORDER BY po.created_at DESC`,
              req.user.id,
            )
          : all(
              `SELECT po.*, c.name charger_name
               FROM payment_orders po
               JOIN bookings b ON b.id=po.booking_id
               JOIN chargers c ON c.id=b.charger_id
               WHERE po.user_id=?
               ORDER BY po.created_at DESC`,
              req.user.id,
            );
    res.json(rows);
  });

  app.post("/api/payments/orders", auth, authLimit, (req: any, res) => {
    const input = z
      .object({
        booking_id: z.string().min(1),
        purpose: z
          .enum(["charging", "deposit", "charging_and_deposit"])
          .default("charging_and_deposit"),
        idempotency_key: z.string().trim().min(6).max(80),
      })
      .parse(req.body);

    const b = one(
      `SELECT b.*, c.host_id, c.name charger_name, c.kw, c.require_deposit, c.deposit_amount_paise
       FROM bookings b
       JOIN chargers c ON c.id=b.charger_id
       WHERE b.id=?`,
      input.booking_id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      b.user_id === req.user.id,
      403,
      "Only the booking driver can initiate checkout.",
    );
    ensure(
      !["rejected", "cancelled", "expired"].includes(b.status),
      409,
      "Cannot pay for a cancelled or rejected booking.",
    );

    const existingIdem = one(
      "SELECT * FROM payment_orders WHERE idempotency_key=? AND user_id=?",
      input.idempotency_key,
      req.user.id,
    );
    if (existingIdem) {
      const gw = getPaymentGateway();
      return res.json({
        order: existingIdem,
        gateway: {
          providerId: gw.providerId,
          displayName: gw.displayName,
          isLiveConfigured: gw.isLiveConfigured,
        },
        demoCheckoutHelper: !gw.isLiveConfigured
          ? {
              samplePaymentId: `pay_demo_${existingIdem.id.slice(0, 8)}`,
              sampleSignature: gw.signDemoPayment(
                existingIdem.provider_order_id,
                `pay_demo_${existingIdem.id.slice(0, 8)}`,
              ),
            }
          : undefined,
      });
    }

    // Backend calculates authoritative payable amounts (never trusts frontend!)
    const session = one(
      "SELECT cost_paise FROM charging_sessions WHERE booking_id=?",
      b.id,
    );
    const estHours = Math.max(
      0.5,
      (Date.parse(b.end_at) - Date.parse(b.start_at)) / 3600000,
    );
    const chargingCostPaise = session
      ? session.cost_paise
      : Math.round(estHours * b.kw * b.rate);
    const depositPaise =
      b.require_deposit && input.purpose !== "charging"
        ? b.deposit_amount_paise || 20000
        : 0;
    const chargedPart = input.purpose === "deposit" ? 0 : chargingCostPaise;
    const totalPaise = chargedPart + depositPaise;
    ensure(totalPaise > 0, 400, "No payable balance on this booking.");

    const split = computeCommissionSplit(chargedPart);
    const gw = getPaymentGateway();
    const receiptNo = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
    const orderId = randomUUID();
    const provOrder = gw.createOrder({
      bookingId: b.id,
      amountPaise: totalPaise,
      currency: "INR",
      receiptNumber: receiptNo,
    });
    const now = new Date().toISOString();

    run(
      `INSERT INTO payment_orders(
         id,booking_id,user_id,provider_id,provider_order_id,idempotency_key,purpose,
         charging_amount_paise,deposit_amount_paise,total_amount_paise,
         platform_fee_paise,host_net_paise,commission_bps,status,is_simulated,
         receipt_number,created_at,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?)`,
      orderId,
      b.id,
      req.user.id,
      provOrder.providerId,
      provOrder.providerOrderId,
      input.idempotency_key,
      input.purpose,
      chargedPart,
      depositPaise,
      totalPaise,
      split.platformFeePaise,
      split.hostNetPaise,
      split.commissionBps,
      Number(provOrder.isSimulated),
      receiptNo,
      now,
      now,
    );

    const created = one("SELECT * FROM payment_orders WHERE id=?", orderId);
    const samplePayId = `pay_demo_${orderId.slice(0, 8)}`;

    res.status(201).json({
      order: created,
      gateway: {
        providerId: gw.providerId,
        displayName: gw.displayName,
        isLiveConfigured: gw.isLiveConfigured,
      },
      ...(provOrder.isSimulated
        ? {
            demoCheckoutHelper: {
              samplePaymentId: samplePayId,
              sampleSignature: gw.signDemoPayment(
                provOrder.providerOrderId,
                samplePayId,
              ),
              notice: provOrder.notice,
            },
          }
        : {}),
    });
  });

  app.post("/api/payments/verify", auth, authLimit, (req: any, res) => {
    const input = z
      .object({
        order_id: z.string().min(1),
        provider_payment_id: z.string().trim().min(4).max(120),
        provider_signature: z.string().trim().min(8).max(200),
        simulate_failure: z.boolean().optional().default(false),
      })
      .parse(req.body);

    const order = one(
      "SELECT po.*, b.user_id booking_user_id, c.host_id, c.name charger_name FROM payment_orders po JOIN bookings b ON b.id=po.booking_id JOIN chargers c ON c.id=b.charger_id WHERE po.id=?",
      input.order_id,
    );
    ensure(order, 404, "Payment order not found.");
    ensure(order.user_id === req.user.id, 403, "Unauthorized payment verification.");

    if (order.status === "successful") {
      return res.json({ ok: true, idempotent: true, order });
    }

    const gw = getPaymentGateway();
    const now = new Date().toISOString();

    if (input.simulate_failure && order.is_simulated) {
      transaction(() => {
        run(
          "UPDATE payment_orders SET status='failed', updated_at=? WHERE id=?",
          now,
          order.id,
        );
        run(
          "INSERT INTO payment_transactions(id,order_id,booking_id,user_id,provider_id,provider_payment_id,provider_signature,amount_paise,status,failure_reason,is_simulated,created_at) VALUES(?,?,?,?,?,?,?,?, 'failed','Simulated bank decline test',?,?)",
          randomUUID(),
          order.id,
          order.booking_id,
          req.user.id,
          order.provider_id,
          input.provider_payment_id,
          input.provider_signature,
          order.total_amount_paise,
          order.is_simulated,
          now,
        );
      });
      return res.status(402).json({
        error: "Simulated payment declined. Retry checkout cleanly.",
        status: "failed",
      });
    }

    const validSig = gw.verifyPaymentSignature({
      providerOrderId: order.provider_order_id,
      providerPaymentId: input.provider_payment_id,
      signature: input.provider_signature,
    });
    ensure(validSig, 400, "Invalid payment provider signature.");

    const updated = transaction(() => {
      const duplicateTx = one(
        "SELECT id FROM payment_transactions WHERE provider_payment_id=?",
        input.provider_payment_id,
      );
      ensure(!duplicateTx, 409, "Payment reference already processed.");

      run(
        "UPDATE payment_orders SET status='successful', updated_at=? WHERE id=?",
        now,
        order.id,
      );
      run(
        "INSERT INTO payment_transactions(id,order_id,booking_id,user_id,provider_id,provider_payment_id,provider_signature,amount_paise,status,is_simulated,created_at) VALUES(?,?,?,?,?,?,?,?,'successful',?,?)",
        randomUUID(),
        order.id,
        order.booking_id,
        req.user.id,
        order.provider_id,
        input.provider_payment_id,
        input.provider_signature,
        order.total_amount_paise,
        order.is_simulated,
        now,
      );

      if (order.deposit_amount_paise > 0) {
        const dep = one(
          "SELECT * FROM deposit_records WHERE booking_id=?",
          order.booking_id,
        );
        if (dep) {
          run(
            "UPDATE deposit_records SET status='collected', deposit_amount_paise=?, total_demo_paise=?, updated_at=? WHERE booking_id=?",
            order.deposit_amount_paise,
            order.total_amount_paise,
            now,
            order.booking_id,
          );
        } else {
          run(
            "INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,updated_at,created_at) VALUES(?,?,?,?,?,?, 'collected',?,?,?)",
            randomUUID(),
            order.booking_id,
            req.user.id,
            order.charging_amount_paise,
            order.deposit_amount_paise,
            order.total_amount_paise,
            order.is_simulated,
            now,
            now,
          );
        }
      }

      if (order.charging_amount_paise > 0) {
        const existingSettle = one(
          "SELECT id FROM host_settlements WHERE booking_id=?",
          order.booking_id,
        );
        if (!existingSettle) {
          run(
            "INSERT INTO host_settlements(id,booking_id,host_id,gross_paise,platform_fee_paise,net_payout_paise,status,is_simulated,created_at,updated_at) VALUES(?,?,?,?,?,?,'ready',?,?,?)",
            randomUUID(),
            order.booking_id,
            order.host_id,
            order.charging_amount_paise,
            order.platform_fee_paise,
            order.host_net_paise,
            order.is_simulated,
            now,
            now,
          );
        }
      }

      notify(
        req.user.id,
        `Payment receipt ${order.receipt_number} confirmed for ${order.charger_name}.`,
        "payment",
        order.booking_id,
      );
      notify(
        order.host_id,
        `Booking payment recorded (${order.receipt_number}). Net host earnings queued after ${order.commission_bps / 100}% platform fee.`,
        "payment",
        order.booking_id,
      );
      auditSecurity(
        req.user.id,
        "payment.verified",
        "payment_order",
        order.id,
        `Verified payment ${order.receipt_number} (${order.is_simulated ? "SIMULATED" : "LIVE"} ₹${(order.total_amount_paise / 100).toFixed(2)})`,
      );
      return one("SELECT * FROM payment_orders WHERE id=?", order.id);
    });

    res.json({ ok: true, order: updated });
  });

  app.post("/api/payments/webhook", (req, res) => {
    const signature = String(req.get("x-razorpay-signature") || "");
    const rawBody = JSON.stringify(req.body || {});
    const gw = getPaymentGateway();
    if (!gw.verifyWebhookSignature(rawBody, signature)) {
      return res.status(401).json({ error: "Invalid webhook signature." });
    }

    const parsed = z
      .object({
        event_id: z.string().min(4),
        event: z.enum(["payment.captured", "payment.failed", "refund.processed"]),
        provider_order_id: z.string().min(4),
      })
      .parse(req.body);

    const dup = one(
      "SELECT id FROM payment_webhook_events WHERE provider_event_id=?",
      parsed.event_id,
    );
    if (dup) return res.json({ ok: true, idempotent: true });

    const now = new Date().toISOString();
    transaction(() => {
      const ord = one(
        "SELECT * FROM payment_orders WHERE provider_order_id=?",
        parsed.provider_order_id,
      );
      run(
        "INSERT INTO payment_webhook_events(id,provider_event_id,event_type,order_id,verified_signature,processed_at) VALUES(?,?,?,?,1,?)",
        randomUUID(),
        parsed.event_id,
        parsed.event,
        ord?.id || null,
        now,
      );
      if (ord) {
        const nextStatus =
          parsed.event === "payment.captured"
            ? "successful"
            : parsed.event === "payment.failed"
              ? "failed"
              : "refunded";
        run(
          "UPDATE payment_orders SET status=?, updated_at=? WHERE id=?",
          nextStatus,
          now,
          ord.id,
        );
      }
    });

    res.json({ ok: true });
  });

  app.get("/api/payments/:orderId/receipt", auth, (req: any, res) => {
    const ord = one(
      `SELECT po.*, b.start_at, b.end_at, c.name charger_name, c.area charger_area,
              c.host_id, u.name driver_name
       FROM payment_orders po
       JOIN bookings b ON b.id=po.booking_id
       JOIN chargers c ON c.id=b.charger_id
       JOIN users u ON u.id=po.user_id
       WHERE po.id=?`,
      req.params.orderId,
    );
    ensure(ord, 404, "Receipt not found.");
    ensure(
      ord.user_id === req.user.id ||
        ord.host_id === req.user.id ||
        req.user.role === "admin",
      403,
      "Unauthorized receipt access.",
    );
    const txs = all(
      "SELECT id,provider_id,provider_payment_id,amount_paise,status,is_simulated,created_at FROM payment_transactions WHERE order_id=?",
      ord.id,
    );
    res.json({ order: ord, transactions: txs });
  });

  app.get("/api/host/settlements", role("host", "admin"), (req: any, res) => {
    res.json(
      all(
        `SELECT hs.*, c.name charger_name, b.start_at
         FROM host_settlements hs
         JOIN bookings b ON b.id=hs.booking_id
         JOIN chargers c ON c.id=b.charger_id
         WHERE hs.host_id=?
         ORDER BY hs.created_at DESC`,
        req.user.id,
      ),
    );
  });

  app.get("/api/admin/payments", role("admin"), (_req, res) => {
    const orders = all(
      `SELECT po.*, u.name driver_name, c.name charger_name
       FROM payment_orders po
       JOIN users u ON u.id=po.user_id
       JOIN bookings b ON b.id=po.booking_id
       JOIN chargers c ON c.id=b.charger_id
       ORDER BY po.created_at DESC LIMIT 100`,
    );
    const settlements = all(
      `SELECT hs.*, u.name host_name, c.name charger_name
       FROM host_settlements hs
       JOIN users u ON u.id=hs.host_id
       JOIN bookings b ON b.id=hs.booking_id
       JOIN chargers c ON c.id=b.charger_id
       ORDER BY hs.created_at DESC LIMIT 100`,
    );
    const adjustments = all(
      `SELECT ba.*, u.name requester_name
       FROM billing_adjustments ba
       JOIN users u ON u.id=ba.requested_by
       ORDER BY ba.created_at DESC LIMIT 50`,
    );
    res.json({ orders, settlements, adjustments });
  });

  // ==========================================================================
  // 6. Two-Sided Verified Reviews & Moderation
  // ==========================================================================

  app.get("/api/chargers/:id/reviews", (req, res) => {
    const rows = all(
      `SELECT r.id, r.charger_id, r.reviewer_role, r.category_1, r.category_2,
              r.category_3, r.category_4, r.overall_rating, r.comment, r.created_at,
              u.name reviewer_name
       FROM booking_reviews r
       JOIN users u ON u.id=r.reviewer_id
       WHERE r.charger_id=? AND r.reviewer_role='driver' AND r.status='published'
       ORDER BY r.created_at DESC`,
      req.params.id,
    );
    const avg = rows.length
      ? Number(
          (
            rows.reduce((s, r) => s + r.overall_rating, 0) / rows.length
          ).toFixed(1),
        )
      : null;
    res.json({ average_rating: avg, count: rows.length, reviews: rows });
  });

  app.get("/api/bookings/:id/reviews", auth, (req: any, res) => {
    const b = one(
      "SELECT b.id, b.user_id, c.host_id FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      b.user_id === req.user.id ||
        b.host_id === req.user.id ||
        req.user.role === "admin",
      403,
      "Unauthorized.",
    );
    res.json(
      all(
        `SELECT r.*, u.name reviewer_name
         FROM booking_reviews r
         JOIN users u ON u.id=r.reviewer_id
         WHERE r.booking_id=?
         ORDER BY r.created_at DESC`,
        b.id,
      ),
    );
  });

  app.post("/api/bookings/:id/reviews", auth, authLimit, (req: any, res) => {
    const b = one(
      "SELECT b.*, c.host_id, c.name charger_name FROM bookings b JOIN chargers c ON c.id=b.charger_id WHERE b.id=?",
      req.params.id,
    );
    ensure(b, 404, "Booking not found.");
    ensure(
      b.user_id === req.user.id || b.host_id === req.user.id,
      403,
      "Only booking participants can submit a review.",
    );
    ensure(
      b.status === "completed",
      409,
      "Reviews are enabled only after the charging session is completed.",
    );

    const reviewerRole = b.user_id === req.user.id ? "driver" : "host";
    const revieweeId = reviewerRole === "driver" ? b.host_id : b.user_id;

    const input = z
      .object({
        category_1: z.number().int().min(1).max(5),
        category_2: z.number().int().min(1).max(5),
        category_3: z.number().int().min(1).max(5),
        category_4: z.number().int().min(1).max(5),
        overall_rating: z.number().int().min(1).max(5),
        comment: z.string().trim().max(600).optional().default(""),
      })
      .parse(req.body);

    const existing = one(
      "SELECT id FROM booking_reviews WHERE booking_id=? AND reviewer_id=?",
      b.id,
      req.user.id,
    );
    ensure(!existing, 409, "You have already reviewed this booking.");

    const revId = randomUUID();
    const now = new Date().toISOString();
    run(
      `INSERT INTO booking_reviews(
         id,booking_id,charger_id,reviewer_id,reviewee_id,reviewer_role,
         category_1,category_2,category_3,category_4,overall_rating,comment,status,created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'published',?)`,
      revId,
      b.id,
      b.charger_id,
      req.user.id,
      revieweeId,
      reviewerRole,
      input.category_1,
      input.category_2,
      input.category_3,
      input.category_4,
      input.overall_rating,
      input.comment,
      now,
    );
    notify(
      revieweeId,
      `You received a ${input.overall_rating}/5 review for booking at ${b.charger_name}.`,
      "booking",
      b.id,
    );
    auditSecurity(
      req.user.id,
      "review.submitted",
      "booking",
      b.id,
      `Submitted ${reviewerRole} review (${input.overall_rating}/5)`,
    );
    res.status(201).json({ id: revId, status: "published" });
  });

  app.post("/api/reviews/:id/flag", auth, (req: any, res) => {
    const r = one("SELECT * FROM booking_reviews WHERE id=?", req.params.id);
    ensure(r, 404, "Review not found.");
    const { reason } = z
      .object({ reason: z.string().trim().min(5).max(300) })
      .parse(req.body);
    run(
      "UPDATE booking_reviews SET status='flagged', flag_reason=? WHERE id=?",
      reason,
      r.id,
    );
    auditSecurity(
      req.user.id,
      "review.flagged",
      "review",
      r.id,
      `Review flagged for moderation: ${reason}`,
    );
    res.json({ ok: true, status: "flagged" });
  });

  app.post("/api/reviews/:id/appeal", auth, (req: any, res) => {
    const r = one("SELECT * FROM booking_reviews WHERE id=?", req.params.id);
    ensure(r, 404, "Review not found.");
    ensure(
      r.reviewer_id === req.user.id || r.reviewee_id === req.user.id,
      403,
      "Unauthorized appeal.",
    );
    const { reason } = z
      .object({ reason: z.string().trim().min(5).max(300) })
      .parse(req.body);
    run(
      "UPDATE booking_reviews SET status='flagged', appeal_reason=? WHERE id=?",
      reason,
      r.id,
    );
    res.json({ ok: true, status: "flagged" });
  });

  app.get("/api/admin/reviews", role("admin"), (_req, res) => {
    res.json(
      all(
        `SELECT r.*, u.name reviewer_name, c.name charger_name
         FROM booking_reviews r
         JOIN users u ON u.id=r.reviewer_id
         JOIN chargers c ON c.id=r.charger_id
         ORDER BY CASE WHEN r.status='flagged' THEN 0 ELSE 1 END, r.created_at DESC`,
      ),
    );
  });

  app.post("/api/admin/reviews/:id/moderate", role("admin"), (req: any, res) => {
    const { status } = z
      .object({ status: z.enum(["published", "hidden", "removed"]) })
      .parse(req.body);
    const r = one("SELECT id FROM booking_reviews WHERE id=?", req.params.id);
    ensure(r, 404, "Review not found.");
    run(
      "UPDATE booking_reviews SET status=?, moderated_by=? WHERE id=?",
      status,
      req.user.id,
      r.id,
    );
    auditSecurity(
      req.user.id,
      `review.moderated_${status}`,
      "review",
      r.id,
      `Admin set review status to ${status}`,
    );
    res.json({ ok: true, status });
  });

  // ==========================================================================
  // 7. Notifications Read State
  // ==========================================================================

  app.patch("/api/notifications/:id/read", auth, (req: any, res) => {
    const r = run(
      "UPDATE notifications SET read_at=? WHERE id=? AND user_id=?",
      new Date().toISOString(),
      req.params.id,
      req.user.id,
    );
    ensure(r.changes > 0, 404, "Notification not found.");
    res.json({ ok: true });
  });

  app.patch("/api/notifications/read-all", auth, (req: any, res) => {
    run(
      "UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL",
      new Date().toISOString(),
      req.user.id,
    );
    res.json({ ok: true });
  });

  // ==========================================================================
  // 8. Admin Operations Overview, DB Backup & Optional Ideathon Demo Mode
  // ==========================================================================

  app.get("/api/admin/overview", role("admin"), (_req, res) => {
    const totalUsers = one("SELECT count(*) c FROM users").c;
    const verifiedUsers = one(
      "SELECT count(*) c FROM identity_verifications WHERE status='verified' AND mobile_verified=1",
    ).c;
    const activeHosts = one(
      "SELECT count(DISTINCT host_id) c FROM chargers WHERE status='approved' AND suspended=0",
    ).c;
    const approvedChargers = one(
      "SELECT count(*) c FROM chargers WHERE status='approved'",
    ).c;
    const pendingChargers = one(
      "SELECT count(*) c FROM chargers WHERE status='pending'",
    ).c;
    const pendingBookings = one(
      "SELECT count(*) c FROM bookings WHERE status='pending_approval'",
    ).c;
    const activeSessions = one(
      "SELECT count(*) c FROM bookings WHERE status='charging'",
    ).c;
    const completedSessions = one(
      "SELECT count(*) c FROM bookings WHERE status='completed'",
    ).c;
    const openDisputes = one(
      "SELECT count(*) c FROM disputes WHERE status NOT IN ('resolved','rejected')",
    ).c;
    const suspendedAccounts = one(
      "SELECT count(*) c FROM users WHERE suspended=1",
    ).c;
    const suspendedChargers = one(
      "SELECT count(*) c FROM chargers WHERE suspended=1",
    ).c;
    const openSafetyReports = one(
      "SELECT count(*) c FROM safety_reports WHERE status IN ('open','under_review')",
    ).c;
    const recordedKwh =
      one("SELECT COALESCE(sum(energy_kwh),0) s FROM charging_sessions").s || 0;
    const demoPaymentTotalPaise =
      one(
        "SELECT COALESCE(sum(total_amount_paise),0) s FROM payment_orders WHERE status='successful' AND is_simulated=1",
      ).s || 0;
    const livePaymentTotalPaise =
      one(
        "SELECT COALESCE(sum(total_amount_paise),0) s FROM payment_orders WHERE status='successful' AND is_simulated=0",
      ).s || 0;
    const solarSessionsKwh =
      one(
        `SELECT COALESCE(sum(cs.energy_kwh),0) s
         FROM charging_sessions cs
         JOIN bookings b ON b.id=cs.booking_id
         JOIN chargers c ON c.id=b.charger_id
         WHERE c.solar=1`,
      ).s || 0;
    const pendingAdjustments = one(
      "SELECT count(*) c FROM billing_adjustments WHERE status='pending'",
    ).c;
    const flaggedMeterReadings = one(
      "SELECT count(*) c FROM meter_log WHERE plausibility_flag != 'normal'",
    ).c;

    res.json({
      totalUsers,
      verifiedUsers,
      activeHosts,
      approvedChargers,
      pendingChargers,
      pendingBookings,
      activeSessions,
      completedSessions,
      openDisputes,
      suspendedAccounts,
      suspendedChargers,
      openSafetyReports,
      recordedKwh: Number(recordedKwh.toFixed(2)),
      demoPaymentTotalPaise,
      livePaymentTotalPaise,
      estimatedSolarAvoidedKg: Number((solarSessionsKwh * 0.45 * 0.71).toFixed(2)),
      pendingAdjustments,
      flaggedMeterReadings,
      architecture: "Single-instance SQLite WAL with repository boundaries",
    });
  });

  app.post("/api/admin/system/backup", role("admin"), (req: any, res) => {
    const dbPath = process.env.DATABASE_PATH || "./data/voltghar-live.db";
    if (dbPath === ":memory:") {
      return res.json({
        ok: true,
        mode: "in_memory",
        note: "In-memory test database active; file backup skipped.",
      });
    }
    const backupDir = resolve("data/backups");
    mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = resolve(backupDir, `nxtcharge-${stamp}.sqlite`).replace(
      /\\/g,
      "/",
    );
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}';`);
    auditSecurity(
      req.user.id,
      "system.db_backup",
      "database",
      stamp,
      `Created clean SQLite backup snapshot nxtcharge-${stamp}.sqlite`,
    );
    res.json({ ok: true, filename: `nxtcharge-${stamp}.sqlite` });
  });

  app.post("/api/admin/demo/seed", role("admin"), (req: any, res) => {
    ensure(
      process.env.NODE_ENV !== "production" ||
        process.env.ENABLE_DEMO_SEED === "true",
      403,
      "Demonstration seeding is disabled in strict production environments.",
    );

    const existingDemo = one(
      "SELECT id FROM users WHERE email='demo-driver@nxtcharge.local'",
    );
    if (existingDemo) {
      return res.json({ ok: true, alreadySeeded: true });
    }

    const demoPass = process.env.SEED_PASSWORD || "demo-ideathon-2026";
    const now = new Date().toISOString();
    const hostId = randomUUID();
    const driverId = randomUUID();
    const chApproved = randomUUID();
    const chPending = randomUUID();
    const vehId = randomUUID();
    const bkDone = randomUUID();
    const bkConfirmed = randomUUID();
    const bkPending = randomUUID();
    const dispId = randomUUID();

    transaction(() => {
      run(
        "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
        hostId,
        "Demo Homeowner (Kiran)",
        "demo-host@nxtcharge.local",
        hashPassword(demoPass),
        "host",
        now,
      );
      run(
        "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
        driverId,
        "Demo EV Driver (Meera)",
        "demo-driver@nxtcharge.local",
        hashPassword(demoPass),
        "driver",
        now,
      );

      for (const [uid, fn, ref] of [
        [hostId, "Demo Homeowner (Kiran)", "DEMO-HOST-9001"],
        [driverId, "Demo EV Driver (Meera)", "DEMO-DRV-9002"],
      ]) {
        run(
          `INSERT INTO identity_verifications(id,user_id,full_name,mobile_masked,mobile_verified,mobile_verified_at,gov_id_type,gov_id_masked,provider_id,provider_name,provider_reference,is_demo,consent_accepted,consent_at,status,status_reason,verified_at)
           VALUES(?,?,?,?,1,?,'demo_aadhaar','XXXX-XXXX-DEMO','nxtcharge_demo_kyc','NXTCharge Demo KYC',?,1,1,?,'verified','Synthetic ideathon demo account',?)`,
          randomUUID(),
          uid,
          fn,
          "+91 ••••••9001",
          now,
          ref,
          now,
          now,
        );
      }

      run(
        `INSERT INTO chargers(id,host_id,name,area,address,lat,lng,connector,kw,price,solar,solar_capacity_kw,solar_window_start,solar_window_end,solar_source,open_hour,close_hour,instructions,status,enabled,location_type,checklist_no_living_access,checklist_visitor_suitable,checklist_permission_confirmed,checklist_instructions_accurate,checklist_electrical_safety,require_deposit,deposit_amount_paise)
         VALUES(?,?,?,?,?,?,?,?,?,?,1,5.2,9,16,'self_reported',6,23,?,'approved',1,'dedicated_parking',1,1,1,1,'satisfied',1,20000)`,
        chApproved,
        hostId,
        "[DEMO] HSR Solar Garage AC",
        "HSR Layout, Bengaluru",
        "14 27th Main, HSR Sector 1",
        12.9121,
        77.6446,
        "Type 2",
        7.4,
        950,
        "Gate code verified at arrival window.",
      );
      run(
        "INSERT INTO charger_safety_inspections(id,charger_id,manufacturer,model,rated_power_kw,connector_type,installation_location,professional_inspection_status,safety_equipment_status,earthing_status,emergency_contact,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        randomUUID(),
        chApproved,
        "ABB",
        "Terra AC W7",
        7.4,
        "Type 2",
        "Covered carport",
        "verified_by_electrician",
        "32A MCB + 30mA RCBO",
        "verified",
        "+91 9800000001",
        now,
      );

      run(
        `INSERT INTO chargers(id,host_id,name,area,address,lat,lng,connector,kw,price,solar,open_hour,close_hour,instructions,status,enabled,location_type,checklist_no_living_access,checklist_visitor_suitable,checklist_permission_confirmed,checklist_instructions_accurate,checklist_electrical_safety)
         VALUES(?,?,?,?,?,?,?,?,?,?,0,7,22,?,'pending',1,'separate_garage',1,1,1,1,'awaiting_verification')`,
        chPending,
        hostId,
        "[DEMO] Pending Review Drive-In",
        "Koramangala",
        "88 4th Block, Koramangala",
        12.9352,
        77.6245,
        "Type 2",
        3.3,
        850,
        "Side gate entry.",
      );

      run(
        `INSERT INTO vehicles(id,user_id,name,registration_number,manufacturer,model,vehicle_type,connector,max_kw,verification_status,verification_method,is_gov_verified,verified_at,created_at)
         VALUES(?,?,?,?,?,?,?,?,?,'verified','format_check',0,?,?)`,
        vehId,
        driverId,
        "Tata Nexon EV [DEMO]",
        "KA 01 EV 2026",
        "Tata Motors",
        "Nexon EV",
        "SUV EV",
        "Type 2",
        7.2,
        now,
        now,
      );

      const yesterdayStart = new Date(Date.now() - 86400000).toISOString();
      const yesterdayEnd = new Date(Date.now() - 82800000).toISOString();
      const tom = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

      run(
        "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,created_at) VALUES(?,?,?,?,?,?,'completed',950,'USED','',?)",
        bkDone,
        driverId,
        chApproved,
        vehId,
        yesterdayStart,
        yesterdayEnd,
        now,
      );
      run(
        "INSERT INTO charging_sessions(id,booking_id,started_at,ended_at,energy_kwh,source,cost_paise) VALUES(?,?,?, ?,6.4,'metered',6080)",
        randomUUID(),
        bkDone,
        yesterdayStart,
        yesterdayEnd,
      );
      run(
        "INSERT INTO meter_log(booking_id,opening,closing,measurement_source,rated_charger_kw,vehicle_max_kw,session_duration_minutes,plausibility_flag,locked_finalized) VALUES(?,100,106.4,'host_entered_meter_readings',7.4,7.2,60,'normal',1)",
        bkDone,
      );
      run(
        "INSERT INTO payment_orders(id,booking_id,user_id,provider_id,provider_order_id,idempotency_key,purpose,charging_amount_paise,deposit_amount_paise,total_amount_paise,platform_fee_paise,host_net_paise,commission_bps,status,is_simulated,receipt_number,created_at,updated_at) VALUES(?,?,?,'nxtcharge_demo_pay','order_demo_seed01','idem_demo_seed01','charging',6080,0,6080,426,5654,700,'successful',1,'RCP-DEMO-202601',?,?)",
        randomUUID(),
        bkDone,
        driverId,
        now,
        now,
      );

      run(
        "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,code_nonce,created_at) VALUES(?,?,?,?,?,?,'confirmed',950,'DEMO','',?,?)",
        bkConfirmed,
        driverId,
        chApproved,
        vehId,
        tom + "T10:00:00+05:30",
        tom + "T12:00:00+05:30",
        "demo-nonce",
        now,
      );

      run(
        "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,expires_at,created_at) VALUES(?,?,?,?,?,?,'pending_approval',950,'','',?,?)",
        bkPending,
        driverId,
        chApproved,
        vehId,
        tom + "T14:00:00+05:30",
        tom + "T16:00:00+05:30",
        new Date(Date.now() + 3600000).toISOString(),
        now,
      );

      run(
        `INSERT INTO disputes(id,reference_no,booking_id,charger_id,raised_by,against_user_id,category,description,incident_at,claimed_loss_paise,requested_resolution,contact_preference,status,priority,created_at,updated_at)
         VALUES(?,'DSP-2026-DEMO01',?,?,?,?,'incorrect_electricity_billing','[DEMO] Sample dispute demonstrating meter reconciliation & neutral admin investigation workflow.',?,1500,'billing_correction','in_app','under_review','normal',?,?)`,
        dispId,
        bkDone,
        chApproved,
        driverId,
        hostId,
        now,
        now,
        now,
      );

      auditSecurity(
        req.user.id,
        "system.demo_seeded",
        "system",
        "demo",
        "Optional clearly-labelled Ideathon demonstration dataset seeded",
      );
    });

    res.status(201).json({ ok: true });
  });

  function ensureDemoSandboxForUser(targetUser: {
    id: string;
    name: string;
    role: string;
  }) {
    const now = new Date().toISOString();
    const demoPass = process.env.SEED_PASSWORD || "demo-ideathon-2026";

    return transaction(() => {
      // Ensure counterparty Demo Host exists
      let demoHost = one(
        "SELECT * FROM users WHERE email='demo-host@nxtcharge.local'",
      );
      if (!demoHost) {
        const hId = randomUUID();
        run(
          "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
          hId,
          "Demo Homeowner (Kiran)",
          "demo-host@nxtcharge.local",
          hashPassword(demoPass),
          "host",
          now,
        );
        demoHost = one("SELECT * FROM users WHERE id=?", hId);
      }

      // Ensure counterparty Demo Driver exists
      let demoDriver = one(
        "SELECT * FROM users WHERE email='demo-driver@nxtcharge.local'",
      );
      if (!demoDriver) {
        const dId = randomUUID();
        run(
          "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
          dId,
          "Demo EV Driver (Meera)",
          "demo-driver@nxtcharge.local",
          hashPassword(demoPass),
          "driver",
          now,
        );
        demoDriver = one("SELECT * FROM users WHERE id=?", dId);
      }

      // Ensure demo KYC verified for demo counterparties + target user (so features work immediately)
      for (const uRow of [demoHost, demoDriver, targetUser]) {
        const iv = one(
          "SELECT id FROM identity_verifications WHERE user_id=?",
          uRow.id,
        );
        if (!iv) {
          run(
            `INSERT INTO identity_verifications(id,user_id,full_name,mobile_masked,mobile_verified,mobile_verified_at,gov_id_type,gov_id_masked,provider_id,provider_name,provider_reference,is_demo,consent_accepted,consent_at,status,status_reason,verified_at)
             VALUES(?,?,?,?,1,?,'demo_aadhaar','XXXX-XXXX-DEMO','nxtcharge_demo_kyc','NXTCharge Demo KYC',?,1,1,?,'verified','Sandbox quickstart verification',?)`,
            randomUUID(),
            uRow.id,
            uRow.name,
            "+91 ••••••9001",
            now,
            `DEMO-${uRow.id.slice(0, 6).toUpperCase()}`,
            now,
            now,
          );
        } else {
          run(
            "UPDATE identity_verifications SET status='verified', mobile_verified=1, verified_at=COALESCE(verified_at, ?) WHERE user_id=?",
            now,
            uRow.id,
          );
        }
      }

      const driverUser =
        targetUser.role === "driver" ? targetUser : demoDriver;
      const hostUser = targetUser.role === "host" ? targetUser : demoHost;

      // Ensure host has 2 approved chargers (1 solar+deposit, 1 for active charging)
      const hostChargers = all(
        "SELECT * FROM chargers WHERE host_id=? AND status='approved' AND suspended=0",
        hostUser.id,
      );
      let chargerA = hostChargers[0];
      let chargerB = hostChargers[1];

      if (!chargerA) {
        const cid = randomUUID();
        run(
          `INSERT INTO chargers(id,host_id,name,area,address,lat,lng,connector,kw,price,solar,solar_capacity_kw,solar_window_start,solar_window_end,solar_source,open_hour,close_hour,instructions,status,enabled,location_type,checklist_no_living_access,checklist_visitor_suitable,checklist_permission_confirmed,checklist_instructions_accurate,checklist_electrical_safety,require_deposit,deposit_amount_paise)
           VALUES(?,?,?,?,?,?,?,?,?,?,1,5.2,9,16,'self_reported',6,23,?,'approved',1,'dedicated_parking',1,1,1,1,'satisfied',1,20000)`,
          cid,
          hostUser.id,
          "[DEMO] HSR Solar Bay + Deposit",
          "HSR Layout, Bengaluru",
          "14 27th Main, HSR Sector 1",
          12.9121,
          77.6446,
          "Type 2",
          7.4,
          1000,
          "Covered bay A1 — ring gate bell 2 on arrival.",
        );
        run(
          "INSERT INTO charger_safety_inspections(id,charger_id,manufacturer,model,rated_power_kw,connector_type,installation_location,professional_inspection_status,safety_equipment_status,earthing_status,emergency_contact,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
          randomUUID(),
          cid,
          "ABB",
          "Terra AC W7",
          7.4,
          "Type 2",
          "Covered carport",
          "verified_by_electrician",
          "32A MCB + 30mA RCBO",
          "verified",
          "+91 9800000001",
          now,
        );
        chargerA = one("SELECT * FROM chargers WHERE id=?", cid);
      }

      if (!chargerB) {
        const cidB = randomUUID();
        run(
          `INSERT INTO chargers(id,host_id,name,area,address,lat,lng,connector,kw,price,solar,solar_capacity_kw,solar_window_start,solar_window_end,solar_source,open_hour,close_hour,instructions,status,enabled,location_type,checklist_no_living_access,checklist_visitor_suitable,checklist_permission_confirmed,checklist_instructions_accurate,checklist_electrical_safety,require_deposit,deposit_amount_paise)
           VALUES(?,?,?,?,?,?,?,?,?,?,1,4.0,9,16,'self_reported',6,23,?,'approved',1,'separate_garage',1,1,1,1,'satisfied',1,20000)`,
          cidB,
          hostUser.id,
          "[DEMO] Indiranagar Active Charger",
          "Indiranagar, Bengaluru",
          "22 100ft Road Side Lane, Indiranagar",
          12.9718,
          77.6412,
          "Type 2",
          7.4,
          1100,
          "Park beside side porch isolator.",
        );
        run(
          "INSERT INTO charger_safety_inspections(id,charger_id,manufacturer,model,rated_power_kw,connector_type,installation_location,professional_inspection_status,safety_equipment_status,earthing_status,emergency_contact,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
          randomUUID(),
          cidB,
          "Tata Power",
          "EZ Home 7.4kW",
          7.4,
          "Type 2",
          "Side porch",
          "verified_by_electrician",
          "MCB + RCCB 30mA",
          "verified",
          "+91 9800000002",
          now,
        );
        chargerB = one("SELECT * FROM chargers WHERE id=?", cidB);
      }

      // Ensure driver has a verified Type 2 EV
      let veh = one(
        "SELECT * FROM vehicles WHERE user_id=? AND connector=? AND verification_status='verified'",
        driverUser.id,
        chargerA.connector,
      );
      if (!veh) {
        const vid = randomUUID();
        run(
          `INSERT INTO vehicles(id,user_id,name,registration_number,manufacturer,model,vehicle_type,connector,max_kw,verification_status,verification_method,is_gov_verified,verified_at,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,'verified','format_check',0,?,?)`,
          vid,
          driverUser.id,
          "Tata Nexon EV [DEMO]",
          "KA 01 EV 2026",
          "Tata Motors",
          "Nexon EV",
          "SUV EV",
          chargerA.connector,
          7.2,
          now,
          now,
        );
        veh = one("SELECT * FROM vehicles WHERE id=?", vid);
      }

      // 1) Confirmed booking inside arrival window (for arrival code, before-inspection, Pay / Receipt, & Raise Dispute)
      const bkConfirmed = randomUUID();
      const confStart = new Date(Date.now() + 15 * 60000).toISOString();
      const confEnd = new Date(Date.now() + 135 * 60000).toISOString();
      const hasActiveConf = one(
        "SELECT id FROM bookings WHERE charger_id=? AND status IN ('confirmed','pending_approval') AND start_at<? AND end_at>?",
        chargerA.id,
        confEnd,
        confStart,
      );
      if (!hasActiveConf) {
        const nonce = randomBytes(16).toString("hex");
        const code = deriveArrivalCode(bkConfirmed, driverUser.id, nonce, 1);
        const aHash = hashArrivalCode(bkConfirmed, nonce, 1, code);
        run(
          `INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,code_nonce,code_version,created_at)
           VALUES(?,?,?,?,?,?,'confirmed',?,?,'',?,1,?)`,
          bkConfirmed,
          driverUser.id,
          chargerA.id,
          veh.id,
          confStart,
          confEnd,
          chargerA.price,
          aHash,
          nonce,
          now,
        );
        run(
          "INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,updated_at,created_at) VALUES(?,?,?,?,?,?,'pending',1,?,?)",
          randomUUID(),
          bkConfirmed,
          driverUser.id,
          Math.round(2 * chargerA.kw * chargerA.price),
          20000,
          Math.round(2 * chargerA.kw * chargerA.price) + 20000,
          now,
          now,
        );
      }

      // 2) Active Charging Session (on chargerB -> lets user inspect Monitor, OCPP Planned banner, After-inspection, Raise Dispute!)
      const hasActiveCharging = one(
        "SELECT id FROM bookings WHERE charger_id=? AND status='charging'",
        chargerB.id,
      );
      if (!hasActiveCharging) {
        const bkCharging = randomUUID();
        const chgStart = new Date(Date.now() - 35 * 60000).toISOString();
        const chgEnd = new Date(Date.now() + 90 * 60000).toISOString();
        run(
          "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,code_used_at,created_at) VALUES(?,?,?,?,?,?,'charging',?,'USED','',?,?)",
          bkCharging,
          driverUser.id,
          chargerB.id,
          veh.id,
          chgStart,
          chgEnd,
          chargerB.price,
          chgStart,
          now,
        );
        run(
          "INSERT INTO charging_sessions(id,booking_id,started_at,source) VALUES(?,?,?,'metered')",
          randomUUID(),
          bkCharging,
          chgStart,
        );
        run(
          "INSERT INTO meter_log(booking_id,opening,measurement_source,rated_charger_kw,vehicle_max_kw) VALUES(?,240,'host_entered_meter_readings',?,?)",
          bkCharging,
          chargerB.kw,
          veh.max_kw,
        );
        const beforeId = randomUUID();
        run(
          "INSERT INTO charging_inspections(id,booking_id,charger_id,submitted_by,phase,charger_condition,cable_condition,connector_condition,area_condition,visible_damage,newly_observed_damage,meter_reading,notes,submitted_at) VALUES(?,?,?,?,'before','excellent','good','excellent','Clean dry bay',0,0,240,'Pre-session demo check recorded cleanly',?)",
          beforeId,
          bkCharging,
          chargerB.id,
          hostUser.id,
          chgStart,
        );
        run(
          "INSERT INTO inspection_confirmations(id,inspection_id,booking_id,user_id,status,note,confirmed_at) VALUES(?,?,?,?,'confirmed','Verified clean before charging',?)",
          randomUUID(),
          beforeId,
          bkCharging,
          driverUser.id,
          chgStart,
        );
        run(
          "INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,updated_at,created_at) VALUES(?,?,?,?,?,?,'collected',1,?,?)",
          randomUUID(),
          bkCharging,
          driverUser.id,
          12000,
          20000,
          32000,
          now,
          now,
        );
      }

      // 3) Completed Booking (for Pay / Receipt, Rate station, After-inspection & Raise Dispute!)
      const bkDone = randomUUID();
      const yStart = new Date(Date.now() - 86400000).toISOString();
      const yEnd = new Date(Date.now() - 82800000).toISOString();
      run(
        "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,created_at) VALUES(?,?,?,?,?,?,'completed',?,'USED','',?)",
        bkDone,
        driverUser.id,
        chargerA.id,
        veh.id,
        yStart,
        yEnd,
        chargerA.price,
        now,
      );
      run(
        "INSERT INTO charging_sessions(id,booking_id,started_at,ended_at,energy_kwh,source,cost_paise) VALUES(?,?,?, ?,6.4,'metered',?)",
        randomUUID(),
        bkDone,
        yStart,
        yEnd,
        Math.round(6.4 * chargerA.price),
      );
      run(
        "INSERT INTO meter_log(booking_id,opening,closing,measurement_source,rated_charger_kw,vehicle_max_kw,session_duration_minutes,plausibility_flag,locked_finalized) VALUES(?,100,106.4,'host_entered_meter_readings',?,?,60,'normal',1)",
        bkDone,
        chargerA.kw,
        veh.max_kw,
      );
      const doneBeforeId = randomUUID();
      run(
        "INSERT INTO charging_inspections(id,booking_id,charger_id,submitted_by,phase,charger_condition,cable_condition,connector_condition,area_condition,visible_damage,newly_observed_damage,meter_reading,notes,submitted_at) VALUES(?,?,?,?,'before','good','good','good','Covered porch bay',0,0,100,'Recorded before completed demo session',?)",
        doneBeforeId,
        bkDone,
        chargerA.id,
        hostUser.id,
        yStart,
      );
      run(
        "INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,updated_at,created_at) VALUES(?,?,?,?,?,?,'collected',1,?,?)",
        randomUUID(),
        bkDone,
        driverUser.id,
        Math.round(6.4 * chargerA.price),
        20000,
        Math.round(6.4 * chargerA.price) + 20000,
        now,
        now,
      );

      // 4) Pending approval booking (future non-overlapping slot)
      const tomOffset =
        Date.now() + (2 + Math.floor(Math.random() * 14)) * 86400000;
      const tomStr = new Date(tomOffset).toISOString().slice(0, 10);
      const pendStart = tomStr + "T14:00:00+05:30";
      const pendEnd = tomStr + "T16:00:00+05:30";
      if (
        !one(
          "SELECT id FROM bookings WHERE charger_id=? AND status IN ('pending_approval','confirmed','charging') AND start_at<? AND end_at>?",
          chargerA.id,
          pendEnd,
          pendStart,
        )
      ) {
        run(
          "INSERT INTO bookings(id,user_id,charger_id,vehicle_id,start_at,end_at,status,rate,access_hash,access_code,expires_at,created_at) VALUES(?,?,?,?,?,?,'pending_approval',?,'PENDING_APPROVAL','',?,?)",
          randomUUID(),
          driverUser.id,
          chargerA.id,
          veh.id,
          pendStart,
          pendEnd,
          chargerA.price,
          new Date(Date.now() + 3600000).toISOString(),
          now,
        );
      }

      notify(
        targetUser.id,
        "Loaded demo bookings (Confirmed, Active Charging, Completed & Pending) ready for checkout, inspections & disputes.",
        "booking",
        bkDone,
      );

      return { demoDriver: demoDriver, demoHost: demoHost };
    });
  }

  app.post("/api/demo/quickstart", auth, (req: any, res) => {
    ensure(
      process.env.NODE_ENV !== "production" ||
        process.env.ENABLE_DEMO_SEED === "true",
      403,
      "Demonstration quickstart is disabled in strict production environments.",
    );
    ensureDemoSandboxForUser(req.user);
    res.status(201).json({ ok: true });
  });

  app.post("/api/auth/demo-login", (req: any, res) => {
    ensure(
      process.env.NODE_ENV !== "production" ||
        process.env.ENABLE_DEMO_SEED === "true",
      403,
      "One-click demonstration login is disabled in strict production environments.",
    );
    const { role: targetRole } = z
      .object({ role: z.enum(["driver", "host", "admin"]) })
      .parse(req.body);

    const demoPass = process.env.SEED_PASSWORD || "demo-ideathon-2026";
    const now = new Date().toISOString();

    if (targetRole === "admin") {
      let adm = one("SELECT * FROM users WHERE role='admin' LIMIT 1");
      if (!adm) {
        const aid = randomUUID();
        run(
          "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
          aid,
          "Demo Administrator",
          "demo-admin@nxtcharge.local",
          hashPassword(demoPass),
          "admin",
          now,
        );
        adm = one("SELECT * FROM users WHERE id=?", aid);
      }
      const sessionUser = issueSession ? issueSession(res, adm, req) : adm;
      return res.json({ user: sessionUser });
    }

    const email =
      targetRole === "host"
        ? "demo-host@nxtcharge.local"
        : "demo-driver@nxtcharge.local";
    let account = one("SELECT * FROM users WHERE email=?", email);
    if (!account) {
      const uid = randomUUID();
      run(
        "INSERT INTO users(id,name,email,password,role,email_verified,email_verified_at,is_demo) VALUES(?,?,?,?,?,1,?,1)",
        uid,
        targetRole === "host"
          ? "Demo Homeowner (Kiran)"
          : "Demo EV Driver (Meera)",
        email,
        hashPassword(demoPass),
        targetRole,
        now,
      );
      account = one("SELECT * FROM users WHERE id=?", uid);
    }

    ensureDemoSandboxForUser(account);
    const sessionUser = issueSession ? issueSession(res, account, req) : account;
    res.json({ user: sessionUser });
  });
}
