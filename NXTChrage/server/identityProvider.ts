import { randomUUID } from "node:crypto";
import { AppError, looksLikeRealAadhaar } from "./domain.ts";

export type GovIdOption =
  | "demo_aadhaar"
  | "demo_dl"
  | "demo_passport"
  | "demo_voter_id"
  | "manual_gov_id";

export type VerificationStatus =
  | "not_verified"
  | "pending_verification"
  | "verified"
  | "rejected"
  | "action_required";

export interface IdentityVerificationSubmission {
  userId: string;
  fullName: string;
  govIdType: GovIdOption;
  demoReferenceInput: string;
  consentAccepted: boolean;
}

export interface IdentityVerificationResult {
  status: VerificationStatus;
  providerId: string;
  providerName: string;
  providerReference: string;
  govIdMasked: string;
  isDemo: boolean;
  statusReason: string;
}

export interface IdentityVerificationProvider {
  readonly id: string;
  readonly displayName: string;
  readonly isOfficialProductionProvider: boolean;
  submitVerification(
    input: IdentityVerificationSubmission,
  ): Promise<IdentityVerificationResult>;
}

/**
 * Ideathon demonstration provider using synthetic test references only.
 * Explicitly blocks 12-digit real Aadhaar numbers and never contacts UIDAI
 * or performs biometric authentication. Replace via registry in production.
 */
export class DemoSyntheticIdentityProvider
  implements IdentityVerificationProvider
{
  readonly id = "nxtcharge_demo_kyc";
  readonly displayName =
    "NXTCharge Demo KYC (Synthetic Ideathon Verification — Not Official Aadhaar Auth)";
  readonly isOfficialProductionProvider = false;

  async submitVerification(
    input: IdentityVerificationSubmission,
  ): Promise<IdentityVerificationResult> {
    if (!input.consentAccepted) {
      throw new AppError(
        400,
        "You must confirm consent before submitting identity verification.",
      );
    }

    const cleaned = input.demoReferenceInput.trim().toUpperCase();
    if (looksLikeRealAadhaar(cleaned)) {
      throw new AppError(
        400,
        "Privacy guard: Do not enter real 12-digit Aadhaar numbers in demo mode. Use a synthetic test token (for example DEMO-1001).",
      );
    }

    if (cleaned.length < 4 || cleaned.length > 32) {
      throw new AppError(
        400,
        "Provide a synthetic test reference between 4 and 32 characters (for example DEMO-1001).",
      );
    }

    const last4 = cleaned.slice(-4);
    const providerReference = `DEMO-KYC-${randomUUID().slice(0, 8).toUpperCase()}`;

    // Allow deterministic test triggers for all verification states in demo mode
    if (cleaned.includes("REJECT")) {
      return {
        status: "rejected",
        providerId: this.id,
        providerName: this.displayName,
        providerReference,
        govIdMasked: `DEMO-****${last4}`,
        isDemo: true,
        statusReason:
          "Demo verification declined: synthetic document did not match account details.",
      };
    }

    if (cleaned.includes("ACTION")) {
      return {
        status: "action_required",
        providerId: this.id,
        providerName: this.displayName,
        providerReference,
        govIdMasked: `DEMO-****${last4}`,
        isDemo: true,
        statusReason:
          "Action required: please resubmit a clearer synthetic reference for review.",
      };
    }

    if (input.govIdType === "manual_gov_id" || cleaned.includes("PENDING")) {
      return {
        status: "pending_verification",
        providerId: this.id,
        providerName: this.displayName,
        providerReference,
        govIdMasked: `DEMO-****${last4}`,
        isDemo: true,
        statusReason:
          "Queued for administrator review (demo manual government ID review workflow).",
      };
    }

    const label =
      input.govIdType === "demo_aadhaar"
        ? "Demo Aadhaar (Synthetic Test)"
        : input.govIdType === "demo_dl"
          ? "Demo Driving Licence (Synthetic Test)"
          : input.govIdType === "demo_passport"
            ? "Demo Passport (Synthetic Test)"
            : "Demo Voter ID (Synthetic Test)";

    return {
      status: "verified",
      providerId: this.id,
      providerName: this.displayName,
      providerReference,
      govIdMasked: `${label} · ****${last4}`,
      isDemo: true,
      statusReason:
        "Verified via NXTCharge Demo Synthetic KYC provider (for ideathon demonstration only).",
    };
  }
}

export function getIdentityVerificationProvider(): IdentityVerificationProvider {
  // Extensible hook: inspect process.env.IDENTITY_PROVIDER in production to load an authorized KYC SDK adapter.
  return new DemoSyntheticIdentityProvider();
}
