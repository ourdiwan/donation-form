import type { CssFontSource } from "@stripe/stripe-js";
import type { ReactNode } from "react";

import { stripeModeFor, type DonationFrequency, type DonationSettings, type StripeMode } from "../shared/settings";

/**
 * The colours Stripe's own fields are drawn in. Stripe's Elements live in iframes and can't read the page's
 * CSS variables (nor oklch), so the brand is restated here in hex. Keep it in step with the HeroUI theme.
 */
export type StripeTheme = {
  primary: string;
  /** Field background. */
  background: string;
  text: string;
  mutedText: string;
  border: string;
  danger: string;
  /** Background of the selected payment method's row. */
  selectedBackground: string;
  fontFamily: string;
  /** Font stylesheets Stripe should load into its iframes (e.g. a Google Fonts URL). */
  fonts?: CssFontSource[];
  borderRadius: string;
};

export type DonateFormCopy = {
  /** The note under "Continue to payment": who receives the gift, receipts, how to reach you. */
  amountNote?: ReactNode;
  /** The note under the payment step. */
  paymentNote?: ReactNode;
  giveOnce?: string;
  giveMonthly?: string;
};

/** Everything a project's donate form needs, written once (see `example/donation.config.ts`). */
export type DonateFormConfig = {
  settings: DonationSettings;
  /** `pk_test_…` or `pk_live_…`. Missing or anything else: the form says donations aren't set up. */
  publishableKey: string | undefined | null;
  /** Where `createDonationHandler` is mounted. Default `/api/donate`. */
  endpoint?: string;
  /** Preset amounts in cents per cadence. Default: monthly $15, $35, $75, $150; once $20, $50, $200, $1,000. */
  presets?: Record<DonationFrequency, readonly number[]>;
  /** The preset marked "Suggested" and selected first, per cadence (null for none). Default $35 monthly, $50 once. */
  suggested?: Record<DonationFrequency, number | null>;
  /** Cadence the form opens on. Default monthly. */
  defaultFrequency?: DonationFrequency;
  /** Same-site path Stripe returns to after payment. Default `/donate/thank-you`. */
  returnPath?: string;
  stripeTheme?: Partial<StripeTheme>;
  copy?: DonateFormCopy;
  /** Analytics: called with "Donation Checkout Started" and its properties. */
  onEvent?: (name: string, properties: Record<string, unknown>) => void;
};

export const DEFAULT_PRESETS: Record<DonationFrequency, readonly number[]> = {
  monthly: [1500, 3500, 7500, 15000],
  one_time: [2000, 5000, 20000, 100000],
};
export const DEFAULT_SUGGESTED: Record<DonationFrequency, number | null> = { monthly: 3500, one_time: 5000 };
export const DEFAULT_RETURN_PATH = "/donate/thank-you";
export const DEFAULT_ENDPOINT = "/api/donate";

/** Our Diwan's palette, the starting point; override any of it with `stripeTheme`. */
export const DEFAULT_STRIPE_THEME: StripeTheme = {
  primary: "#c27834",
  background: "#ffffff",
  text: "#2e3164",
  mutedText: "#605449",
  border: "#d8d0c1",
  danger: "#b42318",
  selectedBackground: "#fbf7ef",
  fontFamily: "ui-sans-serif, system-ui, sans-serif",
  borderRadius: "12px",
};

export function stripeMode(config: DonateFormConfig): StripeMode | null {
  return stripeModeFor(config.publishableKey);
}
