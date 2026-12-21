import type { Appearance, StripeExpressCheckoutElementOptions } from "@stripe/stripe-js";

import type { DonationFrequency } from "../shared/settings";
import { DEFAULT_RETURN_PATH, DEFAULT_STRIPE_THEME, type StripeTheme } from "./config";

type ApplePayOption = NonNullable<StripeExpressCheckoutElementOptions["applePay"]>;

/**
 * Pieces of the payment step that don't need a browser: the look handed to Stripe's Elements, the
 * error messages, the Apple Pay details for monthly gifts and the receipt's billing details.
 */

export function stripeAppearance(overrides: Partial<StripeTheme> = {}): Appearance {
  const t = { ...DEFAULT_STRIPE_THEME, ...overrides };
  return {
    theme: "stripe",
    labels: "above",
    variables: {
      fontFamily: t.fontFamily,
      fontSizeBase: "16px",
      colorPrimary: t.primary,
      colorBackground: t.background,
      colorText: t.text,
      colorTextSecondary: t.mutedText,
      colorTextPlaceholder: t.mutedText,
      colorDanger: t.danger,
      borderRadius: t.borderRadius,
      spacingUnit: "4px",
      gridRowSpacing: "16px",
      focusBoxShadow: `0 0 0 3px ${t.primary}40`,
      focusOutline: "none",
    },
    rules: {
      ".Input": { border: `1px solid ${t.border}`, boxShadow: "none", padding: "14px 16px" },
      ".Input:focus": { border: `1px solid ${t.primary}` },
      ".Input--invalid": { border: `1px solid ${t.danger}` },
      ".Label": { fontWeight: "500", color: t.text },
      ".AccordionItem": { border: `1px solid ${t.border}`, boxShadow: "none" },
      ".AccordionItem--selected": { border: `1px solid ${t.primary}`, backgroundColor: t.selectedBackground },
      ".Tab": { border: `1px solid ${t.border}`, boxShadow: "none" },
      ".Tab--selected": { borderColor: t.primary, color: t.text },
      ".Error": { color: t.danger },
      ".Text": { color: t.text },
    },
  };
}

export const CONFIRM_FALLBACK = "Your payment didn't go through. Please check your details and try again.";

/**
 * Stripe's card and validation errors are written for the donor ("Your card was declined."), so they are
 * shown as they are, as Stripe recommends; any other error gets the generic message.
 */
export function confirmErrorMessage(error: { type?: string | null; message?: string | null } | null | undefined) {
  return isDonorFacingError(error) ? error.message.trim() : CONFIRM_FALLBACK;
}

/** True for Stripe's own donor-facing errors (a declined card, an incomplete field). Anything else is ours. */
export function isDonorFacingError(error: unknown): error is { type: string; message: string } {
  if (!error || typeof error !== "object") return false;
  const { type, message } = error as { type?: unknown; message?: unknown };
  return (type === "card_error" || type === "validation_error") && typeof message === "string" && message.trim() !== "";
}

/**
 * Apple Pay's recurring-payment request for a monthly gift: the wallet then shows it as a monthly charge
 * and issues a merchant token meant for recurring payments. One-time gifts send nothing extra.
 */
export function applePayOption(
  amountInCents: number,
  frequency: DonationFrequency,
  managementUrl: string,
  orgName: string,
): ApplePayOption {
  if (frequency !== "monthly") return {};
  return {
    recurringPaymentRequest: {
      paymentDescription: `Monthly donation to ${orgName}`,
      managementURL: managementUrl,
      regularBilling: {
        label: "Monthly donation",
        amount: amountInCents,
        recurringPaymentIntervalUnit: "month",
        recurringPaymentIntervalCount: 1,
      },
    },
  };
}

/** True when the Express Checkout Element has at least one wallet button to show. */
export function hasExpressMethods(available: Record<string, unknown> | undefined | null): boolean {
  return Boolean(available && Object.values(available).some(Boolean));
}

/**
 * The absolute URL Stripe returns the donor to: `path` on this site. Anything that isn't a plain same-site
 * path (`https://…`, `//host`, `javascript:`) falls back to the default thank-you page, so an embed can't
 * send donors off-site.
 */
export function returnUrl(origin: string, path: string): string {
  const safe = /^\/(?!\/)[^\s\\]*$/.test(path) ? path : DEFAULT_RETURN_PATH;
  return new URL(safe, origin).href;
}

export type DonorAddress = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  /** Two-letter country code. */
  country?: string | null;
};

/** What the page already knows about the donor (a signed-in user), so the form asks only for the rest. */
export type DonorProfile = {
  name: string | null;
  email: string | null;
  phone?: string | null;
  /** A complete billing address, ready for the receipt; null when there isn't one. */
  address: DonorAddress | null;
  /** Location on file when there's no complete address, to prefill the address field. */
  partialAddress?: DonorAddress | null;
};

/** Which donor fields the form can skip. */
export function knownDetails(donor: DonorProfile | null | undefined): { email: boolean; address: boolean } {
  return {
    email: Boolean(donor?.email),
    // The Address field also carries the name, so both are needed to skip it.
    address: Boolean(donor?.name && donor.address),
  };
}

type AddressValue = { name: string; address: DonorAddress };

/** The billing details the receipt is issued to: whatever the donor typed, otherwise what the profile holds. */
export function receiptDetails(donor: DonorProfile | null, typedEmail: string, typedAddress: AddressValue | null) {
  const address = typedAddress?.address ?? donor?.address ?? undefined;
  return {
    name: typedAddress?.name || donor?.name || undefined,
    email: typedEmail || donor?.email || undefined,
    address: address
      ? {
          line1: address.line1 ?? "",
          line2: address.line2 ?? undefined,
          city: address.city ?? "",
          state: address.state ?? "",
          postal_code: address.postal_code ?? "",
          country: address.country ?? "",
        }
      : undefined,
  };
}

/** "32 Regan Road, Brampton ON L7A 1B2" for the "Giving as" summary. */
export function addressLine(address: DonorAddress | null | undefined): string {
  if (!address) return "";
  const locality = [address.city, address.state, address.postal_code].filter(Boolean).join(" ");
  return [address.line1, address.line2, locality].filter(Boolean).join(", ");
}
