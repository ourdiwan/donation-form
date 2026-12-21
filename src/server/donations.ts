// Donation rules for the server: checking a checkout request, the Stripe parameters for a gift, the webhook
// signature, and turning Stripe objects into plain records for the host's hooks. Pure (no Stripe SDK, no
// runtime globals beyond Web Crypto), so it runs under vitest.
//
// Ported from Our Diwan's supabase/functions/_shared/donations.ts. Gifts are PaymentIntents (one-time) and
// Subscriptions (monthly) confirmed by the form's Payment Element.

import type {
  DonationCurrency,
  DonationFrequency,
  DonationPaymentMethod,
  DonationSettings,
  StripeMode,
} from "../shared/settings";
import { amountProblem } from "../shared/money";

// ---------------------------------------------------------------------------------------------
// Starting a checkout

export type DonationRequest = {
  amountInCents: number;
  frequency: DonationFrequency;
  mode: StripeMode;
  currency: DonationCurrency;
  /**
   * Whatever the page sent as `metadata` (strings only, a few short keys). Nothing reaches Stripe unless
   * the host's `metadata` hook returns it: the browser is never trusted with what a gift is credited to.
   */
  clientMetadata: Record<string, string>;
};

const MAX_CLIENT_METADATA_KEYS = 10;
const METADATA_KEY = /^[a-z0-9_]{1,40}$/i;

export function parseDonationRequest(body: unknown, settings: DonationSettings): DonationRequest | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const amount = b.amountInCents;
  if (typeof amount !== "number") return { error: "Choose an amount to give." };
  const problem = amountProblem(amount, settings);
  if (problem) return { error: problem };
  if (b.frequency !== "one_time" && b.frequency !== "monthly") return { error: "Choose a one-time or monthly gift." };
  if (b.mode !== "test" && b.mode !== "live") return { error: "Donations are not available here." };
  // The page and the server read the same settings; a mismatch is a setup mistake, never the donor's.
  if (b.currency !== settings.currency) return { error: "Donations are not available here." };

  const clientMetadata: Record<string, string> = {};
  if (b.metadata && typeof b.metadata === "object" && !Array.isArray(b.metadata)) {
    for (const [key, value] of Object.entries(b.metadata as Record<string, unknown>).slice(
      0,
      MAX_CLIENT_METADATA_KEYS,
    )) {
      if (METADATA_KEY.test(key) && typeof value === "string" && value.length <= 200) clientMetadata[key] = value;
    }
  }
  return { amountInCents: amount, frequency: b.frequency, mode: b.mode, currency: settings.currency, clientMetadata };
}

/** Keys the form's own records depend on; a host's metadata can't overwrite them. */
const RESERVED_METADATA = new Set(["purpose", "frequency", "subscription_id"]);

/**
 * The metadata every donation object carries: `purpose: donation` (how the webhook and status read tell a
 * gift from anything else on the account), the frequency, and whatever the host's hook added.
 */
export function donationMetadata(
  request: Pick<DonationRequest, "frequency">,
  extra: Record<string, string> = {},
): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [key, value] of Object.entries(extra)) if (!RESERVED_METADATA.has(key)) metadata[key] = value;
  return { ...metadata, purpose: "donation", frequency: request.frequency };
}

export const donationLabel = (frequency: DonationFrequency, orgName: string) =>
  frequency === "monthly" ? `Monthly donation to ${orgName}` : `Donation to ${orgName}`;

/**
 * Options for the bank debit methods. Canadian PAD (`acss_debit`) needs a mandate: a sporadic one for a
 * single gift; for a subscription Stripe sets up the recurring mandate itself. US bank accounts verify
 * instantly through Financial Connections, with microdeposits as the fallback.
 */
export function paymentMethodOptions(methods: readonly DonationPaymentMethod[], frequency: DonationFrequency) {
  const options: Record<string, unknown> = {};
  if (methods.includes("acss_debit")) {
    options.acss_debit =
      frequency === "monthly"
        ? { verification_method: "automatic", mandate_options: { transaction_type: "personal" } }
        : {
            verification_method: "automatic",
            mandate_options: { payment_schedule: "sporadic", transaction_type: "personal" },
          };
  }
  if (methods.includes("us_bank_account")) options.us_bank_account = { verification_method: "automatic" };
  return options;
}

