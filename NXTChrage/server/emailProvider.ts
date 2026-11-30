import { randomInt } from "node:crypto";

export type EmailVerificationDispatch = {
  providerId: string;
  providerName: string;
  isOfficialProductionProvider: boolean;
  code: string;
  notice: string;
};

export interface EmailVerificationProvider {
  id: string;
  displayName: string;
  isOfficialProductionProvider: boolean;
  issueVerificationCode(email: string): EmailVerificationDispatch;
}

class DemoEmailVerificationProvider implements EmailVerificationProvider {
  id = "nxtcharge_demo_email";
  displayName =
    "NXTCharge Demo Email Verification (Synthetic Preview — Configure SMTP/SES in production)";
  isOfficialProductionProvider = false;

  issueVerificationCode(_email: string): EmailVerificationDispatch {
    const code = String(randomInt(100000, 1000000));
    return {
      providerId: this.id,
      providerName: this.displayName,
      isOfficialProductionProvider: false,
      code,
      notice:
        "Demonstration verification code generated locally. Connect an authorized transactional email provider before production launch.",
    };
  }
}

const emailProvider = new DemoEmailVerificationProvider();

export function getEmailVerificationProvider(): EmailVerificationProvider {
  return emailProvider;
}
