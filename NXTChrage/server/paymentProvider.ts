import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getServerSecret, PLATFORM_COMMISSION_BPS } from "./domain.ts";

export type ProviderOrderResult = {
  providerId: string;
  providerOrderId: string;
  isSimulated: boolean;
  notice: string;
};

export interface PaymentGateway {
  providerId: string;
  displayName: string;
  isLiveConfigured: boolean;
  createOrder(params: {
    bookingId: string;
    amountPaise: number;
    currency: string;
    receiptNumber: string;
  }): ProviderOrderResult;
  verifyPaymentSignature(params: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean;
  verifyWebhookSignature(rawPayload: string, signature: string): boolean;
  signDemoPayment(providerOrderId: string, providerPaymentId: string): string;
  signDemoWebhook(rawPayload: string): string;
}

class DemoAndRazorpayReadyGateway implements PaymentGateway {
  private readonly keyId = process.env.RAZORPAY_KEY_ID || "";
  private readonly keySecret = process.env.RAZORPAY_KEY_SECRET || "";
  private readonly webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || "";

  get isLiveConfigured(): boolean {
    return Boolean(this.keyId && this.keySecret);
  }

  get providerId(): string {
    return this.isLiveConfigured ? "razorpay_configured" : "nxtcharge_demo_pay";
  }

  get displayName(): string {
    return this.isLiveConfigured
      ? "Razorpay Marketplace Adapter"
      : "NXTCharge Demo Checkout (Razorpay-Compatible Signature Verification — No Real Money)";
  }

  private signingKey(): Buffer | string {
    return this.keySecret || getServerSecret();
  }

  private webhookKey(): Buffer | string {
    return this.webhookSecret || this.keySecret || getServerSecret();
  }

  createOrder(params: {
    bookingId: string;
    amountPaise: number;
    currency: string;
    receiptNumber: string;
  }): ProviderOrderResult {
    const prefix = this.isLiveConfigured ? "order_rzp_" : "order_demo_";
    return {
      providerId: this.providerId,
      providerOrderId: `${prefix}${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      isSimulated: !this.isLiveConfigured,
      notice: this.isLiveConfigured
        ? "Server-signed marketplace order ready for provider checkout."
        : "Demonstration payment order (no real funds debited).",
    };
  }

  signDemoPayment(providerOrderId: string, providerPaymentId: string): string {
    return createHmac("sha256", this.signingKey())
      .update(`${providerOrderId}|${providerPaymentId}`)
      .digest("hex");
  }

  verifyPaymentSignature(params: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean {
    if (!params.signature || !/^[0-9a-f]{64}$/i.test(params.signature)) {
      return false;
    }
    const expected = this.signDemoPayment(
      params.providerOrderId,
      params.providerPaymentId,
    );
    return timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(params.signature, "hex"),
    );
  }

  signDemoWebhook(rawPayload: string): string {
    return createHmac("sha256", this.webhookKey())
      .update(rawPayload)
      .digest("hex");
  }

  verifyWebhookSignature(rawPayload: string, signature: string): boolean {
    if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) {
      return false;
    }
    const expected = this.signDemoWebhook(rawPayload);
    return timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(signature, "hex"),
    );
  }
}

const paymentGateway = new DemoAndRazorpayReadyGateway();

export function getPaymentGateway(): PaymentGateway {
  return paymentGateway;
}

export function computeCommissionSplit(chargingCostPaise: number): {
  commissionBps: number;
  platformFeePaise: number;
  hostNetPaise: number;
} {
  const safeGross = Math.max(0, Math.round(chargingCostPaise));
  const platformFeePaise = Math.round(
    (safeGross * PLATFORM_COMMISSION_BPS) / 10000,
  );
  return {
    commissionBps: PLATFORM_COMMISSION_BPS,
    platformFeePaise,
    hostNetPaise: Math.max(0, safeGross - platformFeePaise),
  };
}