/**
 * PaymentIntent parameters for a one-time gift. The method list is explicit rather than the Dashboard's
 * dynamic set, so a method that suits shopping but not giving (Klarna, Afterpay) never appears.
 */
export function paymentIntentParams(
  request: DonationRequest,
  settings: DonationSettings,
  extra: Record<string, string> = {},
) {
  return {
    amount: request.amountInCents,
    currency: settings.currency,
    payment_method_types: [...settings.paymentMethods],
    payment_method_options: paymentMethodOptions(settings.paymentMethods, "one_time"),
    description: donationLabel("one_time", settings.orgName),
    metadata: donationMetadata(request, extra),
  };
}

/**
 * Subscription parameters for a monthly gift. `default_incomplete` leaves the first invoice's PaymentIntent
 * for the page to confirm with the Payment Element; Stripe then charges the saved method every month.
 */
export function subscriptionParams(
  request: DonationRequest,
  settings: DonationSettings,
  customerId: string,
  extra: Record<string, string> = {},
) {
  return {
    customer: customerId,
    items: [
      {
        price_data: {
          currency: settings.currency,
          unit_amount: request.amountInCents,
          product: settings.monthlyProductId,
          recurring: { interval: "month" },
        },
      },
    ],
    description: donationLabel("monthly", settings.orgName),
    metadata: donationMetadata(request, extra),
    payment_behavior: "default_incomplete",
    payment_settings: {
      payment_method_types: [...settings.paymentMethods],
      payment_method_options: paymentMethodOptions(settings.paymentMethods, "monthly"),
      save_default_payment_method: "on_subscription",
    },
    expand: ["latest_invoice.confirmation_secret"],
  };
}

/** `pi_123_secret_abc` → `pi_123`; null for anything that isn't a PaymentIntent client secret. */
export function paymentIntentIdFromSecret(clientSecret: string | null | undefined): string | null {
  const match = /^(pi_[A-Za-z0-9]+)_secret_[A-Za-z0-9]+$/.exec(clientSecret ?? "");
  return match ? match[1] : null;
}

/** PaymentIntent ids have no mode marker, so the page says which mode it ran in. */
export function isPaymentIntentId(value: string): boolean {
  return /^pi_[A-Za-z0-9]{8,200}$/.test(value);
}

// ---------------------------------------------------------------------------------------------
// Failure reports from the browser

export const FAILURE_STAGES = ["load", "submit", "confirm", "express"] as const;
export type FailureStage = (typeof FAILURE_STAGES)[number] | "checkout";

/** A failure the donor can't fix, as the host's `onFailure` hook receives it. */
export type FailureRecord = {
  source: "browser" | "server";
  stage: FailureStage;
  mode: StripeMode;
  errorType: string | null;
  errorCode: string | null;
  errorName: string | null;
  message: string | null;
  /** Only set when Stripe confirmed the caller holds the PaymentIntent's secret. */
  paymentIntent: string | null;
  amountCents: number | null;
  frequency: DonationFrequency | null;
  page: string | null;
  userAgent: string | null;
};

export type FailureReport = Omit<FailureRecord, "source" | "paymentIntent" | "userAgent"> & {
  stage: (typeof FAILURE_STAGES)[number];
  clientSecret: string | null;
};

const short = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

export function parseFailureReport(body: unknown): FailureReport | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const stage = FAILURE_STAGES.find((s) => s === b.stage);
  if (!stage) return { error: "Invalid report." };
  if (b.mode !== "test" && b.mode !== "live") return { error: "Invalid report." };
  const amount = typeof b.amountCents === "number" && Number.isInteger(b.amountCents) ? b.amountCents : null;
  return {
    stage,
    mode: b.mode,
    errorType: short(b.errorType, 100),
    errorCode: short(b.errorCode, 100),
    errorName: short(b.errorName, 100),
    message: short(b.message, 500),
    clientSecret: short(b.clientSecret, 300),
    amountCents: amount,
    frequency: b.frequency === "monthly" || b.frequency === "one_time" ? b.frequency : null,
    page: short(b.page, 300),
  };
}

