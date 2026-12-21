import type { Stripe } from "@stripe/stripe-js";

import type { DonationFrequency, StripeMode } from "../shared/settings";
import { DEFAULT_ENDPOINT, stripeMode, type DonateFormConfig } from "./config";

/**
 * The form's link to the server (`createDonationHandler`) and to Stripe.js. Every call takes the project's
 * config, so a page can hold forms for different configs.
 */

/** An error whose message is safe to show to the donor. */
export class DonationError extends Error {}

export const UNREACHABLE_MESSAGE =
  "We couldn't reach our payment provider. Please check your connection and try again.";

export function notSetUpMessage(config: DonateFormConfig): string {
  return `Online donations aren't set up here yet. Please email ${config.settings.contactEmail} and we'll help you give.`;
}

function url(config: DonateFormConfig, route: string): string {
  return `${(config.endpoint ?? DEFAULT_ENDPOINT).replace(/\/$/, "")}/${route}`;
}

async function call<T>(input: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch {
    throw new DonationError(UNREACHABLE_MESSAGE);
  }
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new DonationError(body.error || UNREACHABLE_MESSAGE);
  return body;
}

export type CheckoutRequest = {
  amountInCents: number;
  frequency: DonationFrequency;
  mode: StripeMode;
  /** Passed to the server's `metadata` hook, which decides what (if anything) the gift carries. */
  metadata?: Record<string, string>;
};

/** Starts a gift and resolves to the PaymentIntent's client secret for the Payment Element. */
export async function startCheckout(config: DonateFormConfig, request: CheckoutRequest): Promise<string> {
  const { clientSecret } = await call<{ clientSecret: string }>(url(config, "checkout"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, currency: config.settings.currency }),
  });
  return clientSecret;
}

export type DonationStatus = {
  status: "complete" | "processing" | "failed" | "open" | null;
  paymentStatus: "paid" | "unpaid" | null;
  amountTotal: number | null;
  currency: string | null;
  email: string | null;
  firstName: string | null;
  frequency: DonationFrequency;
  testMode: boolean;
};

/** The gift Stripe sends back to the return page: `?payment_intent=…&payment_intent_client_secret=…`. */
export type ReturnedGift = { paymentIntent: string; clientSecret: string };

export function returnedGift(search: string): ReturnedGift | null {
  const params = new URLSearchParams(search);
  const paymentIntent = params.get("payment_intent");
  const clientSecret = params.get("payment_intent_client_secret");
  return paymentIntent && clientSecret ? { paymentIntent, clientSecret } : null;
}

export function fetchDonationStatus(config: DonateFormConfig, gift: ReturnedGift): Promise<DonationStatus> {
  const query =
    `?payment_intent=${encodeURIComponent(gift.paymentIntent)}` +
    `&client_secret=${encodeURIComponent(gift.clientSecret)}&mode=${stripeMode(config) ?? ""}`;
  return call<DonationStatus>(`${url(config, "status")}${query}`, { method: "GET" });
}

/**
 * Stripe.js, fetched on first use (never during server rendering) and shared by every checkout for the same
 * key. Loaded from js.stripe.com by `@stripe/stripe-js/pure`, as Stripe requires for PCI compliance.
 */
const stripePromises = new Map<string, Promise<Stripe>>();

export function loadStripeJs(publishableKey: string): Promise<Stripe> {
  let promise = stripePromises.get(publishableKey);
  if (!promise) {
    promise = import("@stripe/stripe-js/pure")
      .then(({ loadStripe }) => loadStripe(publishableKey))
      .then((stripe) => {
        if (!stripe) throw new DonationError(UNREACHABLE_MESSAGE);
        return stripe;
      })
      .catch((error: unknown) => {
        stripePromises.delete(publishableKey); // let the next attempt retry the download
        throw error instanceof DonationError ? error : new DonationError(UNREACHABLE_MESSAGE);
      });
    stripePromises.set(publishableKey, promise);
  }
  return promise;
}

/** Where the form failed, for the server's `onFailure` hook. */
export type FailureStage = "load" | "submit" | "confirm" | "express";

export type FailureReport = {
  stage: FailureStage;
  error: unknown;
  /** The PaymentIntent's client secret, when the gift had started; the server checks it with Stripe. */
  clientSecret?: string | null;
  amountInCents?: number;
  frequency?: DonationFrequency;
};

/** The parts of an error worth sending: Stripe's type and code, the error's name and message. */
export function describeFailure(error: unknown) {
  const e = (error && typeof error === "object" ? error : {}) as Record<string, unknown>;
  const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return {
    errorType: str(e.type),
    errorCode: str(e.code) ?? str(e.decline_code),
    errorName: error instanceof Error ? error.name : str(e.name),
    message: str(e.message) ?? (typeof error === "string" ? error : null),
  };
}

/** Tells the server about a failure the donor can't fix. Fire and forget; survives the page being left. */
export function reportDonationFailure(config: DonateFormConfig, report: FailureReport): void {
  const mode = stripeMode(config);
  if (!mode) return;
  void fetch(url(config, "failure"), {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stage: report.stage,
      mode,
      ...describeFailure(report.error),
      clientSecret: report.clientSecret ?? undefined,
      amountCents: report.amountInCents,
      frequency: report.frequency,
      page: window.location.pathname,
    }),
  }).catch(() => {
    // Reporting is best effort; the console already has the error.
  });
}

/** A message the donor can read for anything that went wrong before Stripe answered. */
export function donorMessage(error: unknown): string {
  return error instanceof DonationError ? error.message : UNREACHABLE_MESSAGE;
}
