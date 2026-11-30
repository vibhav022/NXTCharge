import React, { useEffect, useState } from "react";
import {
  Scale,
  Clock,
  CheckCircle2,
  XCircle,
  MessageSquare,
  ShieldAlert,
  ArrowLeft,
  Upload,
  Send,
  Gavel,
  Ban,
  AlertTriangle,
} from "lucide-react";
import {
  BeforeAfterComparison,
  uploadPrivateEvidence,
} from "./DamageProtectionModals";
import type { Dispute, DisputeDetail, User } from "./types";

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

const fmtDate = (v?: string | null) =>
  v
    ? new Date(v).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }) + " IST"
    : "—";

export function MyDisputesView({
  disputes,
  api,
  onRefresh,
  onNotify,
}: {
  disputes: Dispute[];
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DisputeDetail | null>(null);
  const [reply, setReply] = useState("");
  const [appealReason, setAppealReason] = useState("");
  const [showAppeal, setShowAppeal] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadDetail(id: string) {
    setErr("");
    try {
      const d = await api<DisputeDetail>(`/disputes/${id}`);
      setDetail(d);
    } catch (e: any) {
      setErr(e.message);
    }
  }

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId]);

  if (selectedId && detail) {
    const d = detail.dispute;
    return (
      <div className="dp-dispute-detail">
        <button
          type="button"
          className="button small secondary"
          onClick={() => setSelectedId(null)}
        >
          <ArrowLeft size={14} /> Back to My Disputes
        </button>

        {err && <div className="error">{err}</div>}

        <div className="sec-card">
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">{d.reference_no}</span>
              <h2>{d.category.replace(/_/g, " ")}</h2>
              <small>
                {d.charger_name} ({d.charger_area}) · Raised by {d.raised_by_name}
              </small>
            </div>
            <span className={`status ${d.status}`}>
              {d.status.replace(/_/g, " ")}
            </span>
          </div>
          <p className="sec-reason-box">{d.description}</p>
          <div className="dp-metrics-row">
            <div>
              <small>Claimed financial loss (claim only)</small>
              <strong>{money(d.claimed_loss_paise)}</strong>
            </div>
            <div>
              <small>Approved compensation</small>
              <strong>{money(d.approved_compensation_paise)}</strong>
            </div>
            <div>
              <small>Requested resolution</small>
              <strong>{d.requested_resolution.replace(/_/g, " ")}</strong>
            </div>
          </div>
          {d.resolution_summary && (
            <div className="sec-banner sec-banner--blue">
              <CheckCircle2 size={16} />
              <div>
                <strong>Final Resolution & Explanation</strong>
                <p>{d.resolution_summary}</p>
              </div>
            </div>
          )}
        </div>

        {/* Vertical Timeline */}
        <div className="sec-card">
          <span className="eyebrow">DISPUTE TIMELINE</span>
          <h3>Case updates & administrator actions</h3>
          <ol className="dp-timeline">
            {detail.history.map((h) => (
              <li key={h.id}>
                <span className="dp-timeline-dot" />
                <div>
                  <strong>{h.to_status.replace(/_/g, " ")}</strong>
                  <p>{h.note}</p>
                  <small>
                    {h.changed_by_name || "System"} · {fmtDate(h.created_at)}
                  </small>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <BeforeAfterComparison evidence={detail.evidence} />

        {/* Messages & Additional Evidence */}
        <div className="sec-card">
          <span className="eyebrow">STATEMENTS & RESPONSES</span>
          <h3>Discussion & evidence response</h3>
          <div className="dp-messages">
            {detail.messages.length ? (
              detail.messages.map((m) => (
                <div
                  key={m.id}
                  className={`dp-msg ${m.is_admin_request ? "dp-msg--admin" : ""}`}
                >
                  <div className="dp-msg-head">
                    <strong>
                      {m.sender_name} ({m.sender_role})
                    </strong>
                    <small>{fmtDate(m.created_at)}</small>
                  </div>
                  <p>{m.message}</p>
                </div>
              ))
            ) : (
              <p className="muted">No follow-up messages yet.</p>
            )}
          </div>

          <form
            className="dp-reply-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setErr("");
              try {
                await api(`/disputes/${d.id}/messages`, "POST", {
                  message: reply,
                });
                setReply("");
                await loadDetail(d.id);
                await onRefresh();
                onNotify("Response posted to dispute timeline.");
              } catch (ex: any) {
                setErr(ex.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <textarea
              required
              minLength={2}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              placeholder="Write your statement or reply to an administrator request…"
            />
            <div className="sec-request-actions">
              <label className="button small secondary dp-upload-label">
                <Upload size={14} /> Attach evidence
                <input
                  type="file"
                  hidden
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setBusy(true);
                    try {
                      const att = await uploadPrivateEvidence(
                        api,
                        f,
                        "supporting_document",
                        d.booking_id,
                      );
                      await api(`/disputes/${d.id}/messages`, "POST", {
                        message: `Uploaded supporting evidence: ${att.original_name}`,
                        evidence_ids: [att.id],
                      });
                      await loadDetail(d.id);
                      onNotify("Evidence attached securely.");
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
              </label>
              <button className="button small" disabled={busy}>
                <Send size={14} /> Send response
              </button>
            </div>
          </form>

          {["resolved", "rejected"].includes(d.status) && (
            <div className="dp-appeal-box">
              {!showAppeal ? (
                <button
                  type="button"
                  className="button small secondary"
                  onClick={() => setShowAppeal(true)}
                >
                  Escalate / Appeal decision
                </button>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBusy(true);
                    try {
                      await api(`/disputes/${d.id}/appeal`, "POST", {
                        reason: appealReason,
                      });
                      setShowAppeal(false);
                      setAppealReason("");
                      await loadDetail(d.id);
                      await onRefresh();
                      onNotify("Dispute escalated to appeal review.");
                    } catch (ex: any) {
                      setErr(ex.message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <label>
                    Appeal explanation (min 10 chars)
                    <input
                      required
                      minLength={10}
                      value={appealReason}
                      onChange={(e) => setAppealReason(e.target.value)}
                      placeholder="Explain new evidence or why the decision should be reviewed"
                    />
                  </label>
                  <button className="button small" disabled={busy}>
                    Submit appeal
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return disputes.length ? (
    <div className="sec-request-grid">
      {disputes.map((d) => (
        <article className="sec-card" key={d.id}>
          <div className="sec-card-head">
            <div>
              <span className="eyebrow">{d.reference_no}</span>
              <h3>{d.category.replace(/_/g, " ")}</h3>
              <small>
                {d.charger_name} · #{d.booking_id.slice(0, 8).toUpperCase()}
              </small>
            </div>
            <span className={`status ${d.status}`}>
              {d.status.replace(/_/g, " ")}
            </span>
          </div>
          <p className="muted">{d.description.slice(0, 140)}…</p>
          <div className="sec-kv-grid">
            <div>
              <small>Submitted</small>
              <strong>{fmtDate(d.created_at)}</strong>
            </div>
            <div>
              <small>Last updated</small>
              <strong>{fmtDate(d.updated_at)}</strong>
            </div>
          </div>
          <div className="sec-request-actions">
            <button
              type="button"
              className="button small"
              onClick={() => setSelectedId(d.id)}
            >
              View details
            </button>
          </div>
        </article>
      ))}
    </div>
  ) : (
    <div className="empty">
      <Scale size={28} />
      <h3>No disputes filed</h3>
      <p>
        If a charging issue, meter discrepancy, or equipment damage occurs, you
        can raise a dispute directly from your booking.
      </p>
    </div>
  );
}

export function AdminDisputesWorkspace({
  user,
  api,
  onNotify,
  onGlobalRefresh,
}: {
  user: User;
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onNotify: (msg: string) => void;
  onGlobalRefresh: () => Promise<void>;
}) {
  const [payload, setPayload] = useState<{
    stats: any;
    disputes: Dispute[];
  } | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DisputeDetail | null>(null);
  const [notes, setNotes] = useState("");
  const [resolution, setResolution] = useState("");
  const [compInr, setCompInr] = useState("0");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function loadList() {
    const qs = new URLSearchParams();
    if (statusFilter) qs.set("status", statusFilter);
    if (categoryFilter) qs.set("category", categoryFilter);
    if (priorityFilter) qs.set("priority", priorityFilter);
    const data = await api(`/admin/disputes?${qs.toString()}`);
    setPayload(data);
  }

  async function loadCase(id: string) {
    setErr("");
    try {
      const d = await api<DisputeDetail>(`/disputes/${id}`);
      setDetail(d);
    } catch (ex: any) {
      setErr(ex.message);
    }
  }

  useEffect(() => {
    loadList();
  }, [statusFilter, categoryFilter, priorityFilter]);

  useEffect(() => {
    if (activeId) loadCase(activeId);
    else setDetail(null);
  }, [activeId]);

  async function runDecision(
    decisionType: string,
    extra: Record<string, unknown> = {},
  ) {
    if (!activeId) return;
    if (notes.trim().length < 5) {
      setErr("Enter an administrator decision note (minimum 5 characters).");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await api(`/admin/disputes/${activeId}/decision`, "POST", {
        decision_type: decisionType,
        notes,
        proposed_resolution: resolution || notes,
        compensation_paise: Math.max(0, Math.round(Number(compInr || 0) * 100)),
        ...extra,
      });
      setNotes("");
      await loadCase(activeId);
      await loadList();
      await onGlobalRefresh();
      onNotify(`Dispute action '${decisionType.replace(/_/g, " ")}' recorded.`);
    } catch (ex: any) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  }

  const stats = payload?.stats || {
    total: 0,
    open: 0,
    highPrioritySafety: 0,
    awaitingResponse: 0,
    resolved: 0,
    rejected: 0,
    suspendedChargers: 0,
  };

  return (
    <section className="dp-admin-section">
      <div className="section-heading">
        <div>
          <span className="eyebrow">TRUST & SAFETY DISPUTE CENTER</span>
          <h2>Dispute investigation & charger protection</h2>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="dp-admin-kpis">
        <div className="sec-card dp-kpi">
          <small>Total disputes</small>
          <strong>{stats.total}</strong>
        </div>
        <div className="sec-card dp-kpi">
          <small>Open cases</small>
          <strong>{stats.open}</strong>
        </div>
        <div className="sec-card dp-kpi">
          <small>High-priority safety</small>
          <strong>{stats.highPrioritySafety}</strong>
        </div>
        <div className="sec-card dp-kpi">
          <small>Awaiting response</small>
          <strong>{stats.awaitingResponse}</strong>
        </div>
        <div className="sec-card dp-kpi">
          <small>Resolved / Rejected</small>
          <strong>
            {stats.resolved} / {stats.rejected}
          </strong>
        </div>
        <div className="sec-card dp-kpi">
          <small>Suspended chargers</small>
          <strong>{stats.suspendedChargers}</strong>
        </div>
      </div>

      {/* Filters */}
      <div className="filters">
        <select
          aria-label="Filter dispute status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">All statuses</option>
          <option value="submitted">Submitted</option>
          <option value="under_review">Under review</option>
          <option value="awaiting_response">Awaiting response</option>
          <option value="evidence_review">Evidence review</option>
          <option value="appealed">Appealed</option>
          <option value="resolved">Resolved</option>
          <option value="rejected">Rejected</option>
        </select>
        <select
          aria-label="Filter dispute category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
        >
          <option value="">All categories</option>
          <option value="charger_damage">Charger damage</option>
          <option value="charging_cable_damage">Cable damage</option>
          <option value="connector_damage">Connector damage</option>
          <option value="property_damage">Property damage</option>
          <option value="incorrect_electricity_billing">
            Incorrect billing
          </option>
          <option value="unsafe_charging_equipment">Unsafe equipment</option>
          <option value="unauthorized_access">Unauthorized access</option>
          <option value="payment_issue">Payment issue</option>
        </select>
        <select
          aria-label="Filter priority"
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
        >
          <option value="">All priorities</option>
          <option value="high">High priority</option>
          <option value="normal">Normal</option>
          <option value="critical">Critical</option>
        </select>
      </div>

      {activeId && detail ? (
        <div className="dp-workspace-wrap">
          <button
            type="button"
            className="button small secondary"
            onClick={() => setActiveId(null)}
          >
            <ArrowLeft size={14} /> Back to queue
          </button>

          {err && <div className="error">{err}</div>}

          <div className="dp-three-col">
            {/* Left Panel */}
            <aside className="sec-card">
              <span className="eyebrow">CASE PARTIES & BOOKING</span>
              <h3>{detail.dispute.reference_no}</h3>
              <div className="sec-list">
                <div className="sec-list-item">
                  <div>
                    <strong>Raised by</strong>
                    <small>
                      {detail.dispute.raised_by_name} (
                      {detail.dispute.raised_by_role})
                    </small>
                  </div>
                </div>
                <div className="sec-list-item">
                  <div>
                    <strong>Other party</strong>
                    <small>
                      {detail.dispute.against_user_name || "—"} (
                      {detail.dispute.against_user_role || "—"})
                    </small>
                  </div>
                </div>
                <div className="sec-list-item">
                  <div>
                    <strong>Vehicle</strong>
                    <small>
                      {detail.dispute.manufacturer} {detail.dispute.model} ·{" "}
                      {detail.dispute.registration_number}
                    </small>
                  </div>
                </div>
                <div className="sec-list-item">
                  <div>
                    <strong>Charger</strong>
                    <small>
                      {detail.dispute.charger_name} ({detail.dispute.charger_kw}{" "}
                      kW · {detail.dispute.charger_connector})
                    </small>
                  </div>
                </div>
                <div className="sec-list-item">
                  <div>
                    <strong>Booking status & window</strong>
                    <small>
                      {detail.dispute.booking_status} ·{" "}
                      {fmtDate(detail.dispute.start_at)}
                    </small>
                  </div>
                </div>
              </div>
            </aside>

            {/* Main Panel */}
            <div className="dp-main-col">
              <div className="sec-card">
                <span className="eyebrow">EVIDENCE & METER LOGS</span>
                <h3>{detail.dispute.category.replace(/_/g, " ")}</h3>
                <p className="sec-reason-box">{detail.dispute.description}</p>
                <div className="dp-metrics-row">
                  <div>
                    <small>Claimed loss (unverified)</small>
                    <strong>{money(detail.dispute.claimed_loss_paise)}</strong>
                  </div>
                  <div>
                    <small>Opening meter</small>
                    <strong>
                      {detail.meter?.opening !== undefined
                        ? `${detail.meter.opening} kWh`
                        : "—"}
                    </strong>
                  </div>
                  <div>
                    <small>Closing meter</small>
                    <strong>
                      {detail.meter?.closing !== undefined
                        ? `${detail.meter.closing} kWh`
                        : "—"}
                    </strong>
                  </div>
                </div>
                <BeforeAfterComparison evidence={detail.evidence} />
                <div className="dp-messages">
                  {detail.messages.map((m) => (
                    <div className="dp-msg" key={m.id}>
                      <div className="dp-msg-head">
                        <strong>
                          {m.sender_name} ({m.sender_role})
                        </strong>
                        <small>{fmtDate(m.created_at)}</small>
                      </div>
                      <p>{m.message}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Right Panel */}
            <aside className="sec-card">
              <span className="eyebrow">ADMINISTRATOR DECISION</span>
              <span className={`status ${detail.dispute.status}`}>
                {detail.dispute.status.replace(/_/g, " ")}
              </span>
              <div className="sec-banner sec-banner--blue">
                <ShieldAlert size={16} />
                <div>
                  <small>
                    Neutral Review Rule: Verify evidence from both homeowner and
                    driver fairly before allocating responsibility or deposit
                    adjustments.
                  </small>
                </div>
              </div>
              <label>
                Administrator notes / message to parties
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Document findings, evidence gaps, or reason for suspension/decision"
                />
              </label>
              <label>
                Proposed resolution summary
                <input
                  value={resolution}
                  onChange={(e) => setResolution(e.target.value)}
                  placeholder="e.g. Refund deposit; host advised on cable wear"
                />
              </label>
              <label>
                Approved compensation / adjustment (₹)
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={compInr}
                  onChange={(e) => setCompInr(e.target.value)}
                />
              </label>
              <div className="dp-admin-actions">
                <button
                  type="button"
                  className="button small secondary"
                  disabled={busy}
                  onClick={() => runDecision("request_evidence")}
                >
                  <MessageSquare size={13} /> Request evidence
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={busy}
                  onClick={() => runDecision("resolve")}
                >
                  <Gavel size={13} /> Resolve dispute
                </button>
                <button
                  type="button"
                  className="button small secondary"
                  disabled={busy}
                  onClick={() => runDecision("reject")}
                >
                  <XCircle size={13} /> Reject claim
                </button>
                <button
                  type="button"
                  className="button small sec-btn-danger"
                  disabled={busy}
                  onClick={() => runDecision("suspend_charger")}
                >
                  <AlertTriangle size={13} /> Suspend charger
                </button>
                <button
                  type="button"
                  className="button small secondary"
                  disabled={busy}
                  onClick={() => runDecision("restrict_account")}
                >
                  <Ban size={13} /> Restrict account
                </button>
                <button
                  type="button"
                  className="button small secondary"
                  disabled={busy}
                  onClick={() => runDecision("allow_reopen")}
                >
                  Allow reopen
                </button>
              </div>
            </aside>
          </div>
        </div>
      ) : (
        <div className="table-wrap card-section">
          <table>
            <thead>
              <tr>
                <th>Reference / Category</th>
                <th>Parties & Charger</th>
                <th>Claim</th>
                <th>Priority</th>
                <th>Status</th>
                <th>Inspect</th>
              </tr>
            </thead>
            <tbody>
              {(payload?.disputes || []).map((d) => (
                <tr key={d.id}>
                  <td>
                    <strong className="mono">{d.reference_no}</strong>
                    <small>{d.category.replace(/_/g, " ")}</small>
                  </td>
                  <td>
                    <strong>{d.charger_name}</strong>
                    <small>
                      {d.raised_by_name} vs {d.against_user_name || "—"}
                    </small>
                  </td>
                  <td>{money(d.claimed_loss_paise)}</td>
                  <td>
                    <span className={`sec-badge ${d.priority === "high" || d.priority === "critical" ? "sec-badge--red" : "sec-badge--neutral"}`}>
                      {d.priority}
                    </span>
                  </td>
                  <td>
                    <span className={`status ${d.status}`}>
                      {d.status.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="button small"
                      onClick={() => setActiveId(d.id)}
                    >
                      Investigate
                    </button>
                  </td>
                </tr>
              ))}
              {(!payload || payload.disputes.length === 0) && (
                <tr>
                  <td colSpan={6} className="muted">
                    No disputes match the active filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
