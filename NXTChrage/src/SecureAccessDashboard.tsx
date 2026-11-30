import React, { useState } from "react";
import {
  ShieldCheck,
  Smartphone,
  CreditCard,
  Car,
  CheckCircle2,
  AlertTriangle,
  Clock,
  XCircle,
  Lock,
  Ban,
  Flag,
  HelpCircle,
  FileCheck2,
  ArrowRight,
  ChevronRight,
  Info,
} from "lucide-react";
import type { SecurityDashboardData, User } from "./types";

type Props = {
  user: User;
  dashboard: SecurityDashboardData | null;
  loading: boolean;
  busy: boolean;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onRefresh: () => Promise<void>;
  onNotify: (message: string) => void;
  onOpenAddVehicle: () => void;
  onOpenReport: (defaults?: {
    booking_id?: string;
    reported_user_id?: string;
    category?: string;
  }) => void;
  onConfirmAction: (cfg: {
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void>;
  }) => void;
};

const STATUS_META: Record<
  string,
  { label: string; className: string; icon: any }
> = {
  not_verified: {
    label: "Not verified",
    className: "sec-badge--neutral",
    icon: Clock,
  },
  pending_verification: {
    label: "Pending verification",
    className: "sec-badge--amber",
    icon: Clock,
  },
  verified: {
    label: "Verified (Demo)",
    className: "sec-badge--green",
    icon: CheckCircle2,
  },
  rejected: {
    label: "Rejected",
    className: "sec-badge--red",
    icon: XCircle,
  },
  action_required: {
    label: "Action required",
    className: "sec-badge--amber",
    icon: AlertTriangle,
  },
};

export function VerificationBadge({
  status,
  isDemo = true,
  labelOverride,
}: {
  status?: string;
  isDemo?: boolean;
  labelOverride?: string;
}) {
  const key = status || "not_verified";
  const meta = STATUS_META[key] || STATUS_META.not_verified;
  const Icon = meta.icon;
  const label =
    labelOverride ||
    (key === "verified" && !isDemo ? "Verified" : meta.label);
  return (
    <span className={`sec-badge ${meta.className}`}>
      <Icon size={13} />
      <span>{label}</span>
    </span>
  );
}

const formatIST = (value?: string | null) =>
  value
    ? new Date(value).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }) + " IST"
    : "—";

