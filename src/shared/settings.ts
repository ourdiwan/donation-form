/**
 * The settings a donation form and its server share: who receives the gift, in which currency, and the
 * limits. Write them once per project (see `example/donation.config.ts`) and import the same object on
 * both sides, so the form and the server can't disagree. The server has the final say on every value.
 */
export type DonationFrequency = "one_time" | "monthly";
export type StripeMode = "test" | "live";
export type DonationCurrency = "cad" | "usd";

/** Stripe payment method types the form can offer. Apple Pay and Google Pay ride on `card`. */
export type DonationPaymentMethod = "card" | "link" | "acss_debit" | "us_bank_account";

export type DonationSettings = {
  /** The organization's name: Stripe descriptions, Apple Pay and Google Pay labels, "Monthly donation to …". */
  orgName: string;
  /** Where donors write with questions: shown in errors ("gifts over $20,000, contact …") and the form's note. */
  contactEmail: string;
  /** The currency every gift is taken in. The Stripe account must be able to accept it. */
  currency: DonationCurrency;
  /** Locale for formatting money ("en-CA", "en-US"). */
  locale: string;
  /** Smallest and largest gift, in cents. */
  minCents: number;
  maxCents: number;
  /**
   * Payment methods, in the order the payment field lists them. Defaults by currency: card, Canadian
   * pre-authorized debit and Link for CAD; card, US bank account (ACH) and Link for USD. A method the
   * Stripe account can't take makes checkout fail, so trim the list to what the account has turned on.
   */
  paymentMethods: readonly DonationPaymentMethod[];
  /** Stripe Product id that every monthly gift's price belongs to (created on first use). */
  monthlyProductId: string;
};

export type DonationSettingsInput = Pick<DonationSettings, "orgName" | "contactEmail"> &
  Partial<Omit<DonationSettings, "orgName" | "contactEmail">>;

export const DEFAULT_PAYMENT_METHODS: Record<DonationCurrency, readonly DonationPaymentMethod[]> = {
  cad: ["card", "acss_debit", "link"],
  usd: ["card", "us_bank_account", "link"],
};

const DEFAULT_LOCALE: Record<DonationCurrency, string> = { cad: "en-CA", usd: "en-US" };

/** Fills in the defaults: CAD, $5 to $20,000, the currency's payment methods. */
export function defineDonationSettings(input: DonationSettingsInput): DonationSettings {
  const currency = input.currency ?? "cad";
  return {
    ...input,
    currency,
    locale: input.locale ?? DEFAULT_LOCALE[currency],
    minCents: input.minCents ?? 500,
    maxCents: input.maxCents ?? 2_000_000,
    paymentMethods: input.paymentMethods ?? DEFAULT_PAYMENT_METHODS[currency],
    monthlyProductId: input.monthlyProductId ?? "monthly_donation",
  };
}

/** The bank debit method in the list, if any (`acss_debit` or `us_bank_account`). */
export function bankMethod(settings: Pick<DonationSettings, "paymentMethods">): DonationPaymentMethod | null {
  return settings.paymentMethods.find((m) => m === "acss_debit" || m === "us_bank_account") ?? null;
}

/** `pk_test_…` → test, `pk_live_…` → live; anything else means donations aren't set up. */
export function stripeModeFor(publishableKey: string | undefined | null): StripeMode | null {
  if (publishableKey?.startsWith("pk_test_")) return "test";
  if (publishableKey?.startsWith("pk_live_")) return "live";
  return null;
}

/** Stripe secret keys say their own mode; a key for the other mode is never used. */
export function keyMatchesMode(key: string, mode: StripeMode): boolean {
  return mode === "live" ? /^(sk|rk)_live_/.test(key) : /^(sk|rk)_test_/.test(key);
}