// ---------------------------------------------------------------------------------------------
// Webhook signature (Stripe-Signature: t=<unix>,v1=<hex hmac>[,v1=…])

async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return Array.from(signature, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signStripePayload(secret: string, timestamp: number, rawBody: string): Promise<string> {
  return `t=${timestamp},v1=${await hmacHex(secret, `${timestamp}.${rawBody}`)}`;
}

/**
 * Returns the mode whose signing secret produced `header` for `rawBody`, or null. Test and live webhook
 * endpoints have different secrets, so the matching secret also tells the mode.
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secrets: { mode: StripeMode; secret: string }[],
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300,
): Promise<StripeMode | null> {
  if (!header) return null;
  let timestamp: string | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") timestamp = value;
    if (key === "v1" && value) signatures.push(value.toLowerCase());
  }
  if (!timestamp || !/^\d{9,11}$/.test(timestamp) || signatures.length === 0) return null;
  if (Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return null;
  for (const { mode, secret } of secrets) {
    const expected = await hmacHex(secret, `${timestamp}.${rawBody}`);
    if (signatures.some((signature) => safeEqual(signature, expected))) return mode;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Records for the host's hooks

type StripeRef = string | { id?: string } | null | undefined;
const refId = (value: StripeRef): string | null => (typeof value === "string" ? value : (value?.id ?? null));

export type StripeAddress = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
};

export type DonationStatus = "pending" | "paid" | "failed";

/** A gift, as the `onDonation` hook receives it. */
export type RecordedDonation = {
  /** The gift's stable key: the PaymentIntent for a one-time gift, the Subscription for a monthly one. */
  key: string;
  livemode: boolean;
  email: string | null;
  name: string | null;
  amountCents: number;
  currency: string;
  frequency: DonationFrequency;
  status: DonationStatus;
  customerId: string | null;
  subscriptionId: string | null;
  paymentIntentId: string;
  address: StripeAddress | null;
  createdAt: string;
  /** Everything on the PaymentIntent's metadata, the host's own keys included. */
  metadata: Record<string, string>;
};

/** The parts of a PaymentIntent (with `latest_charge` expanded) the webhook and status read use. */
export type PaymentIntentLike = {
  id: string;
  livemode?: boolean;
  created?: number;
  amount?: number | null;
  currency?: string | null;
  status?: string | null;
  receipt_email?: string | null;
  metadata?: Record<string, string> | null;
  customer?: StripeRef;
  latest_charge?:
    | string
    | {
        id?: string;
        billing_details?: { email?: string | null; name?: string | null; address?: StripeAddress | null } | null;
      }
    | null;
};

/** succeeded → paid, processing (bank debit settling) → pending; anything else isn't a gift yet. */
export function statusFromPaymentIntent(status: string | null | undefined): "paid" | "pending" | null {
  if (status === "succeeded") return "paid";
  if (status === "processing") return "pending";
  return null;
}

function billingDetails(intent: PaymentIntentLike) {
  const charge = intent.latest_charge && typeof intent.latest_charge === "object" ? intent.latest_charge : null;
  return charge?.billing_details ?? {};
}

/** A gift from its PaymentIntent, or null for PaymentIntents that are not donations (renewals, anything else). */
export function donationFromPaymentIntent(intent: PaymentIntentLike, status: DonationStatus): RecordedDonation | null {
  const metadata = intent.metadata ?? {};
  if (metadata.purpose !== "donation") return null;
  const details = billingDetails(intent);
  const subscriptionId = metadata.subscription_id || null;
  return {
    key: subscriptionId ?? intent.id,
    livemode: intent.livemode === true,
    email: details.email?.trim().toLowerCase() || null,
    name: details.name?.trim() || null,
    amountCents: intent.amount ?? 0,
    currency: (intent.currency ?? "").toLowerCase(),
    frequency: metadata.frequency === "monthly" ? "monthly" : "one_time",
    status,
    customerId: refId(intent.customer),
    subscriptionId,
    paymentIntentId: intent.id,
    address: details.address ?? null,
    createdAt: new Date((intent.created ?? Math.floor(Date.now() / 1000)) * 1000).toISOString(),
    metadata: { ...metadata },
  };
}

/** What the thank-you page shows for a gift. */
export type DonationStatusView = {
  status: "complete" | "processing" | "failed" | "open" | null;
  paymentStatus: "paid" | "unpaid" | null;
  amountTotal: number | null;
  currency: string | null;
  email: string | null;
  firstName: string | null;
  frequency: DonationFrequency;
  testMode: boolean;
};

export function statusViewFromPaymentIntent(intent: PaymentIntentLike): DonationStatusView {
  const details = billingDetails(intent);
  const state = intent.status ?? "";
  return {
    status:
      state === "succeeded"
        ? "complete"
        : state === "processing"
          ? "processing"
          : state === "requires_payment_method" || state === "canceled"
            ? "failed"
            : "open",
    paymentStatus: state === "succeeded" ? "paid" : "unpaid",
    amountTotal: intent.amount ?? null,
    currency: intent.currency ?? null,
    email: details.email ?? null,
    firstName: details.name?.trim().split(/\s+/)[0] || null,
    frequency: intent.metadata?.frequency === "monthly" ? "monthly" : "one_time",
    testMode: intent.livemode !== true,
  };
}

// Monthly gifts after the first payment ------------------------------------------------------

/** The parts of a Stripe Invoice a renewal needs (API 2025+ puts the subscription under `parent`). */
export type InvoiceLike = {
  id: string;
  number?: string | null;
  livemode?: boolean;
  billing_reason?: string | null;
  amount_paid?: number | null;
  amount_due?: number | null;
  attempt_count?: number | null;
  next_payment_attempt?: number | null;
  currency?: string | null;
  created?: number | null;
  status_transitions?: { paid_at?: number | null } | null;
  subscription?: StripeRef;
  parent?: { subscription_details?: { subscription?: StripeRef } | null } | null;
};

export type RecordedCharge = {
  invoiceId: string;
  invoiceNumber: string | null;
  subscriptionId: string;
  amountCents: number;
  currency: string;
  paidAt: string;
  livemode: boolean;
};

const invoiceSubscription = (invoice: InvoiceLike) =>
  refId(invoice.parent?.subscription_details?.subscription) ?? refId(invoice.subscription);

/**
 * A monthly gift's renewal: a paid invoice for a later billing period. The first invoice
 * ("subscription_create") is the gift itself, reported from its PaymentIntent. Whether the subscription is
 * a donation is for the host to decide (it holds the gift under `subscriptionId`).
 */
export function renewalFromInvoice(invoice: InvoiceLike): RecordedCharge | null {
  if (invoice.billing_reason !== "subscription_cycle") return null;
  const subscriptionId = invoiceSubscription(invoice);
  if (!subscriptionId || !invoice.amount_paid) return null;
  const paidAt = invoice.status_transitions?.paid_at ?? invoice.created ?? Math.floor(Date.now() / 1000);
  return {
    invoiceId: invoice.id,
    invoiceNumber: invoice.number ?? null,
    subscriptionId,
    amountCents: invoice.amount_paid,
    currency: (invoice.currency ?? "").toLowerCase(),
    paidAt: new Date(paidAt * 1000).toISOString(),
    livemode: invoice.livemode === true,
  };
}

export type FailedRenewal = {
  invoiceId: string;
  subscriptionId: string;
  amountCents: number;
  /** Stripe's count of tries at this invoice, this one included. */
  attempt: number;
  /** When Stripe will try again (ISO); null when it won't, which makes the failure final. */
  nextAttemptAt: string | null;
  livemode: boolean;
};

/** A renewal Stripe could not take, or null for anything else (a first payment failing is the form's). */
export function failedRenewalFromInvoice(invoice: InvoiceLike): FailedRenewal | null {
  if (invoice.billing_reason !== "subscription_cycle") return null;
  const subscriptionId = invoiceSubscription(invoice);
  if (!subscriptionId) return null;
  const next = invoice.next_payment_attempt;
  return {
    invoiceId: invoice.id,
    subscriptionId,
    amountCents: invoice.amount_due ?? 0,
    attempt: Math.max(1, Math.trunc(invoice.attempt_count ?? 1)),
    nextAttemptAt: typeof next === "number" && next > 0 ? new Date(next * 1000).toISOString() : null,
    livemode: invoice.livemode === true,
  };
}

export type SubscriptionLike = {
  id: string;
  livemode?: boolean;
  status?: string | null;
  metadata?: Record<string, string> | null;
  cancel_at_period_end?: boolean | null;
  cancel_at?: number | null;
  canceled_at?: number | null;
  ended_at?: number | null;
  current_period_end?: number | null;
  items?: {
    data?: { current_period_end?: number | null; price?: { unit_amount?: number | null; currency?: string | null } }[];
  };
};

export type SubscriptionChange = {
  subscriptionId: string;
  kind: "cancelled" | "cancel_scheduled" | "resumed" | "amount_changed";
  amountCents: number | null;
  previousAmountCents: number | null;
  currency: string;
  /** When the change takes effect (ISO), if Stripe says. */
  effectiveAt: string | null;
  livemode: boolean;
  metadata: Record<string, string>;
};

/** What changed about a monthly gift, or null for a change nobody needs to hear about. */
export function subscriptionChange(
  subscription: SubscriptionLike,
  previous: Record<string, unknown> | null | undefined,
  event: "updated" | "deleted",
): SubscriptionChange | null {
  if (subscription.metadata?.purpose !== "donation") return null;
  const item = subscription.items?.data?.[0];
  const amountCents = item?.price?.unit_amount ?? null;
  const currency = (item?.price?.currency ?? "").toLowerCase();
  const previousItems = (previous?.items as SubscriptionLike["items"]) ?? undefined;
  const previousAmountCents = previousItems?.data?.[0]?.price?.unit_amount ?? null;

  const cancelled = event === "deleted" || subscription.status === "canceled";
  const cancelScheduled =
    event === "updated" &&
    !cancelled &&
    ((subscription.cancel_at_period_end === true && previous?.cancel_at_period_end === false) ||
      (typeof subscription.cancel_at === "number" &&
        subscription.cancel_at > 0 &&
        previous != null &&
        "cancel_at" in previous &&
        !previous.cancel_at));
  const resumed =
    event === "updated" &&
    !cancelled &&
    subscription.cancel_at_period_end !== true &&
    !subscription.cancel_at &&
    (previous?.cancel_at_period_end === true || (typeof previous?.cancel_at === "number" && previous.cancel_at > 0));
  const amountChanged = event === "updated" && previousAmountCents !== null && previousAmountCents !== amountCents;
  if (!cancelled && !cancelScheduled && !resumed && !amountChanged) return null;

  const kind = cancelled ? "cancelled" : cancelScheduled ? "cancel_scheduled" : resumed ? "resumed" : "amount_changed";
  const effective = cancelled
    ? (subscription.canceled_at ?? subscription.ended_at ?? null)
    : kind === "cancel_scheduled"
      ? (subscription.cancel_at ?? item?.current_period_end ?? subscription.current_period_end ?? null)
      : (item?.current_period_end ?? subscription.current_period_end ?? null);
  return {
    subscriptionId: subscription.id,
    kind,
    amountCents,
    previousAmountCents,
    currency,
    effectiveAt: effective ? new Date(effective * 1000).toISOString() : null,
    livemode: subscription.livemode === true,
    metadata: { ...(subscription.metadata ?? {}) },
  };
}
