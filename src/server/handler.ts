// The donation server: one handler a Cloudflare Worker (or any runtime with Web-standard Request and
// Response) mounts under a base path, `/api/donate` by default.
//
//   POST {base}/checkout  {amountInCents, frequency, mode, currency, metadata?} → {clientSecret}
//        One-time: a PaymentIntent. Monthly: a Customer and a `default_incomplete` Subscription whose first
//        invoice's PaymentIntent the page confirms. Either way the page gets a PaymentIntent client secret.
//   GET  {base}/status?payment_intent=pi_…&client_secret=…&mode=test|live → DonationStatusView
//        (the client secret Stripe appends to the return URL proves the caller made the payment).
//   POST {base}/failure   a failure the donor can't fix, reported by the form → 202; passed to `onFailure`.
//   POST {base}/webhook   Stripe events (signature checked; the matching secret decides the mode).
//
// Ported from Our Diwan's donation-checkout and stripe-webhook edge functions, without the parts that belong
// to Our Diwan's database: those are now hooks.
import Stripe from "stripe";

import type { DonationSettings, StripeMode } from "../shared/settings";
import { keyMatchesMode } from "../shared/settings";
import {
  donationFromPaymentIntent,
  donationLabel,
  failedRenewalFromInvoice,
  isPaymentIntentId,
  parseDonationRequest,
  parseFailureReport,
  paymentIntentIdFromSecret,
  paymentIntentParams,
  renewalFromInvoice,
  statusFromPaymentIntent,
  statusViewFromPaymentIntent,
  subscriptionChange,
  subscriptionParams,
  verifyStripeSignature,
  type DonationRequest,
  type FailedRenewal,
  type FailureRecord,
  type InvoiceLike,
  type PaymentIntentLike,
  type RecordedCharge,
  type RecordedDonation,
  type SubscriptionChange,
  type SubscriptionLike,
} from "./donations";

export const STRIPE_API_VERSION = "2026-03-25.dahlia";

export type DonationEvent =
  | { type: "donation.paid" | "donation.pending" | "donation.failed"; eventId: string; donation: RecordedDonation }
  | { type: "renewal.paid"; eventId: string; charge: RecordedCharge }
  | { type: "renewal.failed"; eventId: string; failure: FailedRenewal }
  | { type: "subscription.changed"; eventId: string; change: SubscriptionChange };

export type HookContext = { stripe: Stripe; mode: StripeMode; request: Request };

/**
 * Where a project plugs in its own records and messages. Every hook is optional and may be async. Webhook
 * hooks may run more than once for the same Stripe event (Stripe retries): key your writes on `eventId`, or
 * on the gift's `key` / invoice id. A webhook hook that throws answers 500, so Stripe retries the event.
 */
export type DonationHooks = {
  /**
   * The metadata a new gift carries, beyond `purpose` and `frequency`: e.g. a fundraiser id, after checking
   * the page's `request.clientMetadata`. Return `{ error }` to refuse the gift with a donor-readable message.
   */
  metadata?: (
    request: DonationRequest,
    context: HookContext,
  ) =>
    | Record<string, string>
    | { error: string }
    | undefined
    | Promise<Record<string, string> | { error: string } | undefined>;
  /** A gift has started (the donor is on the payment step). `ref` is the PaymentIntent or Subscription id. */
  onCheckoutStarted?: (
    started: { request: DonationRequest; ref: string },
    context: HookContext,
  ) => void | Promise<void>;
  /** A gift paid, is pending (bank debit settling) or failed; a renewal paid or failed; a monthly gift changed. */
  onDonation?: (event: DonationEvent, context: HookContext) => void | Promise<void>;
  /** Any verified Stripe event, after `onDonation`, for anything the handler doesn't cover. */
  onStripeEvent?: (event: Stripe.Event, context: HookContext) => void | Promise<void>;
  /** A failure the donor can't fix (from the form, or a checkout Stripe refused). Defaults to console.error. */
  onFailure?: (
    failure: FailureRecord,
    context: Omit<HookContext, "stripe"> & { stripe: Stripe | null },
  ) => void | Promise<void>;
};