export default function SecureAccessDashboard({
  user,
  dashboard,
  loading,
  busy,
  api,
  onRefresh,
  onNotify,
  onOpenAddVehicle,
  onOpenReport,
  onConfirmAction,
}: Props) {
  const identity = dashboard?.identity;
  const completion = dashboard?.verificationCompletion;

  const initialStep =
    !identity || !identity.mobile_verified
      ? 1
      : identity.status !== "verified"
        ? 2
        : user.role === "driver" &&
            !(dashboard?.vehicles || []).some(
              (v) => v.verification_status === "verified",
            )
          ? 3
          : 4;

  const [step, setStep] = useState<number>(initialStep);
  const [fullName, setFullName] = useState<string>(
    identity?.full_name || user.name,
  );
  const [mobile, setMobile] = useState<string>("");
  const [challengeId, setChallengeId] = useState<string>("");
  const [demoOtpHint, setDemoOtpHint] = useState<string>("");
  const [otpInput, setOtpInput] = useState<string>("");

  const [govIdType, setGovIdType] = useState<string>(
    identity?.gov_id_type || "demo_aadhaar",
  );
  const [demoRef, setDemoRef] = useState<string>("DEMO-IND-1001");
  const [consent, setConsent] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string>("");
  const [working, setWorking] = useState<boolean>(false);

  async function runStep(fn: () => Promise<void>) {
    setWorking(true);
    setLocalError("");
    try {
      await fn();
    } catch (e: any) {
      setLocalError(e.message || "Action failed.");
    } finally {
      setWorking(false);
    }
  }

  if (loading && !dashboard) {
    return (
      <div className="empty">
        Loading NXTCharge Secure Access profile…
      </div>
    );
  }

  return (
    <div className="sec-dashboard">
      {/* Demo Mode & Privacy Architecture Banner */}
      <div className="sec-banner sec-banner--blue" role="note">
        <Info size={18} />
        <div>
          <strong>NXTCharge Secure Access — Demonstration KYC Mode</strong>
          <p>
            This ideathon build uses synthetic test identities and simulated OTPs via an
            extensible provider interface (<code>{identity?.provider_id || "nxtcharge_demo_kyc"}</code>).
            Never enter real Aadhaar numbers, real biometrics, or personal sensitive IDs.
          </p>
        </div>
      </div>

      {/* Top Overview Metrics + Transparent Completion Indicator */}
      <div className="sec-overview-grid">
        <div className="sec-card sec-completion-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">VERIFICATION CHECKLIST</span>
              <h3>
                {completion?.completedCount || 0} of{" "}
                {completion?.totalCount || 3} steps verified
              </h3>
            </div>
            <span className="sec-pct-pill">
              {completion?.percentage || 0}%
            </span>
          </div>
          <div className="sec-progress-track" aria-label="Verification completion">
            <div
              className="sec-progress-fill"
              style={{ width: `${completion?.percentage || 0}%` }}
            />
          </div>
          <ul className="sec-checklist">
            {(completion?.items || []).map((item) => (
              <li
                key={item.key}
                className={item.completed ? "done" : "pending"}
              >
                {item.completed ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <Clock size={16} />
                )}
                <span>{item.label}</span>
                <small>{item.completed ? "Completed" : "Required"}</small>
              </li>
            ))}
          </ul>
          <p className="sec-disclaimer">{completion?.disclaimer}</p>
        </div>

        <div className="sec-card sec-status-summary">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">ACCOUNT TRUST STATUS</span>
              <h3>{user.name}</h3>
            </div>
            <VerificationBadge status={identity?.status} />
          </div>
          <div className="sec-kv-grid">
            <div>
              <small>Mobile verification</small>
              <strong className="sec-inline">
                {identity?.mobile_verified ? (
                  <>
                    <CheckCircle2 size={14} className="sec-text-green" />{" "}
                    {identity.mobile_masked}
                  </>
                ) : (
                  "Not verified"
                )}
              </strong>
            </div>
            <div>
              <small>Identity status</small>
              <strong>
                {(identity?.status || "not_verified").replace(/_/g, " ")}
              </strong>
            </div>
            <div>
              <small>Verification date</small>
              <strong>{formatIST(identity?.verified_at)}</strong>
            </div>
            <div>
              <small>Provider reference</small>
              <strong className="mono">
                {identity?.provider_reference || "Not issued"}
              </strong>
            </div>
          </div>
          {identity?.status_reason && (
            <p className="sec-reason-box">{identity.status_reason}</p>
          )}
        </div>
      </div>

      {/* 4-Step Identity Verification Wizard */}
      <section className="sec-card sec-wizard" aria-label="Identity verification steps">
        <div className="sec-wizard-head">
          <div>
            <span className="eyebrow">FOUR-STEP VERIFICATION FLOW</span>
            <h2>Verify your {user.role === "host" ? "homeowner" : "driver"} identity</h2>
          </div>
        </div>

        <div className="sec-stepper" role="tablist">
          {[
            { num: 1, label: "Personal details", icon: Smartphone },
            { num: 2, label: "Verify identity", icon: CreditCard },
            { num: 3, label: "Vehicle details", icon: Car },
            { num: 4, label: "Confirmation", icon: FileCheck2 },
          ].map((s) => {
            const Icon = s.icon;
            const active = step === s.num;
            return (
              <button
                key={s.num}
                type="button"
                role="tab"
                aria-selected={active}
                className={`sec-step-tab ${active ? "active" : ""}`}
                onClick={() => {
                  setLocalError("");
                  setStep(s.num);
                }}
              >
                <span className="sec-step-num">{s.num}</span>
                <Icon size={15} />
                <span>{s.label}</span>
              </button>
            );
          })}
        </div>

        {localError && (
          <div className="error" role="alert">
            {localError}
          </div>
        )}

        {/* Step 1: Personal Details & Mobile Verification */}
        {step === 1 && (
          <div className="sec-step-body">
            <h3>Step 1 — Personal details & mobile verification</h3>
            <p>
              Confirm your legal full name and verify an Indian mobile number via
              our demo OTP challenge.
            </p>
            <div className="sec-form-grid">
              <label>
                Full name
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Full name as on ID"
                  minLength={2}
                />
              </label>
              <label>
                Indian mobile number
                <div className="sec-inline-input">
                  <input
                    value={mobile}
                    onChange={(e) => setMobile(e.target.value)}
                    placeholder="9876543210"
                    inputMode="numeric"
                  />
                  <button
                    type="button"
                    className="button small"
                    disabled={working || busy}
                    onClick={() =>
                      runStep(async () => {
                        const res = await api("/security/phone/send-otp", "POST", {
                          mobile,
                        });
                        setChallengeId(res.challengeId);
                        setDemoOtpHint(res.demoOtp);
                        onNotify(
                          `Demo OTP issued for ${res.mobileMasked}. Code shown in demo banner.`,
                        );
                      })
                    }
                  >
                    Send Demo OTP
                  </button>
                </div>
              </label>
            </div>

            {challengeId && (
              <div className="sec-otp-box">
                <div className="sec-demo-otp-hint">
                  <strong>Demo OTP Notice:</strong> Simulated test code:{" "}
                  <code>{demoOtpHint}</code> (not sent via real SMS or UIDAI).
                </div>
                <div className="sec-inline-input">
                  <input
                    value={otpInput}
                    onChange={(e) => setOtpInput(e.target.value)}
                    placeholder="Enter 6-digit OTP"
                    maxLength={6}
                    aria-label="Mobile OTP code"
                  />
                  <button
                    type="button"
                    className="button"
                    disabled={working || busy}
                    onClick={() =>
                      runStep(async () => {
                        await api("/security/phone/verify-otp", "POST", {
                          challengeId,
                          otp: otpInput,
                        });
                        setChallengeId("");
                        setOtpInput("");
                        await onRefresh();
                        onNotify("Mobile number verified (Demo).");
                        setStep(2);
                      })
                    }
                  >
                    Verify mobile <ArrowRight size={15} />
                  </button>
                </div>
              </div>
            )}

            <div className="sec-step-actions">
              {identity?.mobile_verified === 1 && (
                <span className="sec-verified-inline">
                  <CheckCircle2 size={16} /> Mobile verified:{" "}
                  {identity.mobile_masked}
                </span>
              )}
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep(2)}
              >
                Continue to Identity <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Verify Identity */}
        {step === 2 && (
          <div className="sec-step-body">
            <h3>Step 2 — Identity verification (Synthetic Demo Mode)</h3>
            <p>
              Select an Aadhaar demonstration flow or an alternative government ID
              option. Real 12-digit Aadhaar numbers are automatically blocked to
              protect privacy.
            </p>

            <div className="sec-form-grid">
              <label>
                Full name
                <input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                />
              </label>
              <label>
                Document option
                <select
                  value={govIdType}
                  onChange={(e) => setGovIdType(e.target.value)}
                >
                  <option value="demo_aadhaar">
                    Aadhaar Verification Option (Synthetic Demo)
                  </option>
                  <option value="demo_dl">
                    Alternative ID: Driving Licence (Demo)
                  </option>
                  <option value="demo_passport">
                    Alternative ID: Passport (Demo)
                  </option>
                  <option value="demo_voter_id">
                    Alternative ID: Voter ID (Demo)
                  </option>
                  <option value="manual_gov_id">
                    Alternative ID: Manual Admin Review
                  </option>
                </select>
              </label>
            </div>

            <div className="sec-presets-bar">
              <span>Quick synthetic test identities:</span>
              <button
                type="button"
                className="chip"
                onClick={() => setDemoRef("DEMO-IND-1001")}
              >
                Verified (DEMO-IND-1001)
              </button>
              <button
                type="button"
                className="chip"
                onClick={() => setDemoRef("DEMO-PENDING-2002")}
              >
                Pending review
              </button>
              <button
                type="button"
                className="chip"
                onClick={() => setDemoRef("DEMO-ACTION-3003")}
              >
                Action required
              </button>
            </div>

            <label>
              Synthetic test reference (Do NOT enter a real Aadhaar number)
              <input
                value={demoRef}
                onChange={(e) => setDemoRef(e.target.value)}
                placeholder="e.g. DEMO-IND-1001"
              />
            </label>

            <label className="sec-consent-check">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>
                I consent to NXTCharge Secure Access storing only my demo
                verification status, masked reference, and timestamps (no raw ID
                numbers or biometrics).
              </span>
            </label>

            <div className="sec-step-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep(1)}
              >
                Back
              </button>
              <button
                type="button"
                className="button"
                disabled={working || busy}
                onClick={() =>
                  runStep(async () => {
                    const res = await api("/security/identity", "POST", {
                      fullName,
                      govIdType,
                      demoReferenceInput: demoRef,
                      consentAccepted: consent,
                    });
                    await onRefresh();
                    onNotify(
                      `Identity status: ${res.identity.status.replace(/_/g, " ")}.`,
                    );
                    if (res.identity.status === "verified") setStep(3);
                  })
                }
              >
                Submit demo verification <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Vehicle Details */}
        {step === 3 && (
          <div className="sec-step-body">
            <h3>Step 3 — Vehicle details & registration format check</h3>
            <p>
              {user.role === "host"
                ? "As a homeowner, you can optionally register an EV below or proceed to confirm your residential access checklist when listing a charger."
                : "Drivers must have a verified EV registration number in their garage before requesting residential bookings."}
            </p>
            {(dashboard?.vehicles || []).length > 0 ? (
              <div className="sec-vehicle-list">
                {dashboard?.vehicles.map((v) => (
                  <div className="sec-vehicle-row" key={v.id}>
                    <div>
                      <strong>
                        {v.manufacturer} {v.model} ({v.vehicle_type || "EV"})
                      </strong>
                      <small className="mono">
                        {v.registration_number || "No plate"} · {v.connector} ·{" "}
                        {v.max_kw} kW
                      </small>
                    </div>
                    <VerificationBadge
                      status={v.verification_status}
                      labelOverride={
                        v.verification_status === "verified"
                          ? "Format Verified (Not Gov/Vahan)"
                          : undefined
                      }
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">No vehicles registered yet.</p>
            )}
            <div className="sec-step-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep(2)}
              >
                Back
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={onOpenAddVehicle}
              >
                Register EV in garage
              </button>
              <button
                type="button"
                className="button"
                onClick={() => setStep(4)}
              >
                Review confirmation <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Step 4: Confirmation */}
        {step === 4 && (
          <div className="sec-step-body">
            <h3>Step 4 — Secure Access confirmation</h3>
            <div className="sec-confirm-summary">
              <div>
                <ShieldCheck size={20} className="sec-text-green" />
                <div>
                  <strong>Identity & Mobile Status</strong>
                  <p>
                    {identity?.status === "verified" && identity?.mobile_verified
                      ? "Verified via synthetic demo KYC. Ready for trusted residential charging."
                      : "Pending steps remain before booking/listing approval is unlocked."}
                  </p>
                </div>
              </div>
              <div>
                <Lock size={20} />
                <div>
                  <strong>Privacy Guarantee</strong>
                  <p>
                    Exact home addresses and 6-digit arrival codes stay hidden
                    until host approval and the arrival window opens. Viewed
                    addresses cannot be remotely recalled once revealed.
                  </p>
                </div>
              </div>
            </div>
            <div className="sec-step-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep(1)}
              >
                Update details
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Upcoming Visits & Pending Requests */}
      <div className="sec-two-col">
        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">PENDING REQUESTS</span>
              <h3>Awaiting homeowner decision</h3>
            </div>
            <span className="pill meta-chip">
              {dashboard?.pendingRequests.length || 0}
            </span>
          </div>
          {dashboard?.pendingRequests.length ? (
            <div className="sec-list">
              {dashboard.pendingRequests.map((r) => (
                <div className="sec-list-item" key={r.id}>
                  <div>
                    <strong>{r.charger_name}</strong>
                    <small>
                      {r.counterpart_name} · {formatIST(r.start_at)}
                    </small>
                  </div>
                  <span className="status pending_approval">
                    pending approval
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No pending booking requests.</p>
          )}
        </section>

        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">UPCOMING VISITS</span>
              <h3>Approved residential access</h3>
            </div>
            <span className="pill meta-chip">
              {dashboard?.upcomingVisits.length || 0}
            </span>
          </div>
          {dashboard?.upcomingVisits.length ? (
            <div className="sec-list">
              {dashboard.upcomingVisits.map((v) => (
                <div className="sec-list-item" key={v.id}>
                  <div>
                    <strong>{v.charger_name}</strong>
                    <small>
                      {v.counterpart_name} · {formatIST(v.start_at)}
                    </small>
                  </div>
                  <span className={`status ${v.status}`}>{v.status}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No upcoming approved charging visits.</p>
          )}
        </section>
      </div>

      {/* Reports, Blocking & Security Activity */}
      <div className="sec-two-col">
        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">INCIDENT REPORTING & SUPPORT</span>
              <h3>Safety reports</h3>
            </div>
            <button
              type="button"
              className="button small"
              onClick={() => onOpenReport()}
            >
              <Flag size={14} /> Report / Support
            </button>
          </div>
          {dashboard?.reports.length ? (
            <div className="sec-list">
              {dashboard.reports.map((rep) => (
                <div className="sec-list-item" key={rep.id}>
                  <div>
                    <strong>{rep.category.replace(/_/g, " ")}</strong>
                    <small>{rep.description}</small>
                    {rep.resolution_note && (
                      <small className="sec-text-green">
                        Admin note: {rep.resolution_note}
                      </small>
                    )}
                  </div>
                  <span className={`status ${rep.status}`}>{rep.status}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">
              No safety reports submitted. Use "Report / Support" anytime to flag
              suspicious behavior or unsafe equipment.
            </p>
          )}
        </section>

        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">ACCESS RESTRICTIONS</span>
              <h3>Blocked users</h3>
            </div>
            <span className="pill meta-chip">
              {dashboard?.blockedUsers.length || 0}
            </span>
          </div>
          {dashboard?.blockedUsers.length ? (
            <div className="sec-list">
              {dashboard.blockedUsers.map((blk) => (
                <div className="sec-list-item" key={blk.id}>
                  <div>
                    <strong>
                      {blk.blocked_name} ({blk.blocked_role})
                    </strong>
                    <small>{blk.reason || "Blocked by account owner"}</small>
                  </div>
                  <button
                    type="button"
                    className="button small secondary"
                    disabled={busy}
                    onClick={() =>
                      onConfirmAction({
                        title: "Unblock user",
                        message: `Allow ${blk.blocked_name} to interact with your bookings again?`,
                        confirmLabel: "Unblock user",
                        onConfirm: async () => {
                          await api(
                            `/security/blocks/${blk.blocked_id}`,
                            "DELETE",
                          );
                          await onRefresh();
                          onNotify(`${blk.blocked_name} unblocked.`);
                        },
                      })
                    }
                  >
                    <Ban size={13} /> Unblock
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">
              No blocked accounts. Blocked drivers cannot request bookings with
              you.
            </p>
          )}
        </section>
      </div>

      {/* Security Activity & Safety Guidelines */}
      <div className="sec-two-col">
        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">RECENT SECURITY LOG</span>
              <h3>Security activity</h3>
            </div>
          </div>
          {dashboard?.recentSecurityActivity.length ? (
            <div className="sec-list">
              {dashboard.recentSecurityActivity.slice(0, 8).map((ev) => (
                <div className="sec-list-item" key={ev.id}>
                  <div>
                    <strong>{ev.summary}</strong>
                    <small>
                      {ev.event_type} · {ev.created_at} UTC
                    </small>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">No recorded security events yet.</p>
          )}
        </section>

        <section className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">COMMUNITY STANDARDS</span>
              <h3>Safety guidelines</h3>
            </div>
            <HelpCircle size={18} />
          </div>
          <ul className="sec-guidelines">
            {(dashboard?.safetyGuidelines || []).map((g, idx) => (
              <li key={idx}>
                <ShieldCheck size={15} className="sec-text-green" />
                <span>{g}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
