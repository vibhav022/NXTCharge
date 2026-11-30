import React, { useEffect, useState } from "react";
import {
  ShieldCheck,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  X,
  FileText,
  Zap,
  Scale,
  Upload,
  Lock,
  Wallet,
  Cpu,
  ArrowRight,
  Download,
} from "lucide-react";
import type {
  BookingProtectionPayload,
  Charger,
  EvidenceAttachment,
  User,
} from "./types";

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

export async function uploadPrivateEvidence(
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>,
  file: File,
  category: EvidenceAttachment["category"],
  bookingId?: string,
): Promise<EvidenceAttachment> {
  if (file.size > 2 * 1024 * 1024) {
    throw new Error("File must be 2 MB or smaller.");
  }
  const dataBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
  return api<EvidenceAttachment>("/evidence", "POST", {
    category,
    original_name: file.name,
    data_base64: dataBase64,
    ...(bookingId ? { booking_id: bookingId } : {}),
  });
}

export function BeforeAfterComparison({
  evidence,
}: {
  evidence: EvidenceAttachment[];
}) {
  const before = evidence.filter((e) =>
    ["before_photo", "meter_photo"].includes(e.category),
  );
  const after = evidence.filter((e) =>
    ["after_photo", "damage_photo", "supporting_document"].includes(e.category),
  );

  return (
    <div className="dp-compare-grid" aria-label="Before and after evidence comparison">
      <div className="dp-compare-panel">
        <div className="dp-compare-head">
          <span className="eyebrow">BEFORE CHARGING</span>
          <small>{before.length} file{before.length === 1 ? "" : "s"}</small>
        </div>
        {before.length ? (
          <div className="dp-evidence-list">
            {before.map((e) => (
              <div className="dp-evidence-item" key={e.id}>
                <div>
                  <strong>{e.original_name}</strong>
                  <small className="mono">
                    {e.category.replace(/_/g, " ")} · SHA256 {e.sha256.slice(0, 10)}…
                  </small>
                </div>
                <a
                  className="button small secondary"
                  href={e.download_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download size={13} /> Open
                </a>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">No before-charging evidence attached.</p>
        )}
      </div>

      <div className="dp-compare-panel">
        <div className="dp-compare-head">
          <span className="eyebrow">AFTER / INCIDENT EVIDENCE</span>
          <small>{after.length} file{after.length === 1 ? "" : "s"}</small>
        </div>
        {after.length ? (
          <div className="dp-evidence-list">
            {after.map((e) => (
              <div className="dp-evidence-item" key={e.id}>
                <div>
                  <strong>{e.original_name}</strong>
                  <small className="mono">
                    {e.category.replace(/_/g, " ")} · SHA256 {e.sha256.slice(0, 10)}…
                  </small>
                </div>
                <a
                  className="button small secondary"
                  href={e.download_url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download size={13} /> Open
                </a>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">No after-charging or damage evidence attached.</p>
        )}
      </div>
    </div>
  );
}

export function BookingProtectionModal({
  bookingId,
  user,
  api,
  busy,
  onClose,
  onChanged,
  onOpenDispute,
  onReportEmergency,
}: {
  bookingId: string | null;
  user: User;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  busy: boolean;
  onClose: () => void;
  onChanged: (toastMsg: string) => Promise<void>;
  onOpenDispute: (bookingId: string, presetCategory?: string) => void;
  onReportEmergency: (bookingId: string) => void;
}) {
  const [data, setData] = useState<BookingProtectionPayload | null>(null);
  const [monitor, setMonitor] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [working, setWorking] = useState(false);

  // Inspection submission fields
  const [phaseForm, setPhaseForm] = useState<"before" | "after" | null>(null);
  const [chargerCond, setChargerCond] = useState("good");
  const [cableCond, setCableCond] = useState("good");
  const [connectorCond, setConnectorCond] = useState("good");
  const [areaCond, setAreaCond] = useState("Clean and clear");
  const [damageFlag, setDamageFlag] = useState(false);
  const [meterReading, setMeterReading] = useState("");
  const [notes, setNotes] = useState("");
  const [uploadedEv, setUploadedEv] = useState<EvidenceAttachment[]>([]);
  const [confirmNote, setConfirmNote] = useState("");

  async function loadAll() {
    if (!bookingId) return;
    setLoading(true);
    setErr("");
    try {
      const [prot, mon] = await Promise.all([
        api<BookingProtectionPayload>(`/bookings/${bookingId}/protection`),
        api(`/bookings/${bookingId}/session-monitor`),
      ]);
      setData(prot);
      setMonitor(mon);
    } catch (e: any) {
      setErr(e.message || "Unable to load protection data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setPhaseForm(null);
    setUploadedEv([]);
    setDamageFlag(false);
    setNotes("");
    if (bookingId) loadAll();
  }, [bookingId]);

  useEffect(() => {
    if (!bookingId || data?.status !== "charging") return;
    const t = setInterval(() => {
      api(`/bookings/${bookingId}/session-monitor`)
        .then(setMonitor)
        .catch(() => {});
    }, 10000);
    return () => clearInterval(t);
  }, [bookingId, data?.status]);

  if (!bookingId) return null;

  const beforeInsp = data?.inspections.find((i) => i.phase === "before");
  const afterInsp = data?.inspections.find((i) => i.phase === "after");
  const beforeConf = beforeInsp
    ? data?.confirmations.find((c) => c.inspection_id === beforeInsp.id)
    : null;
  const afterConfs = afterInsp
    ? data?.confirmations.filter((c) => c.inspection_id === afterInsp.id) || []
    : [];
  const myAfterConf = afterConfs.find((c) => c.user_id === user.id);

  const isHost = user.role === "host" || user.role === "admin";
  const progressSteps = [
    Boolean(beforeInsp),
    Boolean(beforeConf),
    data?.status === "charging" || data?.status === "completed",
    Boolean(afterInsp),
    afterConfs.length > 0,
  ].filter(Boolean).length;

  async function runAction(fn: () => Promise<void>) {
    setWorking(true);
    setErr("");
    try {
      await fn();
      await loadAll();
    } catch (e: any) {
      setErr(e.message || "Action failed.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !working && !busy) onClose();
      }}
    >
      <section
        className="modal dp-wide-modal"
        role="dialog"
        aria-modal="true"
        aria-label="NXTCharge Damage Protection Workspace"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={20} />
        </button>

        <div className="dp-modal-header">
          <span className="modal-icon">
            <ShieldCheck size={24} />
          </span>
          <div>
            <div className="eyebrow">NXTCHARGE DAMAGE PROTECTION</div>
            <h2>Booking Protection, Inspections & Session Monitor</h2>
          </div>
        </div>

        {/* Inspection Progress Bar */}
        <div className="dp-progress-card">
          <div className="sec-card-head">
            <small>Protection workflow progress</small>
            <strong>{progressSteps} / 5 milestones completed</strong>
          </div>
          <div className="sec-progress-track">
            <div
              className="sec-progress-fill"
              style={{ width: `${(progressSteps / 5) * 100}%` }}
            />
          </div>
        </div>

        {loading && !data ? (
          <div className="empty">Loading inspections and session monitor…</div>
        ) : (
          <div className="dp-modal-body">
            {err && (
              <div className="error" role="alert">
                {err}
              </div>
            )}

            {/* Session Monitoring Panel */}
            {monitor && ["charging", "completed"].includes(monitor.status) && (
              <div className="sec-card dp-monitor-card">
                <div className="sec-card-head">
                  <div>
                    <span className="eyebrow">SESSION MONITORING</span>
                    <h3>
                      {monitor.status === "charging"
                        ? "Active Charging Session"
                        : "Final Session Statement"}
                    </h3>
                  </div>
                  <span className="sec-badge sec-badge--blue">
                    {monitor.measurement_label}
                  </span>
                </div>

                {monitor.ending_soon && (
                  <div className="sec-banner sec-banner--amber">
                    <Clock size={16} />
                    <div>
                      <strong>
                        {monitor.overtime
                          ? "Reserved charging window has ended"
                          : "Booking ending soon"}
                      </strong>
                      <p>
                        Remaining reserved time:{" "}
                        {Math.floor((monitor.remaining_seconds || 0) / 60)} mins.
                        Complete after-charging inspection promptly.
                      </p>
                    </div>
                  </div>
                )}

                <div className="dp-metrics-row">
                  <div>
                    <small>Elapsed time</small>
                    <strong>
                      {Math.floor((monitor.elapsed_seconds || 0) / 60)} mins
                    </strong>
                  </div>
                  <div>
                    <small>Opening meter (actual)</small>
                    <strong>
                      {monitor.opening_meter_reading !== null
                        ? `${monitor.opening_meter_reading} kWh`
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <small>
                      {monitor.closing_meter_reading !== null
                        ? "Closing meter (actual)"
                        : "Estimated energy"}
                    </small>
                    <strong>
                      {monitor.closing_meter_reading !== null
                        ? `${monitor.closing_meter_reading} kWh`
                        : `~${monitor.estimated_energy_kwh} kWh (est.)`}
                    </strong>
                  </div>
                  <div>
                    <small>
                      {monitor.closing_meter_reading !== null
                        ? "Final calculated cost"
                        : "Estimated cost"}
                    </small>
                    <strong>{money(monitor.estimated_cost_paise || 0)}</strong>
                  </div>
                  <div>
                    <small>Rated power & rate</small>
                    <strong>
                      {monitor.charger_power_kw} kW ·{" "}
                      {money(monitor.price_per_kwh_paise)}/kWh
                    </strong>
                  </div>
                </div>

                <div className="dp-ocpp-banner">
                  <Cpu size={15} />
                  <span>
                    <strong>{monitor.ocpp?.protocolVersion}:</strong>{" "}
                    {monitor.physical_disconnect_disclaimer}
                  </span>
                </div>

                <div className="sec-request-actions">
                  <button
                    type="button"
                    className="button small secondary"
                    onClick={() => onReportEmergency(bookingId)}
                  >
                    <AlertTriangle size={14} /> Report safety emergency
                  </button>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => onOpenDispute(bookingId)}
                  >
                    <Scale size={14} /> Raise Dispute
                  </button>
                </div>
              </div>
            )}

            {/* Refundable Security Deposit Ledger */}
            {data?.deposit && data.deposit.status !== "not_required" && (
              <div className="sec-card">
                <div className="sec-card-head">
                  <div>
                    <span className="eyebrow">
                      SIMULATED REFUNDABLE SECURITY DEPOSIT
                    </span>
                    <h3>Demo Payment Ledger</h3>
                  </div>
                  <span className={`status ${data.deposit.status}`}>
                    {data.deposit.status.replace(/_/g, " ")}
                  </span>
                </div>
                <div className="dp-metrics-row">
                  <div>
                    <small>Charging cost (est/final)</small>
                    <strong>
                      {money(data.deposit.charging_cost_paise || 0)}
                    </strong>
                  </div>
                  <div>
                    <small>Refundable deposit</small>
                    <strong>
                      {money(data.deposit.deposit_amount_paise || 0)}
                    </strong>
                  </div>
                  <div>
                    <small>Demonstration total</small>
                    <strong>{money(data.deposit.total_demo_paise || 0)}</strong>
                  </div>
                </div>
                <small className="muted">{data.deposit.ledger_note}</small>
                <div className="sec-request-actions">
                  {user.role === "driver" &&
                    data.deposit.status === "pending" && (
                      <button
                        type="button"
                        className="button small"
                        disabled={working}
                        onClick={() =>
                          runAction(async () => {
                            await api(
                              `/bookings/${bookingId}/deposit/collect`,
                              "POST",
                              {},
                            );
                            await onChanged(
                              "Simulated refundable deposit recorded in demo ledger.",
                            );
                          })
                        }
                      >
                        <Wallet size={14} /> Simulate deposit authorization
                      </button>
                    )}
                  {["collected", "refund_pending"].includes(
                    data.deposit.status,
                  ) &&
                    ["completed", "cancelled"].includes(data.status) && (
                      <button
                        type="button"
                        className="button small secondary"
                        disabled={working}
                        onClick={() =>
                          runAction(async () => {
                            await api(
                              `/bookings/${bookingId}/deposit/refund`,
                              "POST",
                              {},
                            );
                            await onChanged("Demo deposit marked refunded.");
                          })
                        }
                      >
                        Release simulated refund
                      </button>
                    )}
                </div>
              </div>
            )}

            {/* Before-Charging Inspection Section */}
            <div className="sec-card">
              <div className="sec-card-head">
                <div>
                  <span className="eyebrow">STEP 1 · BEFORE CHARGING</span>
                  <h3>Before-charging digital inspection</h3>
                </div>
                {beforeInsp ? (
                  <span className="sec-badge sec-badge--green">
                    <CheckCircle2 size={13} /> Recorded (Immutable)
                  </span>
                ) : (
                  <span className="sec-badge sec-badge--amber">
                    <Clock size={13} /> Required before start
                  </span>
                )}
              </div>

              {beforeInsp ? (
                <>
                  <div className="dp-metrics-row">
                    <div>
                      <small>Charger / Cable / Connector</small>
                      <strong>
                        {beforeInsp.charger_condition} ·{" "}
                        {beforeInsp.cable_condition} ·{" "}
                        {beforeInsp.connector_condition}
                      </strong>
                    </div>
                    <div>
                      <small>Opening meter</small>
                      <strong>{beforeInsp.meter_reading} kWh</strong>
                    </div>
                    <div>
                      <small>Visible damage</small>
                      <strong>
                        {beforeInsp.visible_damage ? "Yes (noted)" : "None"}
                      </strong>
                    </div>
                    <div>
                      <small>Area condition</small>
                      <strong>{beforeInsp.area_condition}</strong>
                    </div>
                  </div>
                  {beforeInsp.notes && (
                    <p className="muted">Notes: {beforeInsp.notes}</p>
                  )}

                  {beforeConf ? (
                    <div
                      className={`sec-banner ${beforeConf.status === "confirmed" ? "sec-banner--blue" : "sec-banner--amber"}`}
                    >
                      <CheckCircle2 size={16} />
                      <div>
                        <strong>
                          Driver verification:{" "}
                          {beforeConf.status.replace(/_/g, " ")}
                        </strong>
                        <p>
                          Confirmed by {beforeConf.confirmed_by_name} at{" "}
                          {new Date(beforeConf.confirmed_at).toLocaleString(
                            "en-IN",
                          )}
                          {beforeConf.note ? ` · ${beforeConf.note}` : ""}
                        </p>
                      </div>
                    </div>
                  ) : user.role === "driver" ? (
                    <div className="dp-confirm-box">
                      <label>
                        Driver review note (optional if confirming, explain if
                        reporting existing damage)
                        <input
                          value={confirmNote}
                          onChange={(e) => setConfirmNote(e.target.value)}
                          placeholder="e.g. Verified cable and meter reading match site condition"
                        />
                      </label>
                      <div className="sec-request-actions">
                        <button
                          type="button"
                          className="button small sec-btn-danger"
                          disabled={working}
                          onClick={() =>
                            runAction(async () => {
                              await api(
                                `/bookings/${bookingId}/inspections/${beforeInsp.id}/confirm`,
                                "POST",
                                {
                                  status: "damage_reported",
                                  note:
                                    confirmNote ||
                                    "Existing damage noticed before charging",
                                },
                              );
                              await onChanged(
                                "Existing damage reported on before-charging inspection.",
                              );
                            })
                          }
                        >
                          Report existing damage
                        </button>
                        <button
                          type="button"
                          className="button small"
                          disabled={working}
                          onClick={() =>
                            runAction(async () => {
                              await api(
                                `/bookings/${bookingId}/inspections/${beforeInsp.id}/confirm`,
                                "POST",
                                { status: "confirmed", note: confirmNote },
                              );
                              await onChanged(
                                "Before-charging condition confirmed! Host can verify arrival code.",
                              );
                            })
                          }
                        >
                          Confirm condition
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="muted">
                      Waiting for EV owner to review and confirm recorded
                      condition.
                    </p>
                  )}
                </>
              ) : isHost && data?.status === "confirmed" ? (
                phaseForm === "before" ? (
                  <InspectionForm
                    phase="before"
                    chargerCond={chargerCond}
                    setChargerCond={setChargerCond}
                    cableCond={cableCond}
                    setCableCond={setCableCond}
                    connectorCond={connectorCond}
                    setConnectorCond={setConnectorCond}
                    areaCond={areaCond}
                    setAreaCond={setAreaCond}
                    damageFlag={damageFlag}
                    setDamageFlag={setDamageFlag}
                    meterReading={meterReading}
                    setMeterReading={setMeterReading}
                    notes={notes}
                    setNotes={setNotes}
                    uploadedEv={uploadedEv}
                    working={working}
                    onUpload={async (
                      file: File,
                      cat: EvidenceAttachment["category"],
                    ) => {
                      await runAction(async () => {
                        const att = await uploadPrivateEvidence(
                          api,
                          file,
                          cat,
                          bookingId,
                        );
                        setUploadedEv((p) => [...p, att]);
                      });
                    }}
                    onCancel={() => setPhaseForm(null)}
                    onSubmit={() =>
                      runAction(async () => {
                        await api(
                          `/bookings/${bookingId}/inspections/before`,
                          "POST",
                          {
                            charger_condition: chargerCond,
                            cable_condition: cableCond,
                            connector_condition: connectorCond,
                            area_condition: areaCond,
                            visible_damage: damageFlag,
                            meter_reading: Number(meterReading),
                            notes,
                            evidence_ids: uploadedEv.map((e) => e.id),
                          },
                        );
                        setPhaseForm(null);
                        setUploadedEv([]);
                        await onChanged(
                          "Before-charging inspection recorded.",
                        );
                      })
                    }
                  />
                ) : (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => setPhaseForm("before")}
                  >
                    <Camera size={14} /> Record before-charging inspection
                  </button>
                )
              ) : (
                <p className="muted">
                  Homeowner will record before-charging inspection once booking
                  is confirmed.
                </p>
              )}
            </div>

            {/* After-Charging Inspection Section */}
            {(data?.status === "charging" ||
              data?.status === "completed" ||
              afterInsp) && (
              <div className="sec-card">
                <div className="sec-card-head">
                  <div>
                    <span className="eyebrow">STEP 2 · AFTER CHARGING</span>
                    <h3>After-charging condition & closing statement</h3>
                  </div>
                  {afterInsp && (
                    <span className="sec-badge sec-badge--green">
                      <CheckCircle2 size={13} /> Recorded
                    </span>
                  )}
                </div>

                {afterInsp ? (
                  <>
                    <div className="dp-metrics-row">
                      <div>
                        <small>Post-session condition</small>
                        <strong>
                          {afterInsp.charger_condition} ·{" "}
                          {afterInsp.cable_condition} ·{" "}
                          {afterInsp.connector_condition}
                        </strong>
                      </div>
                      <div>
                        <small>Closing meter</small>
                        <strong>{afterInsp.meter_reading} kWh</strong>
                      </div>
                      <div>
                        <small>Newly observed damage</small>
                        <strong>
                          {afterInsp.newly_observed_damage ? "Yes" : "None"}
                        </strong>
                      </div>
                    </div>
                    {afterInsp.notes && (
                      <p className="muted">Notes: {afterInsp.notes}</p>
                    )}

                    {!myAfterConf &&
                      (user.role === "driver" || isHost) && (
                        <div className="dp-confirm-box">
                          <label>
                            Confirmation or discrepancy note
                            <input
                              value={confirmNote}
                              onChange={(e) => setConfirmNote(e.target.value)}
                              placeholder="Optional confirmation note"
                            />
                          </label>
                          <div className="sec-request-actions">
                            <button
                              type="button"
                              className="button small secondary"
                              onClick={() =>
                                onOpenDispute(
                                  bookingId,
                                  user.role === "driver"
                                    ? "incorrect_electricity_billing"
                                    : "charger_damage",
                                )
                              }
                            >
                              <Scale size={14} /> Raise Dispute
                            </button>
                            <button
                              type="button"
                              className="button small"
                              disabled={working}
                              onClick={() =>
                                runAction(async () => {
                                  await api(
                                    `/bookings/${bookingId}/inspections/${afterInsp.id}/confirm`,
                                    "POST",
                                    { status: "confirmed", note: confirmNote },
                                  );
                                  await onChanged(
                                    "After-charging statement & condition confirmed.",
                                  );
                                })
                              }
                            >
                              Confirm session & condition
                            </button>
                          </div>
                        </div>
                      )}
                  </>
                ) : phaseForm === "after" ? (
                  <InspectionForm
                    phase="after"
                    chargerCond={chargerCond}
                    setChargerCond={setChargerCond}
                    cableCond={cableCond}
                    setCableCond={setCableCond}
                    connectorCond={connectorCond}
                    setConnectorCond={setConnectorCond}
                    areaCond={areaCond}
                    setAreaCond={setAreaCond}
                    damageFlag={damageFlag}
                    setDamageFlag={setDamageFlag}
                    meterReading={meterReading}
                    setMeterReading={setMeterReading}
                    notes={notes}
                    setNotes={setNotes}
                    uploadedEv={uploadedEv}
                    working={working}
                    onUpload={async (
                      file: File,
                      cat: EvidenceAttachment["category"],
                    ) => {
                      await runAction(async () => {
                        const att = await uploadPrivateEvidence(
                          api,
                          file,
                          cat,
                          bookingId,
                        );
                        setUploadedEv((p) => [...p, att]);
                      });
                    }}
                    onCancel={() => setPhaseForm(null)}
                    onSubmit={() =>
                      runAction(async () => {
                        await api(
                          `/bookings/${bookingId}/inspections/after`,
                          "POST",
                          {
                            charger_condition: chargerCond,
                            cable_condition: cableCond,
                            connector_condition: connectorCond,
                            area_condition: areaCond,
                            newly_observed_damage: damageFlag,
                            meter_reading: Number(meterReading),
                            notes,
                            evidence_ids: uploadedEv.map((e) => e.id),
                          },
                        );
                        setPhaseForm(null);
                        setUploadedEv([]);
                        await onChanged(
                          "After-charging inspection recorded and session finalized.",
                        );
                      })
                    }
                  />
                ) : (
                  <div className="sec-request-actions">
                    <button
                      type="button"
                      className="button small"
                      onClick={() => {
                        setMeterReading(
                          String(monitor?.closing_meter_reading ?? ""),
                        );
                        setPhaseForm("after");
                      }}
                    >
                      <Camera size={14} /> Complete after-charging inspection
                    </button>
                    <button
                      type="button"
                      className="button small secondary"
                      onClick={() => onOpenDispute(bookingId)}
                    >
                      <Scale size={14} /> Raise Dispute
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Before & After Comparison */}
            <BeforeAfterComparison evidence={data?.evidence || []} />
          </div>
        )}
      </section>
    </div>
  );
}

function InspectionForm({
  phase,
  chargerCond,
  setChargerCond,
  cableCond,
  setCableCond,
  connectorCond,
  setConnectorCond,
  areaCond,
  setAreaCond,
  damageFlag,
  setDamageFlag,
  meterReading,
  setMeterReading,
  notes,
  setNotes,
  uploadedEv,
  working,
  onUpload,
  onCancel,
  onSubmit,
}: any) {
  return (
    <form
      className="dp-insp-form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="form-grid">
        <label>
          Charger condition
          <select
            value={chargerCond}
            onChange={(e) => setChargerCond(e.target.value)}
          >
            <option value="excellent">Excellent</option>
            <option value="good">Good</option>
            <option value="fair">Fair</option>
            <option value="damaged">Damaged</option>
            <option value="unsafe">Unsafe</option>
          </select>
        </label>
        <label>
          Charging cable condition
          <select
            value={cableCond}
            onChange={(e) => setCableCond(e.target.value)}
          >
            <option value="excellent">Excellent</option>
            <option value="good">Good</option>
            <option value="fair">Fair</option>
            <option value="damaged">Damaged</option>
            <option value="unsafe">Unsafe</option>
          </select>
        </label>
        <label>
          Connector condition
          <select
            value={connectorCond}
            onChange={(e) => setConnectorCond(e.target.value)}
          >
            <option value="excellent">Excellent</option>
            <option value="good">Good</option>
            <option value="fair">Fair</option>
            <option value="damaged">Damaged</option>
            <option value="unsafe">Unsafe</option>
          </select>
        </label>
        <label>
          {phase === "before"
            ? "Opening electricity meter (kWh)"
            : "Closing electricity meter (kWh)"}
          <input
            type="number"
            step="0.01"
            min="0"
            required
            value={meterReading}
            onChange={(e) => setMeterReading(e.target.value)}
            placeholder="e.g. 120.5"
          />
        </label>
      </div>
      <label>
        Charging area condition
        <input
          required
          minLength={2}
          value={areaCond}
          onChange={(e) => setAreaCond(e.target.value)}
        />
      </label>
      <label className="sec-consent-check">
        <input
          type="checkbox"
          checked={damageFlag}
          onChange={(e) => setDamageFlag(e.target.checked)}
        />
        <span>
          {phase === "before"
            ? "Visible existing damage noticed before charging"
            : "Newly observed damage noticed after charging (requires photo)"}
        </span>
      </label>
      <label>
        Optional incident notes
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={500}
        />
      </label>
      <div className="sec-photo-upload">
        <label>
          <span>
            <Upload size={14} /> Upload private charger / meter photo (max 2MB)
          </span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                onUpload(
                  f,
                  damageFlag
                    ? "damage_photo"
                    : phase === "before"
                      ? "before_photo"
                      : "after_photo",
                );
              }
            }}
          />
        </label>
        {uploadedEv.length > 0 && (
          <small className="sec-text-green">
            {uploadedEv.length} private photo(s) uploaded & metadata-stripped.
          </small>
        )}
      </div>
      <div className="sec-dialog-actions">
        <button
          type="button"
          className="button secondary"
          disabled={working}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button className="button" disabled={working}>
          {working ? "Saving…" : "Submit inspection"}
        </button>
      </div>
    </form>
  );
}

export function DisputeWizardModal({
  open,
  bookingId,
  chargerLabel,
  presetCategory,
  api,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  bookingId: string;
  chargerLabel: string;
  presetCategory?: string;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onClose: () => void;
  onSubmitted: (refNo: string) => Promise<void>;
}) {
  const [step, setStep] = useState(1);
  const [category, setCategory] = useState(presetCategory || "charger_damage");
  const [description, setDescription] = useState("");
  const [incidentAt, setIncidentAt] = useState(
    new Date().toISOString().slice(0, 16),
  );
  const [claimedInr, setClaimedInr] = useState("0");
  const [resolution, setResolution] = useState("investigation");
  const [contactPref, setContactPref] = useState("in_app");
  const [evidence, setEvidence] = useState<EvidenceAttachment[]>([]);
  const [confirmedSubmit, setConfirmedSubmit] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(1);
      setCategory(presetCategory || "charger_damage");
      setDescription("");
      setClaimedInr("0");
      setEvidence([]);
      setConfirmedSubmit(false);
      setErr("");
    }
  }, [open, presetCategory]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="modal dp-wide-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Raise Protection Dispute"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>

        <div className="dp-modal-header">
          <span className="modal-icon sec-icon-danger">
            <Scale size={24} />
          </span>
          <div>
            <div className="eyebrow">NXTCHARGE DAMAGE PROTECTION</div>
            <h2>Raise a protection dispute</h2>
            <small className="muted">
              Booking #{bookingId.slice(0, 8).toUpperCase()} · {chargerLabel}
            </small>
          </div>
        </div>

        <div className="sec-stepper">
          {[
            { num: 1, label: "Select issue" },
            { num: 2, label: "Describe incident" },
            { num: 3, label: "Upload evidence" },
            { num: 4, label: "Review & submit" },
          ].map((s) => (
            <button
              key={s.num}
              type="button"
              className={`sec-step-tab ${step === s.num ? "active" : ""}`}
              onClick={() => setStep(s.num)}
            >
              <span className="sec-step-num">{s.num}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>

        {err && (
          <div className="error" role="alert">
            {err}
          </div>
        )}

        {step === 1 && (
          <div className="sec-step-body">
            <label>
              Issue category
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="charger_damage">1. Charger damage</option>
                <option value="charging_cable_damage">
                  2. Charging cable damage
                </option>
                <option value="connector_damage">3. Connector damage</option>
                <option value="property_damage">4. Property damage</option>
                <option value="unauthorized_access">
                  5. Unauthorized access
                </option>
                <option value="incorrect_electricity_billing">
                  6. Incorrect electricity billing
                </option>
                <option value="unsafe_charging_equipment">
                  7. Unsafe charging equipment
                </option>
                <option value="payment_issue">8. Payment issue</option>
                <option value="inappropriate_behavior">
                  9. Inappropriate behavior
                </option>
                <option value="other_issue">10. Other issue</option>
              </select>
            </label>
            {category === "unsafe_charging_equipment" && (
              <div className="sec-banner sec-banner--amber">
                <AlertTriangle size={17} />
                <div>
                  <strong>Electrical Safety Warning</strong>
                  <p>
                    If you suspect an electrical hazard, stop using the
                    equipment immediately, move to safety, and contact emergency
                    support or qualified electrical personnel.
                  </p>
                </div>
              </div>
            )}
            <div className="sec-step-actions">
              <button
                type="button"
                className="button"
                onClick={() => setStep(2)}
              >
                Continue <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="sec-step-body">
            <label>
              Detailed description of incident
              <textarea
                required
                minLength={15}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explain objectively what happened, when you noticed it, and any meter/equipment discrepancy."
              />
            </label>
            <div className="sec-form-grid">
              <label>
                Incident date & time
                <input
                  type="datetime-local"
                  value={incidentAt}
                  onChange={(e) => setIncidentAt(e.target.value)}
                />
              </label>
              <label>
                Estimated financial loss (₹ — submitted as claim only)
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={claimedInr}
                  onChange={(e) => setClaimedInr(e.target.value)}
                />
              </label>
              <label>
                Requested resolution
                <select
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                >
                  <option value="investigation">Investigation</option>
                  <option value="billing_correction">Billing correction</option>
                  <option value="refund">Refund</option>
                  <option value="damage_compensation">
                    Damage compensation
                  </option>
                  <option value="safety_action">Safety action</option>
                  <option value="other_resolution">Other resolution</option>
                </select>
              </label>
              <label>
                Contact preference
                <select
                  value={contactPref}
                  onChange={(e) => setContactPref(e.target.value)}
                >
                  <option value="in_app">In-app notifications</option>
                  <option value="email">Registered email</option>
                  <option value="phone">Verified phone</option>
                </select>
              </label>
            </div>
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
                onClick={() => {
                  if (description.trim().length < 15) {
                    setErr("Enter at least 15 characters describing the issue.");
                    return;
                  }
                  setErr("");
                  setStep(3);
                }}
              >
                Upload evidence <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="sec-step-body">
            <p>
              Upload private photographs (JPEG/PNG/WebP) or PDF invoices/reports.
              Location metadata is stripped automatically and access is locked
              to dispute participants and administrators.
            </p>
            <div className="sec-form-grid">
              <label>
                Damage / incident photograph
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setBusy(true);
                    setErr("");
                    try {
                      const att = await uploadPrivateEvidence(
                        api,
                        f,
                        "damage_photo",
                        bookingId,
                      );
                      setEvidence((p) => [...p, att]);
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </label>
              <label>
                Supporting document (PDF / photo)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setBusy(true);
                    setErr("");
                    try {
                      const att = await uploadPrivateEvidence(
                        api,
                        f,
                        "supporting_document",
                        bookingId,
                      );
                      setEvidence((p) => [...p, att]);
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </label>
            </div>
            {evidence.length > 0 && (
              <div className="dp-evidence-list">
                {evidence.map((ev) => (
                  <div className="dp-evidence-item" key={ev.id}>
                    <FileText size={15} />
                    <span>{ev.original_name}</span>
                    <small className="mono">{ev.sha256.slice(0, 12)}…</small>
                  </div>
                ))}
              </div>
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
                className="button"
                onClick={() => setStep(4)}
              >
                Review & submit <ArrowRight size={15} />
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="sec-step-body">
            <div className="sec-kv-grid">
              <div>
                <small>Category</small>
                <strong>{category.replace(/_/g, " ")}</strong>
              </div>
              <div>
                <small>Requested resolution</small>
                <strong>{resolution.replace(/_/g, " ")}</strong>
              </div>
              <div>
                <small>Claimed financial loss (subject to review)</small>
                <strong>{money(Math.round(Number(claimedInr || 0) * 100))}</strong>
              </div>
              <div>
                <small>Private evidence attached</small>
                <strong>{evidence.length} file(s)</strong>
              </div>
            </div>
            <p className="sec-reason-box">{description}</p>
            <label className="sec-consent-check">
              <input
                type="checkbox"
                checked={confirmedSubmit}
                onChange={(e) => setConfirmedSubmit(e.target.checked)}
              />
              <span>
                I confirm this report is truthful. Estimated loss is treated as
                a claim only; both parties will be given a fair opportunity to
                respond before any resolution.
              </span>
            </label>
            <div className="sec-step-actions">
              <button
                type="button"
                className="button secondary"
                onClick={() => setStep(3)}
              >
                Back
              </button>
              <button
                type="button"
                className="button sec-btn-danger"
                disabled={busy || !confirmedSubmit}
                onClick={async () => {
                  setBusy(true);
                  setErr("");
                  try {
                    const res = await api("/disputes", "POST", {
                      booking_id: bookingId,
                      category,
                      description,
                      incident_at: incidentAt,
                      claimed_loss_paise: Math.max(
                        0,
                        Math.round(Number(claimedInr || 0) * 100),
                      ),
                      requested_resolution: resolution,
                      contact_preference: contactPref,
                      evidence_ids: evidence.map((e) => e.id),
                    });
                    await onSubmitted(res.reference_no);
                    onClose();
                  } catch (ex: any) {
                    setErr(ex.message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? "Submitting…" : "Confirm & submit dispute"}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export function ChargerSafetyModal({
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
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [ratedKw, setRatedKw] = useState("7.4");
  const [connector, setConnector] = useState("Type 2");
  const [location, setLocation] = useState("");
  const [profStatus, setProfStatus] = useState("self_reported");
  const [maintDate, setMaintDate] = useState("");
  const [equipStatus, setEquipStatus] = useState("Type A RCD + dedicated MCB");
  const [earthing, setEarthing] = useState("self_reported");
  const [emergencyContact, setEmergencyContact] = useState("");
  const [docRef, setDocRef] = useState("");
  const [requireDeposit, setRequireDeposit] = useState(false);
  const [depositInr, setDepositInr] = useState("200");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!charger) return;
    setErr("");
    api(`/host/chargers/${charger.id}/safety`)
      .then((res) => {
        const s = res.safety;
        const c = res.charger;
        setManufacturer(s?.manufacturer || "");
        setModel(s?.model || "");
        setRatedKw(String(s?.rated_power_kw || charger.kw || 7.4));
        setConnector(s?.connector_type || charger.connector || "Type 2");
        setLocation(s?.installation_location || charger.location_type || "");
        setProfStatus(s?.professional_inspection_status || "self_reported");
        setMaintDate(s?.last_maintenance_date || "");
        setEquipStatus(s?.safety_equipment_status || "Dedicated MCB + RCD");
        setEarthing(s?.earthing_status || "self_reported");
        setEmergencyContact(s?.emergency_contact || "");
        setDocRef(s?.installation_doc_ref || "");
        setRequireDeposit(Boolean(c?.require_deposit));
        setDepositInr(String((c?.deposit_amount_paise ?? 20000) / 100));
      })
      .catch(() => {});
  }, [charger?.id]);

  if (!charger) return null;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="modal dp-wide-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Charger Electrical Safety & Deposit Settings"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={20} />
        </button>
        <span className="modal-icon">
          <Zap size={24} />
        </span>
        <div className="eyebrow">ELECTRICAL SAFETY & DEPOSIT CONFIGURATION</div>
        <h2>{charger.name}</h2>
        <p>
          Self-reported hardware checks are distinguished from professionally
          verified electrical inspections. Software does not replace physical
          certification.
        </p>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setErr("");
            try {
              await api(`/host/chargers/${charger.id}/safety`, "PUT", {
                manufacturer,
                model,
                rated_power_kw: Number(ratedKw),
                connector_type: connector,
                installation_location: location,
                professional_inspection_status: profStatus,
                last_maintenance_date: maintDate,
                safety_equipment_status: equipStatus,
                earthing_status: earthing,
                emergency_contact: emergencyContact,
                installation_doc_ref: docRef,
                require_deposit: requireDeposit,
                deposit_amount_paise: Math.round(
                  Number(depositInr || 0) * 100,
                ),
              });
              await onSaved("Electrical safety & deposit settings saved.");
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
              Charger manufacturer
              <input
                required
                minLength={2}
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                placeholder="e.g. Tata Power EZ / Exicom / Delta"
              />
            </label>
            <label>
              Charger model
              <input
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="e.g. Spin Air 7.4kW"
              />
            </label>
            <label>
              Rated power (kW)
              <input
                type="number"
                step="0.1"
                required
                value={ratedKw}
                onChange={(e) => setRatedKw(e.target.value)}
              />
            </label>
            <label>
              Connector type
              <select
                value={connector}
                onChange={(e) => setConnector(e.target.value)}
              >
                <option value="Type 2">Type 2</option>
                <option value="CCS2">CCS2</option>
                <option value="Bharat AC">Bharat AC</option>
              </select>
            </label>
            <label>
              Installation location
              <input
                required
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Covered pillar bay"
              />
            </label>
            <label>
              Professional inspection status
              <select
                value={profStatus}
                onChange={(e) => setProfStatus(e.target.value)}
              >
                <option value="self_reported">Self-reported only</option>
                <option value="scheduled">Inspection scheduled</option>
                <option value="verified_by_electrician">
                  Verified by licensed electrician
                </option>
              </select>
            </label>
            <label>
              Earthing verification status
              <select
                value={earthing}
                onChange={(e) => setEarthing(e.target.value)}
              >
                <option value="self_reported">Self-reported</option>
                <option value="verified">Tested & verified</option>
                <option value="needs_check">Needs professional check</option>
              </select>
            </label>
            <label>
              Last maintenance date
              <input
                type="date"
                value={maintDate}
                onChange={(e) => setMaintDate(e.target.value)}
              />
            </label>
            <label>
              Safety equipment status
              <input
                required
                value={equipStatus}
                onChange={(e) => setEquipStatus(e.target.value)}
                placeholder="32A MCB + 30mA RCCB"
              />
            </label>
            <label>
              Emergency contact phone
              <input
                required
                value={emergencyContact}
                onChange={(e) => setEmergencyContact(e.target.value)}
                placeholder="+91 98XXXXXX10"
              />
            </label>
          </div>
          <label>
            Installation document reference (optional)
            <input
              value={docRef}
              onChange={(e) => setDocRef(e.target.value)}
              placeholder="Certificate # or electrician invoice ID"
            />
          </label>
          <div className="sec-checklist-box">
            <strong>Optional Refundable Security Deposit (Demo Ledger)</strong>
            <label className="sec-consent-check">
              <input
                type="checkbox"
                checked={requireDeposit}
                onChange={(e) => setRequireDeposit(e.target.checked)}
              />
              <span>
                Require simulated refundable security deposit on bookings
              </span>
            </label>
            {requireDeposit && (
              <label>
                Sample deposit amount (₹)
                <input
                  type="number"
                  min="10"
                  max="5000"
                  value={depositInr}
                  onChange={(e) => setDepositInr(e.target.value)}
                />
              </label>
            )}
          </div>
          {err && <p className="error">{err}</p>}
          <button className="button full" disabled={busy}>
            {busy ? "Saving…" : "Save safety & deposit configuration"}
          </button>
        </form>
      </section>
    </div>
  );
}