export type DonationSecrets = {
  testSecretKey?: string;
  liveSecretKey?: string;
  testWebhookSecret?: string;
  liveWebhookSecret?: string;
};

export type DonationHandlerOptions = {
  settings: DonationSettings;
  /** Stripe keys, from the Worker's secrets. Either mode may be left out; that mode is then off. */
  secrets: DonationSecrets;
  /** Where the routes live. Default `/api/donate`. */
  basePath?: string;
  /**
   * Origins that may start test-mode gifts and read statuses: previews and local dev. Default: only the
   * request's own origin (the page and the API on one Worker).
   */
  allowedOrigins?: readonly string[];
  /** Origins that may start live (real money) gifts. Default: `allowedOrigins`, else the request's own origin. */
  liveOrigins?: readonly string[];
  /**
   * Set `receipt_email` on each paid gift so Stripe emails its receipt (live mode). Default true. Turn off
   * when the project sends its own receipts from `onDonation`.
   */
  stripeReceipts?: boolean;
  hooks?: DonationHooks;
  /** For tests: builds the Stripe client for a key. */
  createStripe?: (key: string) => Stripe;
};

export type DonationHandler = {
  /** The response for a request under the base path, or null for any other path (so a Worker can fall through). */
  handle: (request: Request) => Promise<Response | null>;
};

const MAX_BODY = 4 * 1024;
const MAX_WEBHOOK_BODY = 512 * 1024;
const UNREACHABLE = "We couldn't reach our payment provider. Please try again in a moment.";
const NOT_FOUND = "We couldn't find that donation.";

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Stripe errors carry type/code/requestId; log those, never the request body. */
export function describeStripeError(error: unknown): string {
  const e = (error ?? {}) as { message?: string; type?: string; code?: string; requestId?: string };
  return [e.type, e.code, e.requestId, e.message].filter(Boolean).join(" · ") || String(error);
}

