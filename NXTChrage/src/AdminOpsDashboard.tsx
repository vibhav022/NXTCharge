import React, { useEffect, useState } from "react";
import { Database, DollarSign, Download, ShieldAlert, Sparkles } from "lucide-react";

const money = (paise: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(paise / 100);

export function AdminOpsOverviewSection({
  api,
  onNotify,
  onGlobalRefresh,
}: {
  api: <T = any>(url: string, method?: string, body?: unknown) => Promise<T>;
  onNotify: (m: string) => void;
  onGlobalRefresh: () => Promise<void>;
}) {
  const [overview, setOverview] = useState<any>(null);
  const [payments, setPayments] = useState<any>({ orders: [], settlements: [], adjustments: [] });
  const [reviews, setReviews] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);

  async function loadAll() {
    try {
      const [ov, pay, rev] = await Promise.all([
        api("/admin/overview"),
        api("/admin/payments"),
        api<any[]>("/admin/reviews"),
      ]);
      setOverview(ov);
      setPayments(pay);
      setReviews(rev);
    } catch {}
  }

  useEffect(() => {
    loadAll();
  }, []);

  if (!overview) return null;

  return (
    <div className="dp-admin-section">
      <div className="sec-card-head">
        <div>
          <span className="eyebrow">REAL-TIME OPERATIONS METRICS</span>
          <h2>Platform health, payments & safety telemetry</h2>
          <small className="muted">
            All metrics reflect live SQLite records only ({overview.architecture}). Demo & live transactions are isolated.
          </small>
        </div>
        <div className="inline-actions">
          <button
            type="button"
            className="button small secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const b = await api<any>("/admin/system/backup", "POST", {});
                onNotify(b.filename ? `Database snapshot saved: ${b.filename}` : b.note);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Download size={14} /> Backup SQLite
          </button>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const s = await api<any>("/admin/demo/seed", "POST", {});
                await loadAll();
                await onGlobalRefresh();
                onNotify(
                  s.alreadySeeded
                    ? "Ideathon demo dataset is already seeded."
                    : "Ideathon demo dataset seeded ([DEMO] accounts & sample records).",
                );
              } catch (e: any) {
                onNotify(e.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <Sparkles size={14} /> Seed Demo Dataset
          </button>
        </div>
      </div>

      <div className="dp-admin-kpis">
        <div className="dp-kpi"><span>Registered / Verified</span><strong>{overview.totalUsers} / {overview.verifiedUsers}</strong></div>
        <div className="dp-kpi"><span>Approved / Pending Chargers</span><strong>{overview.approvedChargers} / {overview.pendingChargers}</strong></div>
        <div className="dp-kpi"><span>Pending / Active / Done Bookings</span><strong>{overview.pendingBookings} / {overview.activeSessions} / {overview.completedSessions}</strong></div>
        <div className="dp-kpi"><span>Open Disputes / Safety Reports</span><strong>{overview.openDisputes} / {overview.openSafetyReports}</strong></div>
        <div className="dp-kpi"><span>Suspended Accounts / Chargers</span><strong>{overview.suspendedAccounts} / {overview.suspendedChargers}</strong></div>
        <div className="dp-kpi"><span>Metered Energy (kWh)</span><strong>{overview.recordedKwh}</strong></div>
        <div className="dp-kpi"><span>Demo Payments (Isolated)</span><strong>{money(overview.demoPaymentTotalPaise)}</strong></div>
        <div className="dp-kpi"><span>Live Gateway Payments</span><strong>{money(overview.livePaymentTotalPaise)}</strong></div>
        <div className="dp-kpi"><span>Est. Solar CO₂ Offset</span><strong>{overview.estimatedSolarAvoidedKg} kg</strong></div>
        <div className="dp-kpi"><span>Meter Flags / Adj. Queue</span><strong>{overview.flaggedMeterReadings} / {overview.pendingAdjustments}</strong></div>
      </div>

      {payments.adjustments?.length > 0 && (
        <div className="sec-card">
          <span className="eyebrow">BILLING ADJUSTMENT QUEUE</span>
          <div className="dp-evidence-list">
            {payments.adjustments.map((adj: any) => (
              <div className="dp-evidence-item" key={adj.id}>
                <div>
                  <strong>{adj.requester_name}: {money(adj.original_cost_paise)} → {money(adj.adjusted_cost_paise)}</strong>
                  <small>{adj.reason} · <span className={`status ${adj.status}`}>{adj.status}</span></small>
                </div>
                {adj.status === "pending" && (
                  <div className="inline-actions">
                    <button
                      type="button"
                      className="button small"
                      onClick={async () => {
                        await api(`/admin/billing-adjustments/${adj.id}/review`, "POST", { status: "approved" });
                        await loadAll();
                        onNotify("Billing adjustment approved.");
                      }}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="button small secondary"
                      onClick={async () => {
                        await api(`/admin/billing-adjustments/${adj.id}/review`, "POST", { status: "rejected" });
                        await loadAll();
                        onNotify("Billing adjustment rejected.");
                      }}
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {payments.orders?.length > 0 && (
        <div className="sec-card">
          <span className="eyebrow"><DollarSign size={13} /> RECENT PAYMENT TRANSACTIONS & COMMISSIONS</span>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Driver / Charger</th>
                  <th>Amount / Fee</th>
                  <th>Mode</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {payments.orders.slice(0, 8).map((o: any) => (
                  <tr key={o.id}>
                    <td className="mono">{o.receipt_number}</td>
                    <td><strong>{o.driver_name}</strong><small>{o.charger_name}</small></td>
                    <td>{money(o.total_amount_paise)}<small>Fee {money(o.platform_fee_paise)}</small></td>
                    <td><span className="pill">{o.is_simulated ? "SIMULATED" : "LIVE"}</span></td>
                    <td><span className={`status ${o.status}`}>{o.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reviews.some((r) => r.status === "flagged") && (
        <div className="sec-card">
          <span className="eyebrow"><ShieldAlert size={13} /> REVIEW MODERATION QUEUE</span>
          <div className="dp-evidence-list">
            {reviews.filter((r) => r.status === "flagged").map((r) => (
              <div className="dp-evidence-item" key={r.id}>
                <div>
                  <strong>{r.charger_name} ({r.overall_rating}/5) by {r.reviewer_name}</strong>
                  <small>{r.flag_reason || r.comment}</small>
                </div>
                <div className="inline-actions">
                  <button
                    type="button"
                    className="button small"
                    onClick={async () => {
                      await api(`/admin/reviews/${r.id}/moderate`, "POST", { status: "published" });
                      await loadAll();
                      onNotify("Review restored.");
                    }}
                  >
                    Restore
                  </button>
                  <button
                    type="button"
                    className="button small sec-btn-danger"
                    onClick={async () => {
                      await api(`/admin/reviews/${r.id}/moderate`, "POST", { status: "removed" });
                      await loadAll();
                      onNotify("Review removed.");
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
