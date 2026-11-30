import {
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  createHmac,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
}

export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  return timingSafeEqual(
    scryptSync(password, salt, 64),
    Buffer.from(hash, "hex"),
  );
}

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

let cachedSecret: Buffer | null = null;

export function getServerSecret(): Buffer {
  if (process.env.SECURE_ACCESS_SECRET) {
    return createHash("sha256")
      .update(process.env.SECURE_ACCESS_SECRET)
      .digest();
  }
  if (cachedSecret) return cachedSecret;
  const dbPath = process.env.DATABASE_PATH || "./data/voltghar-live.db";
  if (dbPath === ":memory:") {
    cachedSecret = randomBytes(32);
    return cachedSecret;
  }
  const secretPath = join(dirname(dbPath), ".secure-access-secret");
  try {
    if (existsSync(secretPath)) {
      const hex = readFileSync(secretPath, "utf8").trim();
      if (hex.length >= 64) {
        cachedSecret = Buffer.from(hex, "hex");
        return cachedSecret;
      }
    }
    mkdirSync(dirname(secretPath), { recursive: true });
    const generated = randomBytes(32);
    writeFileSync(secretPath, generated.toString("hex"), { mode: 0o600 });
    cachedSecret = generated;
    return cachedSecret;
  } catch {
    cachedSecret = randomBytes(32);
    return cachedSecret;
  }
}

/**
 * Derives a deterministic, unique 6-digit arrival code in memory from the
 * server secret, booking identity, random nonce, and code version.
 * Plaintext arrival codes are never persisted to the database.
 */