export function createDonationHandler(options: DonationHandlerOptions): DonationHandler {
  const { settings, secrets, hooks = {} } = options;
  const base = (options.basePath ?? "/api/donate").replace(/\/$/, "");
  const notSetUp = `Donations aren't set up yet. Please try again later, or email ${settings.contactEmail}.`;
  const createStripe =
    options.createStripe ??
    ((key: string) => new Stripe(key, { apiVersion: STRIPE_API_VERSION, httpClient: Stripe.createFetchHttpClient() }));

  const clients = new Map<StripeMode, Stripe>();
  function stripeFor(mode: StripeMode): Stripe | null {
    const cached = clients.get(mode);
    if (cached) return cached;
    const key = mode === "live" ? secrets.liveSecretKey : secrets.testSecretKey;
    if (!key) return null;
    if (!keyMatchesMode(key, mode)) {
      console.error(`The ${mode} Stripe secret key is not a ${mode}-mode key; refusing to use it`);
      return null;
    }
    const client = createStripe(key);
    clients.set(mode, client);
    return client;
  }

  function originAllowed(request: Request, origin: string | null, mode: StripeMode | null): boolean {
    if (!origin) return false;
    const own = new URL(request.url).origin;
    const allowed = options.allowedOrigins ?? [own];
    if (mode === "live") return (options.liveOrigins ?? allowed).includes(origin);
    return allowed.includes(origin) || (options.liveOrigins ?? []).includes(origin);
  }

  function cors(request: Request, origin: string | null): Record<string, string> {
    if (!origin || origin === new URL(request.url).origin || !originAllowed(request, origin, null)) {
      return { Vary: "Origin" };
    }
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type",
      "Access-Control-Max-Age": "600",
      Vary: "Origin",
    };
  }

  async function readJson(request: Request, max: number): Promise<unknown | Response> {
    const raw = await request.text();
    if (raw.length > max) return json({ error: "Request too large." }, 413);
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return json({ error: "Invalid request." }, 400);
    }
  }

  async function reportFailure(record: FailureRecord, context: Parameters<NonNullable<DonationHooks["onFailure"]>>[1]) {
    try {
      if (hooks.onFailure) await hooks.onFailure(record, context);
      else console.error("Donation failure:", JSON.stringify(record));
    } catch (error) {
      console.error("onFailure hook failed:", error instanceof Error ? error.message : String(error));
    }
  }

  // Monthly prices need a product id; the fixed one is created the first time each mode needs it.
  const productReady = new Map<StripeMode, Promise<void>>();
  function ensureMonthlyProduct(stripe: Stripe, mode: StripeMode): Promise<void> {
    let ready = productReady.get(mode);
    if (!ready) {
      ready = stripe.products
        .retrieve(settings.monthlyProductId)
        .then(() => undefined)
        .catch(async (error: { code?: string }) => {
          if (error?.code !== "resource_missing") throw error;
          await stripe.products
            .create({ id: settings.monthlyProductId, name: donationLabel("monthly", settings.orgName) })
            .catch((create: { code?: string }) => {
              if (create?.code !== "resource_already_exists") throw create;
            });
        })
        .catch((error: unknown) => {
          productReady.delete(mode); // let the next gift try again
          throw error;
        });
      productReady.set(mode, ready);
    }
    return ready;
  }

  async function startGift(stripe: Stripe, request: DonationRequest, extra: Record<string, string>) {
    if (request.frequency === "one_time") {
      const intent = await stripe.paymentIntents.create(
        paymentIntentParams(request, settings, extra) as unknown as Stripe.PaymentIntentCreateParams,
      );
      if (!intent.client_secret) throw new Error(`payment intent ${intent.id} has no client_secret`);
      return { clientSecret: intent.client_secret, ref: intent.id };
    }
    await ensureMonthlyProduct(stripe, request.mode);
    const params = subscriptionParams(request, settings, "", extra);
    const customer = await stripe.customers.create({
      description: `Monthly donor (${settings.orgName})`,
      metadata: params.metadata,
    });
    const subscription = await stripe.subscriptions.create({
      ...params,
      customer: customer.id,
    } as unknown as Stripe.SubscriptionCreateParams);
    const invoice = subscription.latest_invoice as { confirmation_secret?: { client_secret?: string } | null } | null;
    const clientSecret = invoice?.confirmation_secret?.client_secret ?? null;
    const intentId = paymentIntentIdFromSecret(clientSecret);
    if (!clientSecret || !intentId) throw new Error(`subscription ${subscription.id} has no PaymentIntent secret`);
    // The first PaymentIntent gets the donation metadata, so the webhook reports it like a one-time gift.
    await stripe.paymentIntents.update(intentId, {
      description: donationLabel("monthly", settings.orgName),
      metadata: { ...params.metadata, subscription_id: subscription.id },
    });
    return { clientSecret, ref: subscription.id };
  }

  async function checkout(request: Request, headers: Record<string, string>): Promise<Response> {
    const body = await readJson(request, MAX_BODY);
    if (body instanceof Response) return body;
    const parsed = parseDonationRequest(body, settings);
    if ("error" in parsed) return json({ error: parsed.error }, 400, headers);
    if (!originAllowed(request, request.headers.get("origin"), parsed.mode)) {
      return json({ error: "Donations aren't available on this site." }, 403, headers);
    }
    const stripe = stripeFor(parsed.mode);
    if (!stripe) return json({ error: notSetUp }, 503, headers);
    const context: HookContext = { stripe, mode: parsed.mode, request };

    const extra = (await hooks.metadata?.(parsed, context)) ?? {};
    if ("error" in extra && typeof extra.error === "string") return json({ error: extra.error }, 409, headers);

    let started: { clientSecret: string; ref: string };
    try {
      started = await startGift(stripe, parsed, extra as Record<string, string>);
    } catch (error) {
      const e = (error ?? {}) as { type?: string; code?: string };
      await reportFailure(
        {
          source: "server",
          stage: "checkout",
          mode: parsed.mode,
          errorType: e.type ?? null,
          errorCode: e.code ?? null,
          errorName: error instanceof Error ? error.name : null,
          message: describeStripeError(error).slice(0, 500),
          paymentIntent: null,
          amountCents: parsed.amountInCents,
          frequency: parsed.frequency,
          page: null,
          userAgent: request.headers.get("user-agent"),
        },
        context,
      );
      throw error;
    }
    try {
      await hooks.onCheckoutStarted?.({ request: parsed, ref: started.ref }, context);
    } catch (error) {
      // Never blocks the gift.
      console.error("onCheckoutStarted hook failed:", error instanceof Error ? error.message : String(error));
    }
    return json({ clientSecret: started.clientSecret }, 200, headers);
  }

  async function status(request: Request, headers: Record<string, string>): Promise<Response> {
    const url = new URL(request.url);
    const intentId = url.searchParams.get("payment_intent") ?? "";
    const clientSecret = url.searchParams.get("client_secret") ?? "";
    const mode = url.searchParams.get("mode");
    if (!isPaymentIntentId(intentId) || paymentIntentIdFromSecret(clientSecret) !== intentId) {
      return json({ error: NOT_FOUND }, 404, headers);
    }
    if (mode !== "test" && mode !== "live") return json({ error: NOT_FOUND }, 404, headers);
    const stripe = stripeFor(mode);
    if (!stripe) return json({ error: notSetUp }, 503, headers);
    let intent: Stripe.PaymentIntent;
    try {
      intent = await stripe.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] });
    } catch (error) {
      if ((error as { type?: string }).type === "StripeInvalidRequestError")
        return json({ error: NOT_FOUND }, 404, headers);
      throw error;
    }
    // Only the page that holds the secret may read the donor's name and email.
    if (intent.client_secret !== clientSecret || intent.metadata?.purpose !== "donation") {
      return json({ error: NOT_FOUND }, 404, headers);
    }
    return json(statusViewFromPaymentIntent(intent as unknown as PaymentIntentLike), 200, headers);
  }

  async function failure(request: Request, headers: Record<string, string>): Promise<Response> {
    const body = await readJson(request, MAX_BODY);
    if (body instanceof Response) return body;
    const report = parseFailureReport(body);
    if ("error" in report) return json({ error: report.error }, 400, headers);
    if (!originAllowed(request, request.headers.get("origin"), report.mode)) {
      return json({ error: "Not allowed." }, 403, headers);
    }
    const stripe = stripeFor(report.mode);
    // A PaymentIntent is passed on only when Stripe confirms the caller holds its secret and it is a donation.
    let paymentIntent: string | null = null;
    const id = paymentIntentIdFromSecret(report.clientSecret);
    if (id && stripe) {
      try {
        const intent = await stripe.paymentIntents.retrieve(id);
        if (intent.client_secret === report.clientSecret && intent.metadata?.purpose === "donation") paymentIntent = id;
      } catch {
        // Unknown intent: report without it.
      }
    }
    const { clientSecret: _secret, ...rest } = report;
    void _secret;
    await reportFailure(
      {
        ...rest,
        source: "browser",
        paymentIntent,
        userAgent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
      },
      { stripe, mode: report.mode, request },
    );
    return json({ ok: true }, 202, headers);
  }

  async function webhook(request: Request): Promise<Response> {
    const raw = await request.text();
    if (raw.length > MAX_WEBHOOK_BODY) return json({ error: "Request too large." }, 413);
    const candidates: { mode: StripeMode; secret: string }[] = [];
    if (secrets.testWebhookSecret) candidates.push({ mode: "test", secret: secrets.testWebhookSecret });
    if (secrets.liveWebhookSecret) candidates.push({ mode: "live", secret: secrets.liveWebhookSecret });
    const mode = await verifyStripeSignature(raw, request.headers.get("stripe-signature"), candidates);
    if (!mode) return json({ error: "Invalid signature." }, 400);
    const stripe = stripeFor(mode);
    if (!stripe) return json({ error: notSetUp }, 503);
    const event = JSON.parse(raw) as Stripe.Event;
    const context: HookContext = { stripe, mode, request };

    const donationEvent = await toDonationEvent(stripe, event);
    if (donationEvent) {
      if (
        options.stripeReceipts !== false &&
        donationEvent.type === "donation.paid" &&
        donationEvent.donation.email &&
        mode === "live"
      ) {
        await sendStripeReceipt(stripe, donationEvent.donation);
      }
      await hooks.onDonation?.(donationEvent, context);
    }
    await hooks.onStripeEvent?.(event, context);
    return json({ received: true });
  }

  /** Setting `receipt_email` on a succeeded PaymentIntent makes Stripe email its receipt. */
  async function sendStripeReceipt(stripe: Stripe, donation: RecordedDonation) {
    const intent = await stripe.paymentIntents.retrieve(donation.paymentIntentId);
    if (intent.receipt_email) return; // already sent (a redelivered event)
    await stripe.paymentIntents.update(donation.paymentIntentId, { receipt_email: donation.email! });
  }

  return {
    async handle(request: Request): Promise<Response | null> {
      const path = new URL(request.url).pathname.replace(/\/$/, "");
      if (path !== base && !path.startsWith(`${base}/`)) return null;
      const route = path.slice(base.length);
      const origin = request.headers.get("origin");
      try {
        if (route === "/webhook") {
          return request.method === "POST" ? await webhook(request) : json({ error: "Method not allowed." }, 405);
        }
        const headers = cors(request, origin);
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
        // A same-site GET carries no Origin header; a cross-site one must be allowed.
        if (origin && !originAllowed(request, origin, null)) {
          return json({ error: "Not allowed." }, 403, headers);
        }
        if (route === "/checkout" && request.method === "POST") return await checkout(request, headers);
        if (route === "/status" && request.method === "GET") return await status(request, headers);
        if (route === "/failure" && request.method === "POST") return await failure(request, headers);
        return json({ error: "Not found." }, 404, headers);
      } catch (error) {
        console.error("donation handler failed:", describeStripeError(error));
        return json({ error: UNREACHABLE }, route === "/webhook" ? 500 : 502, cors(request, origin));
      }
    },
  };
}

