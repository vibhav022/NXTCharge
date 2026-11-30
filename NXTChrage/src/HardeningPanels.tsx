import React, { useEffect, useState } from "react";
import {
  Calendar,
  CreditCard,
  KeyRound,
  LogOut,
  Mail,
  MonitorSmartphone,
  ShieldCheck,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import type { Charger, User } from "./types";

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

export function AccountSecurityModal({
  open,
  user,
  api,
  onClose,
  onChanged,
  onLoggedOutAll,
}: {
  open: boolean;
  user: User;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onChanged: (msg: string) => Promise<void>;
  onLoggedOutAll: () => void;
}) {
  const [sessions, setSessions] = useState<any[]>([]);
  const [challengeId, setChallengeId] = useState("");
  const [demoCodeHint, setDemoCodeHint] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadSessions() {
    try {
      const s = await api<any[]>("/auth/sessions");
      setSessions(s);
    } catch (e: any) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    if (open) {
      setErr("");
      setChallengeId("");
      setDemoCodeHint("");
      setEmailCode("");
      loadSessions();
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal dp-wide-modal" role="dialog" aria-modal="true" aria-label="Account and Session Security">
        <button className="modal-close icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={20} />
        </button>
        <div className="dp-modal-header">
          <span className="modal-icon">
            <KeyRound size={22} />
          </span>
          <div>
            <div className="eyebrow">AUTHENTICATION HARDENING</div>
            <h2>Account, Email & Device Sessions</h2>
          </div>
        </div>
        <div className="dp-modal-body">
          {err && <div className="error">{err}</div>}

          <div className="sec-card">
            <div className="sec-card-head">
              <div>
                <span className="eyebrow">EMAIL VERIFICATION</span>
                <h3>{user.email}</h3>
              </div>
              <span className={`status ${user.email_verified ? "approved" : "pending"}`}>
                {user.email_verified ? "Verified" : "Unverified"}
              </span>
            </div>
            {!user.email_verified && (
              <div className="sec-verify-form">
                {!challengeId ? (
                  <button
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErr("");
                      try {
                        const r = await api<any>("/auth/email/send-code", "POST", {});
                        setChallengeId(r.challengeId);
                        if (r.demoCode) setDemoCodeHint(r.demoCode);
                      } catch (e: any) {
                        setErr(e.message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Mail size={14} /> Send verification code (Demo provider)
                  </button>
                ) : (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setBusy(true);
                      setErr("");
                      try {
                        await api("/auth/email/verify", "POST", {
                          challengeId,
                          code: emailCode,
                        });
                        setChallengeId("");
                        await onChanged("Email address verified.");
                      } catch (ex: any) {
                        setErr(ex.message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    {demoCodeHint && (
                      <div className="sec-demo-otp">
                        <strong>Demo email verification code:</strong>{" "}
                        <span className="mono">{demoCodeHint}</span>
                      </div>
                    )}
                    <div className="inline-actions">
                      <input
                        required
                        pattern="\d{6}"
                        placeholder="6-digit code"
                        value={emailCode}
                        onChange={(e) => setEmailCode(e.target.value)}
                      />
                      <button className="button small" disabled={busy}>
                        Verify email
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>

          <div className="sec-card">
            <div className="sec-card-head">
              <div>
                <span className="eyebrow">ACTIVE DEVICE SESSIONS</span>
                <h3>{sessions.length} signed-in session{sessions.length === 1 ? "" : "s"}</h3>
              </div>
              <button
                type="button"
                className="button small sec-btn-danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api("/auth/logout-all", "POST", {});
                    onLoggedOutAll();
                    onClose();
                  } catch (ex: any) {
                    setErr(ex.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <LogOut size={14} /> Sign out all devices
              </button>
            </div>
            <div className="dp-evidence-list">
              {sessions.map((s) => (
                <div className="dp-evidence-item" key={s.id}>
                  <div>
                    <strong>
                      <MonitorSmartphone size={14} /> {s.user_agent.slice(0, 50)}{" "}
                      {s.is_current && <span className="sec-badge sec-badge--green">Current</span>}
                    </strong>
                    <small className="mono">
                      Last active: {s.last_seen_at ? new Date(s.last_seen_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST" : "Just now"}
                    </small>
                  </div>
                  {!s.is_current && (
                    <button
                      type="button"
                      className="button small secondary"
                      onClick={async () => {
                        await api(`/auth/sessions/${s.id}`, "DELETE");
                        await loadSessions();
                      }}
                    >
                      <Trash2 size={13} /> Revoke
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function PasswordRecoveryModal({
  open,
  api,
  onClose,
  onRecovered,
}: {
  open: boolean;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onRecovered: () => void;
}) {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [demoHint, setDemoHint] = useState("");
  const [notice, setNotice] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setEmail("");
      setToken("");
      setNewPassword("");
      setDemoHint("");
      setNotice("");
      setErr("");
    }
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal" role="dialog" aria-modal="true" aria-label="Account recovery">
        <button className="modal-close icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={20} />
        </button>
        <span className="modal-icon">
          <KeyRound size={24} />
        </span>
        <h2>Reset your password</h2>
        <p>Request a one-time recovery token. All active sessions will be invalidated after reset.</p>
        {err && <p className="error">{err}</p>}
        {notice && <p className="sec-note">{notice}</p>}
        {demoHint && (
          <div className="sec-demo-otp">
            <strong>Demo reset token:</strong>{" "}
            <button type="button" className="link-btn mono" onClick={() => setToken(demoHint)}>
              {demoHint} (click to fill)
            </button>
          </div>
        )}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr("");
            try {
              const r = await api<any>("/auth/forgot-password", "POST", { email });
              setNotice(r.message);
              if (r.demoResetToken) setDemoHint(r.demoResetToken);
            } catch (ex: any) {
              setErr(ex.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Registered email address
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button className="button small secondary full" disabled={busy}>
            Request recovery token
          </button>
        </form>

        <form
          style={{ marginTop: 12 }}
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr("");
            try {
              await api("/auth/reset-password", "POST", { token, newPassword });
              onRecovered();
            } catch (ex: any) {
              setErr(ex.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Recovery token
            <input required value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste token" />
          </label>
          <label>
            New password (min 10 chars)
            <input type="password" required minLength={10} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
          </label>
          <button className="button full" disabled={busy}>
            Reset password
          </button>
        </form>
      </section>
    </div>
  );
}

export function AvailabilityScheduleModal({
  charger,
  api,
  onClose,
  onSaved,
}: {
  charger: Charger | null;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
}) {
  const [openHour, setOpenHour] = useState(6);
  const [closeHour, setCloseHour] = useState(23);
  const [maintMode, setMaintMode] = useState(false);
  const [pauseReason, setPauseReason] = useState("");
  const [solar, setSolar] = useState(false);
  const [solarCap, setSolarCap] = useState("4.5");
  const [solarStart, setSolarStart] = useState(9);
  const [solarEnd, setSolarEnd] = useState(16);
  const [blocks, setBlocks] = useState<any[]>([]);
  const [blockStart, setBlockStart] = useState("");
  const [blockEnd, setBlockEnd] = useState("");
  const [blockKind, setBlockKind] = useState("maintenance");
  const [blockReason, setBlockReason] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadBlocks(id: string) {
    try {
      const rows = await api<any[]>(`/host/chargers/${id}/unavailability`);
      setBlocks(rows);
    } catch {}
  }

  useEffect(() => {
    if (charger) {
      setOpenHour(charger.open_hour ?? 6);
      setCloseHour(charger.close_hour ?? 23);
      setMaintMode(Boolean(charger.maintenance_mode));
      setPauseReason(charger.pause_reason || "");
      setSolar(Boolean(charger.solar));
      setSolarCap(String(charger.solar_capacity_kw || 4.0));
      setSolarStart(charger.solar_window_start ?? 9);
      setSolarEnd(charger.solar_window_end ?? 16);
      const t = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      setBlockStart(t + "T12:00");
      setBlockEnd(t + "T15:00");
      setBlockReason("");
      setErr("");
      loadBlocks(charger.id);
    }
  }, [charger]);

  if (!charger) return null;

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal dp-wide-modal" role="dialog" aria-modal="true" aria-label="Availability and Solar Schedule">
        <button className="modal-close icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={20} />
        </button>
        <div className="dp-modal-header">
          <span className="modal-icon">
            <Calendar size={22} />
          </span>
          <div>
            <div className="eyebrow">AVAILABILITY & SOLAR SCHEDULE</div>
            <h2>{charger.name}</h2>
          </div>
        </div>
        <div className="dp-modal-body">
          {err && <div className="error">{err}</div>}
          <form
            className="dp-insp-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setErr("");
              try {
                await api(`/host/chargers/${charger.id}/schedule`, "PUT", {
                  open_hour: openHour,
                  close_hour: closeHour,
                  maintenance_mode: maintMode,
                  pause_reason: pauseReason,
                  solar,
                  solar_capacity_kw: solar ? Number(solarCap) : 0,
                  solar_window_start: solarStart,
                  solar_window_end: solarEnd,
                });
                await onSaved("Operating hours, solar capacity & maintenance state updated.");
                onClose();
              } catch (ex: any) {
                setErr(ex.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="form-grid">
              <label>
                Open hour (IST)
                <input type="number" min="0" max="22" value={openHour} onChange={(e) => setOpenHour(Number(e.target.value))} />
              </label>
              <label>
                Close hour (IST)
                <input type="number" min="1" max="23" value={closeHour} onChange={(e) => setCloseHour(Number(e.target.value))} />
              </label>
            </div>
            <label className="sec-consent-check">
              <input type="checkbox" checked={maintMode} onChange={(e) => setMaintMode(e.target.checked)} />
              <span>Place charger in scheduled maintenance mode (blocks new bookings & alerts upcoming drivers)</span>
            </label>
            {maintMode && (
              <label>
                Maintenance / pause notice for drivers
                <input value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} placeholder="e.g. Electrician inspection" />
              </label>
            )}
            <label className="sec-consent-check">
              <input type="checkbox" checked={solar} onChange={(e) => setSolar(e.target.checked)} />
              <span><Sun size={14} /> Rooftop solar available (transparently labelled as forecast estimate unless inverter telemetry linked)</span>
            </label>
            {solar && (
              <div className="form-grid">
                <label>
                  Installed solar capacity (kW)
                  <input type="number" step="0.5" min="0.5" max="100" value={solarCap} onChange={(e) => setSolarCap(e.target.value)} />
                </label>
                <label>
                  Solar window start (IST hr)
                  <input type="number" min="5" max="18" value={solarStart} onChange={(e) => setSolarStart(Number(e.target.value))} />
                </label>
                <label>
                  Solar window end (IST hr)
                  <input type="number" min="6" max="20" value={solarEnd} onChange={(e) => setSolarEnd(Number(e.target.value))} />
                </label>
              </div>
            )}
            <button className="button small" disabled={busy}>
              Save schedule & solar configuration
            </button>
          </form>

          <div className="sec-card">
            <span className="eyebrow">TEMPORARY UNAVAILABLE PERIODS</span>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setErr("");
                try {
                  await api(`/host/chargers/${charger.id}/unavailability`, "POST", {
                    start_at: blockStart + ":00+05:30",
                    end_at: blockEnd + ":00+05:30",
                    kind: blockKind,
                    reason: blockReason,
                  });
                  setBlockReason("");
                  await loadBlocks(charger.id);
                  await onSaved("Unavailable block added and affected requests notified.");
                } catch (ex: any) {
                  setErr(ex.message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <div className="form-grid">
                <label>
                  From (IST)
                  <input type="datetime-local" required value={blockStart} onChange={(e) => setBlockStart(e.target.value)} />
                </label>
                <label>
                  To (IST)
                  <input type="datetime-local" required value={blockEnd} onChange={(e) => setBlockEnd(e.target.value)} />
                </label>
                <label>
                  Type
                  <select value={blockKind} onChange={(e) => setBlockKind(e.target.value)}>
                    <option value="blocked_slot">Blocked personal use</option>
                    <option value="maintenance">Scheduled maintenance</option>
                    <option value="safety_hold">Safety hold (escalates active sessions)</option>
                  </select>
                </label>
                <label>
                  Reason
                  <input required minLength={3} value={blockReason} onChange={(e) => setBlockReason(e.target.value)} placeholder="e.g. Society tank work" />
                </label>
              </div>
              <button className="button small secondary" disabled={busy}>
                Add blocked time window
              </button>
            </form>

            {blocks.length > 0 && (
              <div className="dp-evidence-list" style={{ marginTop: 10 }}>
                {blocks.map((bl) => (
                  <div className="dp-evidence-item" key={bl.id}>
                    <div>
                      <strong>{bl.kind.replace(/_/g, " ")} · {bl.reason}</strong>
                      <small>{bl.start_at} → {bl.end_at}</small>
                    </div>
                    <button
                      type="button"
                      className="button small secondary"
                      onClick={async () => {
                        await api(`/host/chargers/${charger.id}/unavailability/${bl.id}`, "DELETE");
                        await loadBlocks(charger.id);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export function DemoCheckoutModal({
  bookingId,
  api,
  onClose,
  onPaid,
}: {
  bookingId: string | null;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onPaid: (msg: string) => Promise<void>;
}) {
  const [orderPayload, setOrderPayload] = useState<any>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function initOrder(bId: string) {
    setBusy(true);
    setErr("");
    try {
      const r = await api("/payments/orders", "POST", {
        booking_id: bId,
        purpose: "charging_and_deposit",
        idempotency_key: `chk-${bId.slice(0, 12)}-${Date.now().toString(36)}`,
      });
      setOrderPayload(r);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    setOrderPayload(null);
    setErr("");
    if (bookingId) initOrder(bookingId);
  }, [bookingId]);

  if (!bookingId) return null;

  const ord = orderPayload?.order;
  const helper = orderPayload?.demoCheckoutHelper;

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal" role="dialog" aria-modal="true" aria-label="Checkout Payment">
        <button className="modal-close icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={20} />
        </button>
        <span className="modal-icon">
          <CreditCard size={24} />
        </span>
        <h2>Booking Checkout & Deposit</h2>
        <p>{orderPayload?.gateway?.displayName || "Preparing server-calculated order…"}</p>
        {err && <p className="error">{err}</p>}
        {ord && (
          <div className="sec-card">
            <div className="dp-metrics-row">
              <div>
                <small>Charging total</small>
                <strong>{money(ord.charging_amount_paise)}</strong>
              </div>
              <div>
                <small>Security deposit</small>
                <strong>{money(ord.deposit_amount_paise)}</strong>
              </div>
              <div>
                <small>Payable total</small>
                <strong>{money(ord.total_amount_paise)}</strong>
              </div>
            </div>
            <small className="muted mono">
              Receipt #{ord.receipt_number} · Platform fee {(ord.commission_bps / 100).toFixed(1)}% ({money(ord.platform_fee_paise)}) · {ord.is_simulated ? "DEMO LEDGER — NO REAL MONEY" : "LIVE"}
            </small>
            {ord.status !== "successful" && helper && (
              <div className="inline-actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr("");
                    try {
                      await api("/payments/verify", "POST", {
                        order_id: ord.id,
                        provider_payment_id: helper.samplePaymentId,
                        provider_signature: helper.sampleSignature,
                      });
                      await onPaid(`Payment receipt ${ord.receipt_number} confirmed (Demo).`);
                      onClose();
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Confirm Demo Payment
                </button>
                <button
                  type="button"
                  className="button small secondary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setErr("");
                    try {
                      await api("/payments/verify", "POST", {
                        order_id: ord.id,
                        provider_payment_id: `${helper.samplePaymentId}_fail`,
                        provider_signature: helper.sampleSignature,
                        simulate_failure: true,
                      });
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Test Failure
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function BookingReviewModal({
  target,
  api,
  onClose,
  onSubmitted,
}: {
  target: { bookingId: string; role: "driver" | "host"; label: string } | null;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onSubmitted: (msg: string) => Promise<void>;
}) {
  const [c1, setC1] = useState(5);
  const [c2, setC2] = useState(5);
  const [c3, setC3] = useState(5);
  const [c4, setC4] = useState(5);
  const [overall, setOverall] = useState(5);
  const [comment, setComment] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  if (!target) return null;

  const labels =
    target.role === "driver"
      ? ["Charger condition", "Location accuracy", "Cleanliness", "Communication"]
      : ["Punctuality", "Communication", "Responsible equipment usage", "Respect for property"];

  return (
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="modal" role="dialog" aria-modal="true" aria-label="Submit Verified Review">
        <button className="modal-close icon-button" aria-label="Close dialog" onClick={onClose}>
          <X size={20} />
        </button>
        <span className="modal-icon">
          <Star size={24} />
        </span>
        <h2>Rate your completed session</h2>
        <p>{target.label}</p>
        {err && <p className="error">{err}</p>}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr("");
            try {
              await api(`/bookings/${target.bookingId}/reviews`, "POST", {
                category_1: c1,
                category_2: c2,
                category_3: c3,
                category_4: c4,
                overall_rating: overall,
                comment,
              });
              await onSubmitted("Verified review published.");
              onClose();
            } catch (ex: any) {
              setErr(ex.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <div className="form-grid">
            {[
              [labels[0], c1, setC1],
              [labels[1], c2, setC2],
              [labels[2], c3, setC3],
              [labels[3], c4, setC4],
            ].map(([lbl, val, setter]: any) => (
              <label key={lbl}>
                {lbl}
                <select value={val} onChange={(e) => setter(Number(e.target.value))}>
                  {[5, 4, 3, 2, 1].map((n) => (
                    <option key={n} value={n}>{n} / 5</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label>
            Overall experience
            <select value={overall} onChange={(e) => setOverall(Number(e.target.value))}>
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>{n} / 5 stars</option>
              ))}
            </select>
          </label>
          <label>
            Review notes (never share phone numbers or home addresses)
            <textarea rows={3} maxLength={600} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          <button className="button full" disabled={busy}>
            <ShieldCheck size={16} /> Publish verified review
          </button>
        </form>
      </section>
    </div>
  );
}
