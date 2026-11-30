import type { Express } from "express";
import { randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { all, one, run, transaction } from "./db.ts";
import { AppError, ensure, evaluateMeterPlausibility } from "./domain.ts";
import {
  DEFAULT_RETENTION_DAYS,
  detectValidatedFileType,
  getEvidenceStorage,
  stripMetadataFromBuffer,
} from "./evidenceStorage.ts";
import { getSmartChargerGateway } from "./ocppIntegration.ts";

type RouteDeps = {
  auth: any;
  role: (...roles: string[]) => any;
  authLimit: any;
  notify: (userId: string, message: string) => void;
  auditSecurity: (
    actorId: string | null,
    eventType: string,
    targetType: string,
    targetId: string,
    summary: string,
    metadata?: Record<string, unknown>,
  ) => void;
};

export const DISPUTE_CATEGORIES = [
  "charger_damage",
  "charging_cable_damage",
  "connector_damage",
  "property_damage",
  "unauthorized_access",
  "incorrect_electricity_billing",
  "unsafe_charging_equipment",
  "payment_issue",
  "inappropriate_behavior",
  "other_issue",
] as const;

export const REQUESTED_RESOLUTIONS = [
  "investigation",
  "billing_correction",
  "refund",
  "damage_compensation",
  "safety_action",
  "other_resolution",
] as const;

function getBookingParticipants(bookingId: string) {
  return one(
    `SELECT b.*, c.host_id, c.name charger_name, c.kw charger_kw, c.connector charger_connector,
            c.area charger_area, c.require_deposit, c.deposit_amount_paise, c.suspended charger_suspended
     FROM bookings b
     JOIN chargers c ON c.id=b.charger_id
     WHERE b.id=?`,
    bookingId,
  );
}

function assertBookingParticipantOrAdmin(bookingId: string, user: any) {
  const b = getBookingParticipants(bookingId);
  ensure(b, 404, "Booking not found.");
  ensure(
    b.user_id === user.id || b.host_id === user.id || user.role === "admin",
    403,
    "You are not authorized to access this booking's protection records.",
  );
  return b;
}

function sanitizeEvidenceRow(e: any) {
  return {
    id: e.id,
    booking_id: e.booking_id,
    inspection_id: e.inspection_id,
    dispute_id: e.dispute_id,
    uploaded_by: e.uploaded_by,
    uploader_name: e.uploader_name,
    category: e.category,
    original_name: e.original_name,
    mime_type: e.mime_type,
    size_bytes: e.size_bytes,
    sha256: e.sha256,
    metadata_stripped: Boolean(e.metadata_stripped),
    storage_backend: e.storage_backend,
    retention_until: e.retention_until,
    created_at: e.created_at,
    download_url: `/api/evidence/${e.id}/download`,
  };
}

export function registerDamageProtectionRoutes(app: Express, deps: RouteDeps) {
  const { auth, role, notify, auditSecurity } = deps;
  const authLimit = rateLimit({
    windowMs: 60000,
    limit: 200,
    standardHeaders: true,
    legacyHeaders: false,
  });

  // ==========================================================================
  // 1. Private Evidence Upload & Authenticated Download
  // ==========================================================================

  app.post("/api/evidence", auth, authLimit, (req: any, res) => {
    const b = z
      .object({
        category: z.enum([
          "before_photo",
          "after_photo",
          "meter_photo",
          "damage_photo",
          "supporting_document",
        ]),
        original_name: z.string().trim().min(1).max(160),
        data_base64: z.string().min(16),
        booking_id: z.string().optional(),
        inspection_id: z.string().optional(),
        dispute_id: z.string().optional(),
      })
      .parse(req.body);

    if (b.booking_id) {
      assertBookingParticipantOrAdmin(b.booking_id, req.user);
    }
    if (b.dispute_id) {
      const disp = one("SELECT * FROM disputes WHERE id=?", b.dispute_id);
      ensure(disp, 404, "Dispute not found.");
      ensure(
        disp.raised_by === req.user.id ||
        disp.against_user_id === req.user.id ||
        req.user.role === "admin",
        403,
        "You cannot attach evidence to another user's dispute.",
      );
    }

    const base64Payload = b.data_base64.includes(",")
      ? b.data_base64.split(",").pop() || ""
      : b.data_base64;

    const rawBuf = Buffer.from(base64Payload, "base64");
    const { mimeType, ext } = detectValidatedFileType(rawBuf);

    if (b.category !== "supporting_document" && mimeType === "application/pdf") {
      throw new AppError(
        400,
        "Photo evidence categories accept JPEG, PNG, or WebP images only.",
      );
    }

    const { cleanBuffer, stripped } = stripMetadataFromBuffer(rawBuf, mimeType);
    const storage = getEvidenceStorage();
    const stored = storage.save(cleanBuffer, ext);
    const id = randomUUID();
    const now = new Date();
    const retentionUntil = new Date(
      now.getTime() + DEFAULT_RETENTION_DAYS * 86400000,
    ).toISOString();
    const createdAt = now.toISOString();

    run(
      `INSERT INTO evidence_attachments(
         id,booking_id,inspection_id,dispute_id,uploaded_by,category,original_name,
         safe_filename,mime_type,size_bytes,sha256,metadata_stripped,storage_backend,
         retention_until,created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      b.booking_id || null,
      b.inspection_id || null,
      b.dispute_id || null,
      req.user.id,
      b.category,
      b.original_name.replace(/[^\w.\- ]+/g, "_").slice(0, 120),
      stored.safeFilename,
      mimeType,
      stored.sizeBytes,
      stored.sha256,
      Number(stripped),
      stored.storageBackend,
      retentionUntil,
      createdAt,
    );

    auditSecurity(
      req.user.id,
      "evidence.uploaded",
      "evidence",
      id,
      `Private evidence uploaded (${b.category}, ${mimeType}, ${stored.sizeBytes} bytes)`,
      { sha256: stored.sha256 },
    );

    res.status(201).json(
      sanitizeEvidenceRow({
        id,
        booking_id: b.booking_id || null,
        inspection_id: b.inspection_id || null,
        dispute_id: b.dispute_id || null,
        uploaded_by: req.user.id,
        uploader_name: req.user.name,
        category: b.category,
        original_name: b.original_name,
        mime_type: mimeType,
        size_bytes: stored.sizeBytes,
        sha256: stored.sha256,
        metadata_stripped: stripped ? 1 : 0,
        storage_backend: stored.storageBackend,
        retention_until: retentionUntil,
        created_at: createdAt,
      }),
    );
  });

  app.get("/api/evidence/:id/download", auth, (req: any, res) => {
    const ev = one("SELECT * FROM evidence_attachments WHERE id=?", req.params.id);
    ensure(ev, 404, "Evidence record not found.");

    let authorized = ev.uploaded_by === req.user.id || req.user.role === "admin";
    if (!authorized && ev.booking_id) {
      const bk = getBookingParticipants(ev.booking_id);
      if (bk && (bk.user_id === req.user.id || bk.host_id === req.user.id)) {
        authorized = true;
      }
    }
    if (!authorized && ev.dispute_id) {
      const dp = one("SELECT * FROM disputes WHERE id=?", ev.dispute_id);
      if (
        dp &&
        (dp.raised_by === req.user.id || dp.against_user_id === req.user.id)
      ) {
        authorized = true;
      }
    }
    ensure(authorized, 403, "You are not authorized to access this evidence.");

    const buf = getEvidenceStorage().read(ev.safe_filename);
    res.setHeader("Content-Type", ev.mime_type);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${ev.original_name.replace(/"/g, "")}"`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buf);
  });

  // ==========================================================================
  // 2. Before & After Charging Inspections + Session Monitoring + Deposits
  // ==========================================================================

  app.get("/api/bookings/:id/protection", auth, (req: any, res) => {
    const b = assertBookingParticipantOrAdmin(req.params.id, req.user);

    const inspections = all(
      `SELECT ci.*, u.name submitted_by_name
       FROM charging_inspections ci
       JOIN users u ON u.id=ci.submitted_by
       WHERE ci.booking_id=?
       ORDER BY ci.submitted_at ASC`,
      b.id,
    );

    const confirmations = all(
      `SELECT ic.*, u.name confirmed_by_name
       FROM inspection_confirmations ic
       JOIN users u ON u.id=ic.user_id
       WHERE ic.booking_id=?
       ORDER BY ic.confirmed_at ASC`,
      b.id,
    );

    const evidence = all(
      `SELECT ea.*, u.name uploader_name
       FROM evidence_attachments ea
       JOIN users u ON u.id=ea.uploaded_by
       WHERE ea.booking_id=?
       ORDER BY ea.created_at ASC`,
      b.id,
    ).map(sanitizeEvidenceRow);

    const deposit = one(
      "SELECT * FROM deposit_records WHERE booking_id=?",
      b.id,
    );
    const safety = one(
      "SELECT * FROM charger_safety_inspections WHERE charger_id=?",
      b.charger_id,
    );
    const session = one(
      "SELECT * FROM charging_sessions WHERE booking_id=?",
      b.id,
    );
    const meter = one("SELECT * FROM meter_log WHERE booking_id=?", b.id);
    const disputes = all(
      "SELECT id,reference_no,category,status,created_at FROM disputes WHERE booking_id=? ORDER BY created_at DESC",
      b.id,
    );

    const ocpp = getSmartChargerGateway().getTelemetrySnapshot(b.charger_id);

    res.json({
      booking_id: b.id,
      status: b.status,
      inspections,
      confirmations,
      evidence,
      deposit: deposit || {
        booking_id: b.id,
        status: b.require_deposit ? "pending" : "not_required",
        deposit_amount_paise: b.require_deposit ? b.deposit_amount_paise : 0,
        charging_cost_paise: session?.cost_paise || 0,
        total_demo_paise:
          (session?.cost_paise || 0) +
          (b.require_deposit ? b.deposit_amount_paise : 0),
        is_simulated: 1,
        ledger_note:
          "Simulated payment ledger (demo only — no real money collected)",
      },
      electrical_safety: safety || null,
      session: session || null,
      meter: meter || null,
      disputes,
      ocpp,
    });
  });

  app.post(
    "/api/bookings/:id/inspections/before",
    role("host", "admin"),
    authLimit,
    (req: any, res) => {
      const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
      ensure(
        b.host_id === req.user.id,
        403,
        "Only the charger homeowner can submit the before-charging inspection.",
      );
      ensure(
        ["confirmed"].includes(b.status),
        409,
        "Before-charging inspection requires a confirmed booking before session start.",
      );

      const input = z
        .object({
          charger_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          cable_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          connector_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          area_condition: z.string().trim().min(2).max(160),
          visible_damage: z.boolean(),
          meter_reading: z.number().finite().min(0).max(1e9),
          notes: z.string().trim().max(500).optional().default(""),
          evidence_ids: z.array(z.string()).max(6).optional().default([]),
        })
        .parse(req.body);

      const inspectionId = randomUUID();
      const now = new Date().toISOString();

      transaction(() => {
        ensure(
          !one(
            "SELECT id FROM charging_inspections WHERE booking_id=? AND phase='before'",
            b.id,
          ),
          409,
          "Original before-charging inspection is already recorded and cannot be overwritten.",
        );

        run(
          `INSERT INTO charging_inspections(
             id,booking_id,charger_id,submitted_by,phase,charger_condition,cable_condition,
             connector_condition,area_condition,visible_damage,newly_observed_damage,meter_reading,notes,submitted_at
           ) VALUES(?,?,?,?,'before',?,?,?,?,?,0,?,?,?)`,
          inspectionId,
          b.id,
          b.charger_id,
          req.user.id,
          input.charger_condition,
          input.cable_condition,
          input.connector_condition,
          input.area_condition,
          Number(input.visible_damage),
          input.meter_reading,
          input.notes,
          now,
        );

        for (const evId of input.evidence_ids) {
          run(
            "UPDATE evidence_attachments SET booking_id=?, inspection_id=? WHERE id=? AND uploaded_by=?",
            b.id,
            inspectionId,
            evId,
            req.user.id,
          );
        }

        notify(
          b.user_id,
          `Homeowner recorded the before-charging inspection at ${b.charger_name}. Please review and confirm before charging starts.`,
        );
        auditSecurity(
          req.user.id,
          "inspection.before_submitted",
          "inspection",
          inspectionId,
          `Before-charging inspection recorded (meter: ${input.meter_reading} kWh, visible damage: ${input.visible_damage})`,
        );
      });

      res.status(201).json({ id: inspectionId, submitted_at: now });
    },
  );

  app.post(
    "/api/bookings/:id/inspections/after",
    auth,
    authLimit,
    (req: any, res) => {
      const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
      ensure(
        b.host_id === req.user.id || b.user_id === req.user.id,
        403,
        "Only booking participants can record an after-charging inspection.",
      );
      ensure(
        ["charging", "completed"].includes(b.status),
        409,
        "After-charging inspection can only be submitted once charging has started or completed.",
      );

      const input = z
        .object({
          charger_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          cable_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          connector_condition: z.enum([
            "excellent",
            "good",
            "fair",
            "damaged",
            "unsafe",
          ]),
          area_condition: z.string().trim().min(2).max(160).default("good"),
          newly_observed_damage: z.boolean(),
          meter_reading: z.number().finite().min(0).max(1e9),
          notes: z.string().trim().max(500).optional().default(""),
          evidence_ids: z.array(z.string()).max(6).optional().default([]),
        })
        .parse(req.body);

      if (input.newly_observed_damage) {
        ensure(
          input.evidence_ids.length >= 1,
          400,
          "Attach at least one supporting photograph when reporting newly observed damage.",
        );
      }

      const inspectionId = randomUUID();
      const now = new Date().toISOString();

      const summary = transaction(() => {
        ensure(
          !one(
            "SELECT id FROM charging_inspections WHERE booking_id=? AND phase='after'",
            b.id,
          ),
          409,
          "After-charging inspection has already been recorded and cannot be overwritten.",
        );

        let energyKwh = 0;
        let costPaise = 0;

        if (b.status === "charging") {
          ensure(
            b.host_id === req.user.id,
            403,
            "Only the homeowner can finalize the closing meter reading on an active session.",
          );
          const meter = one(
            "SELECT opening, vehicle_max_kw, rated_charger_kw FROM meter_log WHERE booking_id=?",
            b.id,
          );
          ensure(
            meter && input.meter_reading >= meter.opening,
            400,
            "Closing meter reading must equal or exceed opening reading.",
          );
          energyKwh = input.meter_reading - meter.opening;
          costPaise = Math.round(energyKwh * b.rate);
          const cs = one(
            "SELECT started_at FROM charging_sessions WHERE booking_id=?",
            b.id,
          );
          const durationMin = cs
            ? Math.max(1, (Date.parse(now) - Date.parse(cs.started_at)) / 60000)
            : 30;
          const plaus = evaluateMeterPlausibility({
            energyKwh,
            chargerKw: meter.rated_charger_kw || b.charger_kw || 7.4,
            vehicleMaxKw: meter.vehicle_max_kw || b.charger_kw || 7.4,
            durationMinutes: durationMin,
          });
          run(
            "UPDATE meter_log SET closing=?, session_duration_minutes=?, plausibility_flag=?, plausibility_note=?, locked_finalized=1 WHERE booking_id=?",
            input.meter_reading,
            Number(durationMin.toFixed(1)),
            plaus.flag,
            plaus.note,
            b.id,
          );
          run(
            "UPDATE charging_sessions SET ended_at=?,energy_kwh=?,cost_paise=? WHERE booking_id=?",
            now,
            energyKwh,
            costPaise,
            b.id,
          );
          run("UPDATE bookings SET status='completed' WHERE id=?", b.id);
        } else {
          const existingSession = one(
            "SELECT energy_kwh, cost_paise FROM charging_sessions WHERE booking_id=?",
            b.id,
          );
          energyKwh = existingSession?.energy_kwh || 0;
          costPaise = existingSession?.cost_paise || 0;
        }

        run(
          `INSERT INTO charging_inspections(
             id,booking_id,charger_id,submitted_by,phase,charger_condition,cable_condition,
             connector_condition,area_condition,visible_damage,newly_observed_damage,meter_reading,notes,submitted_at
           ) VALUES(?,?,?,?,'after',?,?,?,?,?,?,?,?,?)`,
          inspectionId,
          b.id,
          b.charger_id,
          req.user.id,
          input.charger_condition,
          input.cable_condition,
          input.connector_condition,
          input.area_condition,
          Number(input.newly_observed_damage),
          Number(input.newly_observed_damage),
          input.meter_reading,
          input.notes,
          now,
        );

        for (const evId of input.evidence_ids) {
          run(
            "UPDATE evidence_attachments SET booking_id=?, inspection_id=? WHERE id=? AND uploaded_by=?",
            b.id,
            inspectionId,
            evId,
            req.user.id,
          );
        }

        const dep = one(
          "SELECT * FROM deposit_records WHERE booking_id=?",
          b.id,
        );
        if (dep) {
          const openDisputes = one(
            "SELECT id FROM disputes WHERE booking_id=? AND status NOT IN ('resolved','rejected')",
            b.id,
          );
          const nextDepStatus =
            input.newly_observed_damage || openDisputes
              ? "under_dispute"
              : dep.status === "collected"
                ? "refund_pending"
                : dep.status;
          run(
            "UPDATE deposit_records SET charging_cost_paise=?, total_demo_paise=?, status=?, updated_at=? WHERE booking_id=?",
            costPaise,
            costPaise + dep.deposit_amount_paise,
            nextDepStatus,
            now,
            b.id,
          );
        }

        notify(
          b.user_id === req.user.id ? b.host_id : b.user_id,
          `After-charging inspection completed for ${b.charger_name}. Final session statement is ready to confirm.`,
        );
        auditSecurity(
          req.user.id,
          "inspection.after_submitted",
          "inspection",
          inspectionId,
          `After-charging inspection recorded (closing: ${input.meter_reading} kWh, new damage: ${input.newly_observed_damage})`,
        );

        return {
          id: inspectionId,
          submitted_at: now,
          energy_kwh: energyKwh,
          cost_paise: costPaise,
        };
      });

      res.status(201).json(summary);
    },
  );

  app.post(
    "/api/bookings/:id/inspections/:inspectionId/confirm",
    auth,
    authLimit,
    (req: any, res) => {
      const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
      ensure(
        b.user_id === req.user.id || b.host_id === req.user.id,
        403,
        "Only booking participants can confirm inspection records.",
      );
      const inspection = one(
        "SELECT * FROM charging_inspections WHERE id=? AND booking_id=?",
        req.params.inspectionId,
        b.id,
      );
      ensure(inspection, 404, "Inspection record not found.");

      if (inspection.phase === "before") {
        ensure(
          b.user_id === req.user.id,
          403,
          "Only the EV driver can confirm the homeowner's before-charging inspection.",
        );
      }

      const input = z
        .object({
          status: z.enum(["confirmed", "damage_reported"]),
          note: z.string().trim().max(400).optional().default(""),
        })
        .parse(req.body);

      const confId = randomUUID();
      const now = new Date().toISOString();

      transaction(() => {
        ensure(
          !one(
            "SELECT id FROM inspection_confirmations WHERE inspection_id=? AND user_id=?",
            inspection.id,
            req.user.id,
          ),
          409,
          "You have already recorded confirmation for this inspection.",
        );

        run(
          "INSERT INTO inspection_confirmations(id,inspection_id,booking_id,user_id,status,note,confirmed_at) VALUES(?,?,?,?,?,?,?)",
          confId,
          inspection.id,
          b.id,
          req.user.id,
          input.status,
          input.note,
          now,
        );

        if (
          inspection.phase === "after" &&
          input.status === "confirmed" &&
          !inspection.newly_observed_damage
        ) {
          const dep = one(
            "SELECT * FROM deposit_records WHERE booking_id=?",
            b.id,
          );
          const openDisputes = one(
            "SELECT id FROM disputes WHERE booking_id=? AND status NOT IN ('resolved','rejected')",
            b.id,
          );
          if (
            dep &&
            ["collected", "refund_pending"].includes(dep.status) &&
            !openDisputes
          ) {
            run(
              "UPDATE deposit_records SET status='refunded', refunded_paise=deposit_amount_paise, updated_at=? WHERE booking_id=?",
              now,
              b.id,
            );
          }
        }

        const counterpart =
          req.user.id === b.user_id ? b.host_id : b.user_id;
        notify(
          counterpart,
          input.status === "damage_reported"
            ? `Damage or discrepancy reported during ${inspection.phase}-charging inspection review.`
            : `${inspection.phase}-charging inspection confirmed by ${req.user.name}.`,
        );
        auditSecurity(
          req.user.id,
          `inspection.${input.status}`,
          "inspection",
          inspection.id,
          `Inspection (${inspection.phase}) marked ${input.status}`,
          { note: input.note },
        );
      });

      res.status(201).json({ id: confId, status: input.status, confirmed_at: now });
    },
  );

  app.get("/api/bookings/:id/session-monitor", auth, (req: any, res) => {
    const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
    const session = one(
      "SELECT * FROM charging_sessions WHERE booking_id=?",
      b.id,
    );
    const meter = one("SELECT * FROM meter_log WHERE booking_id=?", b.id);
    const nowMs = Date.now();
    const endMs = Date.parse(b.end_at);
    const startMs = session ? Date.parse(session.started_at) : Date.parse(b.start_at);

    const elapsedSeconds =
      session && !session.ended_at
        ? Math.max(0, Math.floor((nowMs - startMs) / 1000))
        : session?.ended_at
          ? Math.max(
            0,
            Math.floor((Date.parse(session.ended_at) - startMs) / 1000),
          )
          : 0;
    const remainingSeconds =
      b.status === "charging" ? Math.max(0, Math.floor((endMs - nowMs) / 1000)) : 0;

    const estKwh = session
      ? session.ended_at
        ? session.energy_kwh
        : Number(((elapsedSeconds / 3600) * b.charger_kw).toFixed(3))
      : 0;
    const estCostPaise = session?.ended_at
      ? session.cost_paise
      : Math.round(estKwh * b.rate);

    res.json({
      booking_id: b.id,
      status: b.status,
      session_start_time: session?.started_at || b.start_at,
      reserved_end_time: b.end_at,
      elapsed_seconds: elapsedSeconds,
      remaining_seconds: remainingSeconds,
      ending_soon: b.status === "charging" && remainingSeconds <= 900,
      overtime: b.status === "charging" && nowMs > endMs,
      opening_meter_reading: meter?.opening ?? null,
      closing_meter_reading: meter?.closing ?? null,
      charger_power_kw: b.charger_kw,
      price_per_kwh_paise: b.rate,
      estimated_energy_kwh: estKwh,
      estimated_cost_paise: estCostPaise,
      measurement_label: "Host-entered meter readings.",
      is_hardware_metered: false,
      physical_disconnect_disclaimer:
        "Reporting a safety issue alerts trust & safety immediately, but software reports do not disconnect physical electricity. Always switch off the charger isolator or MCB manually in an electrical emergency.",
      ocpp: getSmartChargerGateway().getTelemetrySnapshot(b.charger_id),
    });
  });

  app.get("/api/chargers/:id/telemetry-capability", (req, res) => {
    const c = one("SELECT id FROM chargers WHERE id=?", req.params.id);
    ensure(c, 404, "Charger not found.");
    res.json(getSmartChargerGateway().getTelemetrySnapshot(c.id));
  });

  // ==========================================================================
  // 3. Simulated Refundable Security Deposit Ledger
  // ==========================================================================

  app.post(
    "/api/bookings/:id/deposit/collect",
    auth,
    authLimit,
    (req: any, res) => {
      const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
      ensure(
        b.user_id === req.user.id,
        403,
        "Only the EV owner can authorize the simulated deposit.",
      );
      ensure(
        ["pending_approval", "confirmed"].includes(b.status),
        409,
        "Deposits can only be collected for pending or confirmed bookings.",
      );
      const input = z
        .object({
          deposit_amount_paise: z.number().int().min(1000).max(500000).optional(),
        })
        .parse(req.body || {});

      const now = new Date().toISOString();
      const amount =
        input.deposit_amount_paise ?? b.deposit_amount_paise ?? 20000;
      const estimatedChargePaise = Math.round(
        ((Date.parse(b.end_at) - Date.parse(b.start_at)) / 3600000) *
        b.charger_kw *
        b.rate,
      );

      transaction(() => {
        const existing = one(
          "SELECT * FROM deposit_records WHERE booking_id=?",
          b.id,
        );
        if (existing) {
          ensure(
            existing.status === "pending" || existing.status === "not_required",
            409,
            `Deposit is already ${existing.status.replace(/_/g, " ")}.`,
          );
          run(
            "UPDATE deposit_records SET deposit_amount_paise=?, charging_cost_paise=?, total_demo_paise=?, status='collected', updated_at=? WHERE booking_id=?",
            amount,
            estimatedChargePaise,
            estimatedChargePaise + amount,
            now,
            b.id,
          );
        } else {
          run(
            `INSERT INTO deposit_records(id,booking_id,user_id,charging_cost_paise,deposit_amount_paise,total_demo_paise,status,is_simulated,ledger_note,updated_at,created_at)
             VALUES(?,?,?,?,?,?,'collected',1,'Simulated payment ledger (demo only — no real money collected)',?,?)`,
            randomUUID(),
            b.id,
            req.user.id,
            estimatedChargePaise,
            amount,
            estimatedChargePaise + amount,
            now,
            now,
          );
        }
        auditSecurity(
          req.user.id,
          "deposit.simulated_collected",
          "booking",
          b.id,
          `Simulated refundable deposit collected (₹${(amount / 100).toFixed(2)})`,
        );
      });

      res.json(one("SELECT * FROM deposit_records WHERE booking_id=?", b.id));
    },
  );

  app.post(
    "/api/bookings/:id/deposit/refund",
    auth,
    authLimit,
    (req: any, res) => {
      const b = assertBookingParticipantOrAdmin(req.params.id, req.user);
      ensure(
        b.host_id === req.user.id ||
        b.user_id === req.user.id ||
        req.user.role === "admin",
        403,
        "Unauthorized deposit refund request.",
      );
      ensure(
        ["completed", "cancelled", "rejected", "expired"].includes(b.status),
        409,
        "Deposits can only be refunded after session completion or cancellation.",
      );

      const now = new Date().toISOString();
      const updated = transaction(() => {
        const dep = one(
          "SELECT * FROM deposit_records WHERE booking_id=?",
          b.id,
        );
        ensure(dep, 404, "No deposit record exists for this booking.");
        ensure(
          ["collected", "refund_pending"].includes(dep.status),
          409,
          `Deposit is not refundable in state '${dep.status}'.`,
        );
        const openDispute = one(
          "SELECT id FROM disputes WHERE booking_id=? AND status NOT IN ('resolved','rejected')",
          b.id,
        );
        ensure(
          !openDispute,
          409,
          "Cannot release refundable deposit while an active dispute is open.",
        );
        run(
          "UPDATE deposit_records SET status='refunded', refunded_paise=deposit_amount_paise, updated_at=? WHERE booking_id=?",
          now,
          b.id,
        );
        auditSecurity(
          req.user.id,
          "deposit.simulated_refunded",
          "booking",
          b.id,
          `Simulated refundable deposit refunded (₹${(dep.deposit_amount_paise / 100).toFixed(2)})`,
        );
        return one("SELECT * FROM deposit_records WHERE booking_id=?", b.id);
      });

      res.json(updated);
    },
  );

  // ==========================================================================
  // 4. Dispute Submission, Tracking, Messages & Appeals
  // ==========================================================================

  app.post("/api/disputes", auth, authLimit, (req: any, res) => {
    const input = z
      .object({
        booking_id: z.string().min(1),
        category: z.enum(DISPUTE_CATEGORIES),
        description: z.string().trim().min(15).max(1500),
        incident_at: z.string().trim().min(4).max(60).optional(),
        claimed_loss_paise: z.number().int().min(0).max(10_000_000).default(0),
        requested_resolution: z.enum(REQUESTED_RESOLUTIONS),
        contact_preference: z.enum(["in_app", "email", "phone"]).default("in_app"),
        evidence_ids: z.array(z.string()).max(8).optional().default([]),
      })
      .parse(req.body);

    const b = assertBookingParticipantOrAdmin(input.booking_id, req.user);
    ensure(
      b.user_id === req.user.id || b.host_id === req.user.id,
      403,
      "Only the homeowner or EV owner on this booking can raise a dispute.",
    );

    const againstUserId =
      req.user.id === b.user_id ? b.host_id : b.user_id;
    const now = new Date().toISOString();
    const disputeId = randomUUID();
    const referenceNo = `DSP-${now.slice(0, 4)}-${randomUUID()
      .slice(0, 6)
      .toUpperCase()}`;

    const highPriorityCats = new Set([
      "unsafe_charging_equipment",
      "unauthorized_access",
      "charger_damage",
      "property_damage",
    ]);
    const priority = highPriorityCats.has(input.category) ? "high" : "normal";

    transaction(() => {
      const existingSameCategory = one(
        `SELECT id, status, allow_reopen FROM disputes
         WHERE booking_id=? AND category=? AND status IN ('submitted','under_review','awaiting_response','evidence_review','appealed')`,
        b.id,
        input.category,
      );
      ensure(
        !existingSameCategory || existingSameCategory.allow_reopen === 1,
        409,
        "An active dispute of this category already exists for this booking.",
      );

      const closedSameCategory = one(
        "SELECT id, allow_reopen FROM disputes WHERE booking_id=? AND category=? ORDER BY created_at DESC LIMIT 1",
        b.id,
        input.category,
      );
      if (closedSameCategory && !existingSameCategory) {
        ensure(
          closedSameCategory.allow_reopen === 1,
          409,
          "A dispute of this category has already been processed for this booking unless an administrator authorizes reopening.",
        );
      }

      run(
        `INSERT INTO disputes(
           id,reference_no,booking_id,charger_id,raised_by,against_user_id,category,description,
           incident_at,claimed_loss_paise,requested_resolution,contact_preference,status,priority,created_at,updated_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'submitted',?,?,?)`,
        disputeId,
        referenceNo,
        b.id,
        b.charger_id,
        req.user.id,
        againstUserId,
        input.category,
        input.description,
        input.incident_at || now,
        input.claimed_loss_paise,
        input.requested_resolution,
        input.contact_preference,
        priority,
        now,
        now,
      );

      run(
        "INSERT INTO dispute_status_history(id,dispute_id,from_status,to_status,changed_by,note,created_at) VALUES(?,?,NULL,'submitted',?,?,?)",
        randomUUID(),
        disputeId,
        req.user.id,
        `Dispute submitted by ${req.user.name} (claim pending neutral review)`,
        now,
      );

      for (const evId of input.evidence_ids) {
        run(
          "UPDATE evidence_attachments SET booking_id=?, dispute_id=? WHERE id=? AND uploaded_by=?",
          b.id,
          disputeId,
          evId,
          req.user.id,
        );
      }

      // Place any refundable deposit on hold while dispute is reviewed
      run(
        "UPDATE deposit_records SET status='under_dispute', updated_at=? WHERE booking_id=? AND status IN ('collected','refund_pending')",
        now,
        b.id,
      );

      notify(
        againstUserId,
        `A dispute (${referenceNo}) was raised regarding booking #${b.id.slice(0, 8)} (${input.category.replace(/_/g, " ")}). You may view details and respond.`,
      );
      auditSecurity(
        req.user.id,
        "dispute.submitted",
        "dispute",
        disputeId,
        `Dispute ${referenceNo} raised (${input.category}, claimed: ₹${(input.claimed_loss_paise / 100).toFixed(2)})`,
      );
    });

    res.status(201).json({
      id: disputeId,
      reference_no: referenceNo,
      status: "submitted",
      priority,
      created_at: now,
    });
  });

  app.get("/api/disputes", auth, (req: any, res) => {
    const rows =
      req.user.role === "admin"
        ? all(
          `SELECT d.*, c.name charger_name, c.area charger_area,
                    rb.name raised_by_name, ag.name against_user_name,
                    b.start_at, b.end_at
             FROM disputes d
             JOIN chargers c ON c.id=d.charger_id
             JOIN bookings b ON b.id=d.booking_id
             JOIN users rb ON rb.id=d.raised_by
             LEFT JOIN users ag ON ag.id=d.against_user_id
             ORDER BY d.updated_at DESC`,
        )
        : all(
          `SELECT d.*, c.name charger_name, c.area charger_area,
                    rb.name raised_by_name, ag.name against_user_name,
                    b.start_at, b.end_at
             FROM disputes d
             JOIN chargers c ON c.id=d.charger_id
             JOIN bookings b ON b.id=d.booking_id
             JOIN users rb ON rb.id=d.raised_by
             LEFT JOIN users ag ON ag.id=d.against_user_id
             WHERE d.raised_by=? OR d.against_user_id=?
             ORDER BY d.updated_at DESC`,
          req.user.id,
          req.user.id,
        );
    res.json(rows);
  });

  app.get("/api/disputes/:id", auth, (req: any, res) => {
    const d = one(
      `SELECT d.*, c.name charger_name, c.area charger_area, c.kw charger_kw, c.connector charger_connector,
              c.location_type, c.suspended charger_suspended,
              rb.name raised_by_name, rb.role raised_by_role,
              ag.name against_user_name, ag.role against_user_role,
              b.start_at, b.end_at, b.status booking_status, b.rate,
              v.name vehicle_name, v.registration_number, v.manufacturer, v.model, v.vehicle_type,
              adm.name assigned_admin_name
       FROM disputes d
       JOIN chargers c ON c.id=d.charger_id
       JOIN bookings b ON b.id=d.booking_id
       JOIN vehicles v ON v.id=b.vehicle_id
       JOIN users rb ON rb.id=d.raised_by
       LEFT JOIN users ag ON ag.id=d.against_user_id
       LEFT JOIN users adm ON adm.id=d.assigned_admin_id
       WHERE d.id=?`,
      req.params.id,
    );
    ensure(d, 404, "Dispute not found.");
    ensure(
      d.raised_by === req.user.id ||
      d.against_user_id === req.user.id ||
      req.user.role === "admin",
      403,
      "You are not authorized to view this dispute.",
    );

    const messages = all(
      `SELECT m.*, u.name sender_name, u.role sender_role
       FROM dispute_messages m
       JOIN users u ON u.id=m.sender_id
       WHERE m.dispute_id=?
       ORDER BY m.created_at ASC`,
      d.id,
    );

    const history = all(
      `SELECT h.*, u.name changed_by_name
       FROM dispute_status_history h
       LEFT JOIN users u ON u.id=h.changed_by
       WHERE h.dispute_id=?
       ORDER BY h.created_at ASC`,
      d.id,
    );

    const decisions = all(
      `SELECT dec.*, u.name admin_name
       FROM admin_dispute_decisions dec
       JOIN users u ON u.id=dec.admin_id
       WHERE dec.dispute_id=?
       ORDER BY dec.created_at ASC`,
      d.id,
    );

    const evidence = all(
      `SELECT ea.*, u.name uploader_name
       FROM evidence_attachments ea
       JOIN users u ON u.id=ea.uploaded_by
       WHERE ea.dispute_id=? OR ea.booking_id=?
       ORDER BY ea.created_at ASC`,
      d.id,
      d.booking_id,
    ).map(sanitizeEvidenceRow);

    const inspections = all(
      `SELECT ci.*, u.name submitted_by_name
       FROM charging_inspections ci
       JOIN users u ON u.id=ci.submitted_by
       WHERE ci.booking_id=?
       ORDER BY ci.submitted_at ASC`,
      d.booking_id,
    );

    const meter = one("SELECT * FROM meter_log WHERE booking_id=?", d.booking_id);
    const session = one(
      "SELECT * FROM charging_sessions WHERE booking_id=?",
      d.booking_id,
    );
    const deposit = one(
      "SELECT * FROM deposit_records WHERE booking_id=?",
      d.booking_id,
    );

    res.json({
      dispute: d,
      messages,
      history,
      decisions,
      evidence,
      inspections,
      meter,
      session,
      deposit,
    });
  });

  app.post("/api/disputes/:id/messages", auth, authLimit, (req: any, res) => {
    const d = one("SELECT * FROM disputes WHERE id=?", req.params.id);
    ensure(d, 404, "Dispute not found.");
    ensure(
      d.raised_by === req.user.id ||
      d.against_user_id === req.user.id ||
      req.user.role === "admin",
      403,
      "You cannot reply to another user's dispute.",
    );

    const input = z
      .object({
        message: z.string().trim().min(2).max(1500),
        evidence_ids: z.array(z.string()).max(6).optional().default([]),
      })
      .parse(req.body);

    const msgId = randomUUID();
    const now = new Date().toISOString();

    transaction(() => {
      run(
        "INSERT INTO dispute_messages(id,dispute_id,sender_id,message,is_admin_request,created_at) VALUES(?,?,?,?,?,?)",
        msgId,
        d.id,
        req.user.id,
        input.message,
        req.user.role === "admin" ? 1 : 0,
        now,
      );

      for (const evId of input.evidence_ids) {
        run(
          "UPDATE evidence_attachments SET dispute_id=?, booking_id=? WHERE id=? AND uploaded_by=?",
          d.id,
          d.booking_id,
          evId,
          req.user.id,
        );
      }

      if (d.status === "awaiting_response" && req.user.role !== "admin") {
        run(
          "UPDATE disputes SET status='evidence_review', updated_at=? WHERE id=?",
          now,
          d.id,
        );
        run(
          "INSERT INTO dispute_status_history(id,dispute_id,from_status,to_status,changed_by,note,created_at) VALUES(?,?,?,?,?,?,?)",
          randomUUID(),
          d.id,
          d.status,
          "evidence_review",
          req.user.id,
          "Participant submitted response and evidence",
          now,
        );
      } else {
        run("UPDATE disputes SET updated_at=? WHERE id=?", now, d.id);
      }

      const recipient =
        req.user.id === d.raised_by ? d.against_user_id : d.raised_by;
      if (recipient) {
        notify(recipient, `New response posted on dispute ${d.reference_no}.`);
      }
      auditSecurity(
        req.user.id,
        "dispute.message_posted",
        "dispute",
        d.id,
        `Added statement to dispute ${d.reference_no}`,
      );
    });

    res.status(201).json({ id: msgId, created_at: now });
  });

  app.post("/api/disputes/:id/appeal", auth, authLimit, (req: any, res) => {
    const d = one("SELECT * FROM disputes WHERE id=?", req.params.id);
    ensure(d, 404, "Dispute not found.");
    ensure(
      d.raised_by === req.user.id || d.against_user_id === req.user.id,
      403,
      "Only dispute participants can appeal.",
    );
    ensure(
      ["resolved", "rejected"].includes(d.status),
      409,
      "Only resolved or rejected disputes can be appealed.",
    );

    const { reason } = z
      .object({ reason: z.string().trim().min(10).max(800) })
      .parse(req.body);
    const now = new Date().toISOString();

    transaction(() => {
      run(
        "UPDATE disputes SET status='appealed', updated_at=? WHERE id=?",
        now,
        d.id,
      );
      run(
        "INSERT INTO dispute_status_history(id,dispute_id,from_status,to_status,changed_by,note,created_at) VALUES(?,?,?,?,?,?,?)",
        randomUUID(),
        d.id,
        d.status,
        "appealed",
        req.user.id,
        `Appeal submitted: ${reason}`,
        now,
      );
      run(
        "INSERT INTO dispute_messages(id,dispute_id,sender_id,message,is_admin_request,created_at) VALUES(?,?,?,?,0,?)",
        randomUUID(),
        d.id,
        req.user.id,
        `[APPEAL] ${reason}`,
        now,
      );
      auditSecurity(
        req.user.id,
        "dispute.appealed",
        "dispute",
        d.id,
        `Dispute ${d.reference_no} escalated to appeal`,
      );
    });

    res.json({ ok: true, status: "appealed" });
  });

  // ==========================================================================
  // 5. Admin Trust & Safety Dispute Investigation + Charger Electrical Safety
  // ==========================================================================

  app.get("/api/admin/disputes", role("admin"), (req: any, res) => {
    const q = req.query as Record<string, string>;
    const conditions: string[] = [];
    const params: any[] = [];

    if (q.category) {
      conditions.push("d.category=?");
      params.push(q.category);
    }
    if (q.status) {
      conditions.push("d.status=?");
      params.push(q.status);
    }
    if (q.priority) {
      conditions.push("d.priority=?");
      params.push(q.priority);
    }
    if (q.charger_id) {
      conditions.push("d.charger_id=?");
      params.push(q.charger_id);
    }
    if (q.assigned_admin_id) {
      conditions.push("d.assigned_admin_id=?");
      params.push(q.assigned_admin_id);
    }
    if (q.date_from) {
      conditions.push("d.created_at>=?");
      params.push(q.date_from);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const items = all(
      `SELECT d.*, c.name charger_name, c.area charger_area, c.suspended charger_suspended,
              rb.name raised_by_name, ag.name against_user_name,
              adm.name assigned_admin_name
       FROM disputes d
       JOIN chargers c ON c.id=d.charger_id
       JOIN users rb ON rb.id=d.raised_by
       LEFT JOIN users ag ON ag.id=d.against_user_id
       LEFT JOIN users adm ON adm.id=d.assigned_admin_id
       ${where}
       ORDER BY CASE WHEN d.priority IN ('critical','high') THEN 0 ELSE 1 END, d.updated_at DESC`,
      ...params,
    );

    const allRows = all("SELECT status, priority, category FROM disputes");
    const suspendedCount = one(
      "SELECT count(*) c FROM chargers WHERE suspended=1",
    ).c;

    res.json({
      stats: {
        total: allRows.length,
        open: allRows.filter(
          (r) => !["resolved", "rejected"].includes(r.status),
        ).length,
        highPrioritySafety: allRows.filter(
          (r) =>
            ["high", "critical"].includes(r.priority) &&
            !["resolved", "rejected"].includes(r.status),
        ).length,
        awaitingResponse: allRows.filter(
          (r) => r.status === "awaiting_response",
        ).length,
        resolved: allRows.filter((r) => r.status === "resolved").length,
        rejected: allRows.filter((r) => r.status === "rejected").length,
        suspendedChargers: suspendedCount,
      },
      disputes: items,
    });
  });

  app.post("/api/admin/disputes/:id/decision", role("admin"), (req: any, res) => {
    const input = z
      .object({
        decision_type: z.enum([
          "under_review",
          "request_evidence",
          "evidence_review",
          "resolve",
          "reject",
          "suspend_charger",
          "restrict_account",
          "allow_reopen",
          "appeal_review",
        ]),
        notes: z.string().trim().min(5).max(1000),
        proposed_resolution: z.string().trim().max(500).optional().default(""),
        compensation_paise: z.number().int().min(0).max(10_000_000).optional().default(0),
        priority: z.enum(["low", "normal", "high", "critical"]).optional(),
        restrict_user_id: z.string().optional(),
      })
      .parse(req.body);

    const now = new Date().toISOString();

    const updatedStatus = transaction(() => {
      const d = one("SELECT * FROM disputes WHERE id=?", req.params.id);
      ensure(d, 404, "Dispute not found.");

      const alreadyClosed = ["resolved", "rejected"].includes(d.status);
      if (
        alreadyClosed &&
        ["resolve", "reject"].includes(input.decision_type) &&
        !d.allow_reopen
      ) {
        throw new AppError(
          409,
          `This dispute has already been closed (${d.status}). Repeated resolution is blocked unless explicitly reopened.`,
        );
      }

      let nextStatus = d.status;
      if (input.decision_type === "under_review") nextStatus = "under_review";
      else if (input.decision_type === "request_evidence")
        nextStatus = "awaiting_response";
      else if (
        input.decision_type === "evidence_review" ||
        input.decision_type === "appeal_review"
      )
        nextStatus = "evidence_review";
      else if (input.decision_type === "resolve") nextStatus = "resolved";
      else if (input.decision_type === "reject") nextStatus = "rejected";

      if (input.decision_type === "allow_reopen") {
        run(
          "UPDATE disputes SET allow_reopen=1, status='under_review', assigned_admin_id=?, updated_at=? WHERE id=?",
          req.user.id,
          now,
          d.id,
        );
        nextStatus = "under_review";
      } else {
        run(
          `UPDATE disputes
           SET status=?, priority=?, assigned_admin_id=?,
               resolution_summary=CASE WHEN ? IN ('resolved','rejected') THEN ? ELSE resolution_summary END,
               approved_compensation_paise=CASE WHEN ?='resolved' THEN ? ELSE approved_compensation_paise END,
               allow_reopen=CASE WHEN ? IN ('resolved','rejected') THEN 0 ELSE allow_reopen END,
               updated_at=?
           WHERE id=?`,
          nextStatus,
          input.priority || d.priority,
          req.user.id,
          nextStatus,
          input.proposed_resolution || input.notes,
          nextStatus,
          input.compensation_paise,
          nextStatus,
          now,
          d.id,
        );
      }

      run(
        "INSERT INTO admin_dispute_decisions(id,dispute_id,admin_id,decision_type,notes,proposed_resolution,compensation_paise,created_at) VALUES(?,?,?,?,?,?,?,?)",
        randomUUID(),
        d.id,
        req.user.id,
        input.decision_type,
        input.notes,
        input.proposed_resolution,
        input.compensation_paise,
        now,
      );

      run(
        "INSERT INTO dispute_status_history(id,dispute_id,from_status,to_status,changed_by,note,created_at) VALUES(?,?,?,?,?,?,?)",
        randomUUID(),
        d.id,
        d.status,
        nextStatus,
        req.user.id,
        `[${input.decision_type}] ${input.notes}`,
        now,
      );

      if (input.decision_type === "request_evidence") {
        run(
          "INSERT INTO dispute_messages(id,dispute_id,sender_id,message,is_admin_request,created_at) VALUES(?,?,?,?,1,?)",
          randomUUID(),
          d.id,
          req.user.id,
          `[Admin Evidence Request] ${input.notes}`,
          now,
        );
      }

      if (input.decision_type === "suspend_charger") {
        run(
          "UPDATE chargers SET suspended=1, suspension_reason=?, enabled=0 WHERE id=?",
          input.notes,
          d.charger_id,
        );
        run(
          "INSERT INTO account_restrictions(id,target_type,target_id,reason,active,created_by,created_at) VALUES(?, 'charger', ?, ?, 1, ?, ?)",
          randomUUID(),
          d.charger_id,
          input.notes,
          req.user.id,
          now,
        );
      }

      if (input.decision_type === "restrict_account") {
        const targetUid = input.restrict_user_id || d.against_user_id || d.raised_by;
        run(
          "UPDATE users SET suspended=1, suspension_reason=? WHERE id=?",
          input.notes,
          targetUid,
        );
        run(
          "INSERT INTO account_restrictions(id,target_type,target_id,reason,active,created_by,created_at) VALUES(?, 'user', ?, ?, 1, ?, ?)",
          randomUUID(),
          targetUid,
          input.notes,
          req.user.id,
          now,
        );
      }

      // Settle deposit if resolving or rejecting
      const dep = one(
        "SELECT * FROM deposit_records WHERE booking_id=?",
        d.booking_id,
      );
      if (dep && dep.status === "under_dispute") {
        if (nextStatus === "resolved" && input.compensation_paise > 0) {
          const adj = Math.min(input.compensation_paise, dep.deposit_amount_paise);
          run(
            "UPDATE deposit_records SET status='adjustment_approved', adjustment_paise=?, refunded_paise=?, updated_at=? WHERE booking_id=?",
            adj,
            Math.max(0, dep.deposit_amount_paise - adj),
            now,
            d.booking_id,
          );
        } else if (nextStatus === "resolved" || nextStatus === "rejected") {
          run(
            "UPDATE deposit_records SET status='refund_pending', refunded_paise=deposit_amount_paise, updated_at=? WHERE booking_id=?",
            now,
            d.booking_id,
          );
        }
      }

      notify(
        d.raised_by,
        `Update on dispute ${d.reference_no}: ${nextStatus.replace(/_/g, " ")}.`,
      );
      if (d.against_user_id) {
        notify(
          d.against_user_id,
          `Update on dispute ${d.reference_no}: ${nextStatus.replace(/_/g, " ")}.`,
        );
      }
      auditSecurity(
        req.user.id,
        `dispute.admin_${input.decision_type}`,
        "dispute",
        d.id,
        `Admin action '${input.decision_type}' on ${d.reference_no}: ${input.notes}`,
        { compensationPaise: input.compensation_paise },
      );

      return nextStatus;
    });

    res.json({ ok: true, status: updatedStatus });
  });

  // ==========================================================================
  // 6. Charger Electrical Safety Details & Unsafe Suspension
  // ==========================================================================

  app.get("/api/host/chargers/:id/safety", role("host", "admin"), (req: any, res) => {
    const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
    ensure(c, 404, "Charger not found.");
    ensure(
      c.host_id === req.user.id || req.user.role === "admin",
      403,
      "Unauthorized access to charger safety details.",
    );
    const safety = one(
      "SELECT * FROM charger_safety_inspections WHERE charger_id=?",
      c.id,
    );
    res.json({
      charger: {
        id: c.id,
        name: c.name,
        suspended: Boolean(c.suspended),
        suspension_reason: c.suspension_reason,
        require_deposit: Boolean(c.require_deposit),
        deposit_amount_paise: c.deposit_amount_paise,
      },
      safety: safety || null,
    });
  });

  app.put("/api/host/chargers/:id/safety", role("host", "admin"), (req: any, res) => {
    const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
    ensure(c, 404, "Charger not found.");
    ensure(
      c.host_id === req.user.id || req.user.role === "admin",
      403,
      "Only the charger owner can update safety details.",
    );

    const input = z
      .object({
        manufacturer: z.string().trim().min(2).max(80),
        model: z.string().trim().min(1).max(80),
        rated_power_kw: z.number().positive().max(350),
        connector_type: z.enum(["Type 2", "CCS2", "Bharat AC"]),
        installation_location: z.string().trim().min(3).max(160),
        professional_inspection_status: z.enum([
          "self_reported",
          "scheduled",
          "verified_by_electrician",
          "documentation_requested",
        ]),
        last_maintenance_date: z.string().trim().max(40).optional().default(""),
        safety_equipment_status: z.string().trim().min(3).max(160),
        earthing_status: z.enum(["self_reported", "verified", "needs_check"]),
        emergency_contact: z.string().trim().min(6).max(60),
        installation_doc_ref: z.string().trim().max(160).optional().default(""),
        require_deposit: z.boolean().optional(),
        deposit_amount_paise: z.number().int().min(0).max(500000).optional(),
      })
      .parse(req.body);

    const now = new Date().toISOString();
    transaction(() => {
      if (input.require_deposit !== undefined) {
        run(
          "UPDATE chargers SET require_deposit=?, deposit_amount_paise=? WHERE id=?",
          Number(input.require_deposit),
          input.deposit_amount_paise ?? c.deposit_amount_paise ?? 20000,
          c.id,
        );
      }

      const existing = one(
        "SELECT id FROM charger_safety_inspections WHERE charger_id=?",
        c.id,
      );
      if (existing) {
        run(
          `UPDATE charger_safety_inspections
           SET manufacturer=?, model=?, rated_power_kw=?, connector_type=?,
               installation_location=?, professional_inspection_status=?,
               last_maintenance_date=?, safety_equipment_status=?, earthing_status=?,
               emergency_contact=?, installation_doc_ref=?, updated_at=?
           WHERE charger_id=?`,
          input.manufacturer,
          input.model,
          input.rated_power_kw,
          input.connector_type,
          input.installation_location,
          input.professional_inspection_status,
          input.last_maintenance_date,
          input.safety_equipment_status,
          input.earthing_status,
          input.emergency_contact,
          input.installation_doc_ref,
          now,
          c.id,
        );
      } else {
        run(
          `INSERT INTO charger_safety_inspections(
             id,charger_id,manufacturer,model,rated_power_kw,connector_type,
             installation_location,professional_inspection_status,last_maintenance_date,
             safety_equipment_status,earthing_status,emergency_contact,installation_doc_ref,updated_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          randomUUID(),
          c.id,
          input.manufacturer,
          input.model,
          input.rated_power_kw,
          input.connector_type,
          input.installation_location,
          input.professional_inspection_status,
          input.last_maintenance_date,
          input.safety_equipment_status,
          input.earthing_status,
          input.emergency_contact,
          input.installation_doc_ref,
          now,
        );
      }

      auditSecurity(
        req.user.id,
        "charger.safety_updated",
        "charger",
        c.id,
        `Updated electrical safety record for ${c.name} (${input.manufacturer} ${input.model})`,
      );
    });

    res.json(
      one("SELECT * FROM charger_safety_inspections WHERE charger_id=?", c.id),
    );
  });

  app.post(
    "/api/admin/chargers/:id/safety-review",
    role("admin"),
    (req: any, res) => {
      const input = z
        .object({
          action: z.enum([
            "approved",
            "rejected",
            "documentation_requested",
            "suspend",
            "unsuspend",
          ]),
          note: z.string().trim().min(3).max(400),
        })
        .parse(req.body);

      const c = one("SELECT * FROM chargers WHERE id=?", req.params.id);
      ensure(c, 404, "Charger not found.");
      const now = new Date().toISOString();

      transaction(() => {
        if (input.action === "suspend") {
          run(
            "UPDATE chargers SET suspended=1, suspension_reason=?, enabled=0 WHERE id=?",
            input.note,
            c.id,
          );
          run(
            "INSERT INTO account_restrictions(id,target_type,target_id,reason,active,created_by,created_at) VALUES(?,'charger',?,?,1,?,?)",
            randomUUID(),
            c.id,
            input.note,
            req.user.id,
            now,
          );
        } else if (input.action === "unsuspend") {
          run(
            "UPDATE chargers SET suspended=0, suspension_reason='', enabled=1 WHERE id=?",
            c.id,
          );
          run(
            "UPDATE account_restrictions SET active=0, lifted_at=? WHERE target_type='charger' AND target_id=? AND active=1",
            now,
            c.id,
          );
        } else {
          const existing = one(
            "SELECT id FROM charger_safety_inspections WHERE charger_id=?",
            c.id,
          );
          if (existing) {
            run(
              "UPDATE charger_safety_inspections SET admin_safety_status=?, admin_safety_note=?, updated_at=? WHERE charger_id=?",
              input.action,
              input.note,
              now,
              c.id,
            );
          }
          if (input.action === "rejected") {
            run(
              "UPDATE chargers SET suspended=1, suspension_reason=?, enabled=0 WHERE id=?",
              input.note,
              c.id,
            );
          }
        }

        notify(
          c.host_id,
          `Electrical safety update for ${c.name}: ${input.action.replace(/_/g, " ")} — ${input.note}`,
        );
        auditSecurity(
          req.user.id,
          `charger.safety_${input.action}`,
          "charger",
          c.id,
          `Admin safety action '${input.action}' on ${c.name}: ${input.note}`,
        );
      });

      res.json({ ok: true, action: input.action });
    },
  );
}