/** The donation news in a Stripe event, re-reading the PaymentIntent for its billing details. */
async function toDonationEvent(stripe: Stripe, event: Stripe.Event): Promise<DonationEvent | null> {
  switch (event.type) {
    case "payment_intent.succeeded":
    case "payment_intent.processing":
    case "payment_intent.payment_failed": {
      const object = event.data.object as unknown as PaymentIntentLike;
      if (object.metadata?.purpose !== "donation") return null;
      const intent = (await stripe.paymentIntents.retrieve(object.id, {
        expand: ["latest_charge"],
      })) as unknown as PaymentIntentLike;
      const status =
        event.type === "payment_intent.payment_failed"
          ? "failed"
          : (statusFromPaymentIntent(intent.status) ?? "pending");
      const donation = donationFromPaymentIntent(intent, status);
      if (!donation) return null;
      const type = status === "paid" ? "donation.paid" : status === "failed" ? "donation.failed" : "donation.pending";
      return { type, eventId: event.id, donation };
    }
    case "invoice.paid": {
      const charge = renewalFromInvoice(event.data.object as unknown as InvoiceLike);
      return charge ? { type: "renewal.paid", eventId: event.id, charge } : null;
    }
    case "invoice.payment_failed": {
      const failure = failedRenewalFromInvoice(event.data.object as unknown as InvoiceLike);
      return failure ? { type: "renewal.failed", eventId: event.id, failure } : null;
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const change = subscriptionChange(
        event.data.object as unknown as SubscriptionLike,
        (event.data as { previous_attributes?: Record<string, unknown> }).previous_attributes,
        event.type === "customer.subscription.deleted" ? "deleted" : "updated",
      );
      return change ? { type: "subscription.changed", eventId: event.id, change } : null;
    }
    default:
      return null;
  }
}
