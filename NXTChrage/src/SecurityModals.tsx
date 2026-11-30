import React, { useState } from "react";
import {
  ShieldCheck,
  AlertTriangle,
  Flag,
  KeyRound,
  RefreshCw,
  X,
  Lock,
} from "lucide-react";
import type { HostBooking } from "./types";

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  danger,
  withReason,
  reasonPlaceholder,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  withReason?: boolean;
  reasonPlaceholder?: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <section
        className="modal sec-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onCancel}
        >
          <X size={20} />
        </button>
        <span className={`modal-icon ${danger ? "sec-icon-danger" : ""}`}>
          {danger ? <AlertTriangle size={24} /> : <ShieldCheck size={24} />}
        </span>
        <h2 id="confirm-dialog-title">{title}</h2>
        <p>{message}</p>
        {withReason && (
          <label>
            Reason / note (optional)
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={reasonPlaceholder || "Add an explanation"}
              maxLength={300}
            />
          </label>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="sec-dialog-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onCancel}
          >
            Keep as is
          </button>
          <button
            type="button"
            className={`button ${danger ? "sec-btn-danger" : ""}`}
            disabled={busy}
            onClick={() => onConfirm(reason)}
          >
            {busy ? "Please wait…" : confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}

export function ReportModal({
  open,
  defaults,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  open: boolean;
  defaults: {
    booking_id?: string;
    reported_user_id?: string;
    category?: string;
  } | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onSubmit: (payload: {
    category: string;
    description: string;
    booking_id?: string;
    reported_user_id?: string;
    cancel_unsafe_booking: boolean;
  }) => Promise<void>;
}) {
  const [category, setCategory] = useState(
    defaults?.category || "inappropriate_behavior",
  );
  const [description, setDescription] = useState("");
  const [cancelUnsafe, setCancelUnsafe] = useState(false);

  if (!open) return null;
  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="modal sec-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Report safety concern or contact support"
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
        <span className="modal-icon sec-icon-danger">
          <Flag size={24} />
        </span>
        <div className="eyebrow">TRUST & SAFETY</div>
        <h2>Report a concern or contact support</h2>
        <p>
          Reports are logged in the platform security audit trail for review.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit({
              category,
              description,
              booking_id: defaults?.booking_id,
              reported_user_id: defaults?.reported_user_id,
              cancel_unsafe_booking: cancelUnsafe,
            });
          }}
        >
          <label>
            Category
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="inappropriate_behavior">
                Report inappropriate behavior
              </option>
              <option value="unauthorized_access">
                Report unauthorized access
              </option>
              <option value="suspicious_activity">
                Report suspicious activity
              </option>
              <option value="unsafe_facility">Unsafe charging facility</option>
              <option value="platform_support">Contact platform support</option>
            </select>
          </label>
          <label>
            Describe what happened
            <textarea
              required
              minLength={10}
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Provide clear details so our Trust & Safety team can investigate."
            />
          </label>
          {defaults?.booking_id && (
            <label className="sec-consent-check">
              <input
                type="checkbox"
                checked={cancelUnsafe}
                onChange={(e) => setCancelUnsafe(e.target.checked)}
              />
              <span>
                Also immediately cancel this upcoming unsafe booking and revoke
                arrival access
              </span>
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button full sec-btn-danger" disabled={busy}>
            {busy ? "Submitting…" : "Submit safety report"}
          </button>
        </form>
      </section>
    </div>
  );
}

export function ArrivalCheckInModal({
  booking,
  busy,
  error,
  onClose,
  onRegenerate,
  onSubmit,
}: {
  booking: HostBooking | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRegenerate: (bookingId: string) => Promise<void>;
  onSubmit: (
    booking: HostBooking,
    reading: number,
    code?: string,
  ) => Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [reading, setReading] = useState("");

  if (!booking) return null;
  const isStart = booking.status === "confirmed";
  const locked = Boolean(booking.code_locked);

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        className="modal sec-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isStart ? "Verify driver arrival" : "Finish charging session"}
      >
        <button
          className="modal-close icon-button"
          aria-label="Close dialog"
          disabled={busy}
          onClick={onClose}
        >
          <X size={20} />
        </button>
        <span className="modal-icon">
          {isStart ? <KeyRound size={24} /> : <ShieldCheck size={24} />}
        </span>
        <div className="eyebrow">
          {isStart ? "SECURE ARRIVAL VERIFICATION" : "METERED SESSION COMPLETION"}
        </div>
        <h2>
          {isStart
            ? `Verify ${booking.driver_name}'s arrival`
            : `Finish session for ${booking.driver_name}`}
        </h2>
        <p>
          {isStart
            ? "Enter the driver's 6-digit arrival code before starting power delivery. Plaintext codes are never stored on the server."
            : "Record the closing meter reading in kWh to generate the session statement."}
        </p>

        {isStart && locked && (
          <div className="sec-banner sec-banner--amber" role="alert">
            <Lock size={17} />
            <div>
              <strong>Arrival code locked after excessive failed attempts</strong>
              <p>
                Regenerate a fresh 6-digit code to issue a new verification token
                to the driver.
              </p>
              <button
                type="button"
                className="button small"
                disabled={busy}
                onClick={() => onRegenerate(booking.id)}
              >
                <RefreshCw size={14} /> Regenerate arrival code
              </button>
            </div>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(booking, Number(reading), isStart ? code.trim() : undefined);
          }}
        >
          {isStart && (
            <label>
              6-digit driver arrival code
              <input
                required
                pattern="\d{6}"
                maxLength={6}
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6-digit code from driver"
                disabled={locked}
              />
              <small>
                Failed verification attempts: {booking.code_attempts || 0} / 5
              </small>
            </label>
          )}
          <label>
            {isStart
              ? "Opening charger meter reading (kWh)"
              : "Closing charger meter reading (kWh)"}
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={reading}
              onChange={(e) => setReading(e.target.value)}
              placeholder="e.g. 124.5"
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="sec-dialog-actions">
            {isStart && !locked && (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => onRegenerate(booking.id)}
              >
                <RefreshCw size={14} /> Regenerate code
              </button>
            )}
            <button
              className="button"
              disabled={busy || (isStart && locked)}
            >
              {busy
                ? "Verifying…"
                : isStart
                  ? "Verify code & start"
                  : "Complete session"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