export function deriveArrivalCode(
  bookingId: string,
  userId: string,
  nonce: string,
  version: number,
): string {
  const hmac = createHmac("sha256", getServerSecret())
    .update(`nxtcharge:arrival:${bookingId}:${userId}:${nonce}:v${version}`)
    .digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

export function hashArrivalCode(
  bookingId: string,
  nonce: string,
  version: number,
  code: string,
): string {
  return createHmac("sha256", getServerSecret())
    .update(`nxtcharge:hash:${bookingId}:${nonce}:v${version}:${code}`)
    .digest("hex");
}

export function verifyArrivalCodeHash(
  bookingId: string,
  nonce: string,
  version: number,
  candidateCode: string,
  expectedHash: string,
): boolean {
  if (!nonce || !expectedHash || !/^[0-9a-f]{64}$/i.test(expectedHash)) {
    return false;
  }
  const candidateHash = hashArrivalCode(bookingId, nonce, version, candidateCode);
  const a = Buffer.from(candidateHash, "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function hashOtp(challengeId: string, otp: string): string {
  return createHmac("sha256", getServerSecret())
    .update(`nxtcharge:otp:${challengeId}:${otp}`)
    .digest("hex");
}

export function verifyOtpHash(
  challengeId: string,
  candidateOtp: string,
  expectedHash: string,
): boolean {
  if (!expectedHash || !/^[0-9a-f]{64}$/i.test(expectedHash)) return false;
  const a = Buffer.from(hashOtp(challengeId, candidateOtp), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const ARRIVAL_WINDOW_MINUTES = Math.max(
  15,
  Number(process.env.ARRIVAL_WINDOW_MINUTES || 60),
);

export const BOOKING_APPROVAL_TTL_MINUTES = Math.max(
  1,
  Number(process.env.BOOKING_APPROVAL_TTL_MINUTES || 60),
);

export const MAX_ARRIVAL_CODE_ATTEMPTS = 5;

export function isWithinArrivalWindow(
  startAt: string,
  endAt: string,
  nowMs = Date.now(),
  windowMinutes = ARRIVAL_WINDOW_MINUTES,
): boolean {
  const s = Date.parse(startAt);
  const e = Date.parse(endAt);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return false;
  return nowMs >= s - windowMinutes * 60_000 && nowMs <= e;
}

export function normalizeIndianRegistration(input: string): {
  normalized: string;
  validFormat: boolean;
} {
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const standardMatch = compact.match(
    /^([A-Z]{2})(\d{2})([A-Z]{1,3})(\d{4})$/,
  );
  if (standardMatch) {
    return {
      normalized: `${standardMatch[1]} ${standardMatch[2]} ${standardMatch[3]} ${standardMatch[4]}`,
      validFormat: true,
    };
  }
  const bhMatch = compact.match(/^(\d{2})(BH)(\d{4})([A-Z]{1,2})$/);
  if (bhMatch) {
    return {
      normalized: `${bhMatch[1]} ${bhMatch[2]} ${bhMatch[3]} ${bhMatch[4]}`,
      validFormat: true,
    };
  }
  return {
    normalized: input.trim().toUpperCase().replace(/\s+/g, " "),
    validFormat: false,
  };
}

export function maskMobile(mobile: string): string {
  const digits = mobile.replace(/\D/g, "");
  const last4 = digits.slice(-4);
  return `+91 ••••••${last4}`;
}

export function looksLikeRealAadhaar(input: string): boolean {
  const stripped = input.replace(/[\s-]/g, "");
  return /^\d{12}$/.test(stripped);
}

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function ensure(
  condition: unknown,
  status: number,
  message: string,
): asserts condition {
  if (!condition) throw new AppError(status, message);
}

export function validateWindow(
  start: string,
  end: string,
  open: number,
  close: number,
  now = Date.now(),
) {
  const s = new Date(start),
    e = new Date(end);
  const duration = e.getTime() - s.getTime();
  ensure(
    Number.isFinite(s.getTime()) && Number.isFinite(e.getTime()),
    400,
    "Choose valid dates.",
  );
  ensure(
    s.getTime() >= now - 60000 && s.getTime() < now + 30 * 86400000,
    400,
    "Book within the next 30 days.",
  );
  ensure(
    duration >= 30 * 60000 && duration <= 8 * 3600000,
    400,
    "Reserve between 30 minutes and 8 hours.",
  );
  const localS = new Date(s.getTime() + 330 * 60000),
    localE = new Date(e.getTime() + 330 * 60000);
  ensure(
    localS.toISOString().slice(0, 10) === localE.toISOString().slice(0, 10),
    400,
    "A booking must finish on the same local date.",
  );
  const sh = localS.getUTCHours() + localS.getUTCMinutes() / 60,
    eh = localE.getUTCHours() + localE.getUTCMinutes() / 60;
  ensure(
    sh >= open && eh <= close,
    400,
    `This charger is available ${open}:00–${close}:00 IST.`,
  );
}

export function calculateEnergy(
  startedAt: string,
  endAt: string,
  power: number,
  now = Date.now(),
) {
  return (
    (Math.max(0, Math.min(now, Date.parse(endAt)) - Date.parse(startedAt)) /
      3600000) *
    power
  );
}

export const MAX_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MINUTES = 15;
export const PLATFORM_COMMISSION_BPS = Math.min(
  1000,
  Math.max(500, Number(process.env.PLATFORM_COMMISSION_BPS || 700)),
);
export const METER_PLAUSIBILITY_TOLERANCE = Math.max(
  1.05,
  Number(process.env.METER_PLAUSIBILITY_TOLERANCE || 1.15),
);

export function evaluateMeterPlausibility(params: {
  energyKwh: number;
  chargerKw: number;
  vehicleMaxKw: number;
  durationMinutes: number;
}): { flag: "normal" | "high_energy_warning" | "zero_energy_warning"; note: string } {
  const effectiveKw = Math.max(
    1,
    Math.min(params.chargerKw, params.vehicleMaxKw || params.chargerKw),
  );
  const hours = Math.max(params.durationMinutes / 60, 0.25);
  const physicalCeiling = Number(
    (effectiveKw * hours * METER_PLAUSIBILITY_TOLERANCE + 0.5).toFixed(2),
  );

  if (params.energyKwh > physicalCeiling) {
    return {
      flag: "high_energy_warning",
      note: `Recorded ${params.energyKwh.toFixed(2)} kWh exceeds estimated physical envelope (~${physicalCeiling} kWh at ${effectiveKw} kW for ${Math.round(params.durationMinutes)} min); flagged for verification.`,
    };
  }
  if (params.energyKwh === 0 && params.durationMinutes >= 15) {
    return {
      flag: "zero_energy_warning",
      note: "0.00 kWh recorded on a session lasting 15+ minutes; review meter reading accuracy.",
    };
  }
  return { flag: "normal", note: "" };
}

export function evaluateChargerCompatibility(
  charger: {
    connector: string;
    kw: number;
    charging_mode?: string;
    electrical_inspection_status?: string;
  },
  vehicle?: {
    connector: string;
    max_kw: number;
    vehicle_type?: string;
  } | null,
): {
  compatible: boolean;
  code: "compatible" | "power_limited" | "connector_mismatch" | "no_vehicle";
  message: string;
  effectiveMaxKw: number;
  equipmentVerified: boolean;
} {
  const equipmentVerified =
    charger.electrical_inspection_status === "verified_by_electrician";
  if (!vehicle) {
    return {
      compatible: true,
      code: "no_vehicle",
      message: "Select or register your EV to run connector & power validation.",
      effectiveMaxKw: charger.kw,
      equipmentVerified,
    };
  }

  if (vehicle.connector !== charger.connector) {
    return {
      compatible: false,
      code: "connector_mismatch",
      message: `Incompatible connector: your vehicle uses ${vehicle.connector}, while this charger supplies ${charger.connector}.`,
      effectiveMaxKw: 0,
      equipmentVerified,
    };
  }

  const effectiveMaxKw = Math.min(charger.kw, vehicle.max_kw || charger.kw);
  if (charger.kw > vehicle.max_kw * 1.1) {
    return {
      compatible: true,
      code: "power_limited",
      message: `Connector matches (${charger.connector}); charging power is vehicle-limited to ${vehicle.max_kw} kW on this ${charger.kw} kW unit.`,
      effectiveMaxKw,
      equipmentVerified,
    };
  }

  return {
    compatible: true,
    code: "compatible",
    message: `Verified ${charger.connector} match up to ${effectiveMaxKw} kW.`,
    effectiveMaxKw,
    equipmentVerified,
  };
}

export function deriveChargerAvailabilityState(row: {
  status: string;
  enabled: number;
  suspended?: number;
  maintenance_mode?: number;
  active_charging_count?: number;
  active_reserved_count?: number;
  hardware_connected?: boolean;
  hardware_online?: boolean;
}): "available" | "reserved" | "charging" | "paused" | "maintenance" | "suspended" | "offline" {
  if (row.suspended) return "suspended";
  if (row.maintenance_mode) return "maintenance";
  if (!row.enabled) return "paused";
  if (row.hardware_connected && row.hardware_online === false) return "offline";
  if ((row.active_charging_count || 0) > 0) return "charging";
  if ((row.active_reserved_count || 0) > 0) return "reserved";
  return "available";
}

export function hashSecretToken(token: string): string {
  return createHmac("sha256", getServerSecret())
    .update(`nxtcharge:token:${token}`)
    .digest("hex");
}
