import { describe, expect, it } from "vitest";

import { cadSettings, usdSettings } from "../test/fixtures";
import {
  donationFromPaymentIntent,
  donationMetadata,
  failedRenewalFromInvoice,
  parseDonationRequest,
  parseFailureReport,
  paymentIntentIdFromSecret,
  paymentIntentParams,
  renewalFromInvoice,
  signStripePayload,
  statusViewFromPaymentIntent,
  subscriptionChange,
  subscriptionParams,
  verifyStripeSignature,
  type DonationRequest,
} from "./donations";

const request = (over: Partial<DonationRequest> = {}): DonationRequest => ({
  amountInCents: 5000,
  frequency: "one_time",
  mode: "test",
  currency: "cad",
  clientMetadata: {},
  ...over,
});

describe("parseDonationRequest", () => {
  const valid = { amountInCents: 5000, frequency: "monthly", mode: "test", currency: "cad" };

  it("accepts a gift within the limits", () => {
    expect(parseDonationRequest(valid, cadSettings)).toEqual({ ...valid, clientMetadata: {} });
  });

  it("refuses amounts outside the limits, with the settings' wording", () => {
    expect(parseDonationRequest({ ...valid, amountInCents: 499 }, cadSettings)).toEqual({
      error: "Please enter an amount of $5 or more.",
    });
    expect(parseDonationRequest({ ...valid, amountInCents: 2_000_001 }, cadSettings)).toMatchObject({
      error: expect.stringContaining("give@acme.test"),
    });
    expect(parseDonationRequest({ ...valid, amountInCents: 50.5 }, cadSettings)).toHaveProperty("error");
    expect(parseDonationRequest({ ...valid, amountInCents: "5000" }, cadSettings)).toHaveProperty("error");
  });

  it("refuses an unknown cadence or mode, and a currency the server doesn't take", () => {
    expect(parseDonationRequest({ ...valid, frequency: "weekly" }, cadSettings)).toHaveProperty("error");
    expect(parseDonationRequest({ ...valid, mode: "prod" }, cadSettings)).toHaveProperty("error");
    expect(parseDonationRequest(valid, usdSettings)).toHaveProperty("error");
    expect(parseDonationRequest({ ...valid, currency: "usd" }, usdSettings)).not.toHaveProperty("error");
  });

  it("keeps only short string metadata with plain keys", () => {
    const parsed = parseDonationRequest(
      { ...valid, metadata: { fundraiser: "spring", "bad key": "x", n: 5, long: "x".repeat(201) } },
      cadSettings,
    );
    expect(parsed).toMatchObject({ clientMetadata: { fundraiser: "spring" } });
  });
});

describe("Stripe parameters", () => {
  it("never lets a host overwrite the form's own metadata", () => {
    expect(donationMetadata({ frequency: "monthly" }, { purpose: "x", fundraiser_id: "f1" })).toEqual({
      fundraiser_id: "f1",
      purpose: "donation",
      frequency: "monthly",
    });
  });

  it("builds a one-time CAD PaymentIntent with a sporadic PAD mandate", () => {
    expect(paymentIntentParams(request(), cadSettings, { campaign: "c" })).toEqual({
      amount: 5000,
      currency: "cad",
      payment_method_types: ["card", "acss_debit", "link"],
      payment_method_options: {
        acss_debit: {
          verification_method: "automatic",
          mandate_options: { payment_schedule: "sporadic", transaction_type: "personal" },
        },
      },
      description: "Donation to Acme Foundation",
      metadata: { campaign: "c", purpose: "donation", frequency: "one_time" },
    });
  });

  it("builds a USD PaymentIntent with US bank accounts", () => {
    const params = paymentIntentParams(request({ currency: "usd" }), usdSettings);
    expect(params.currency).toBe("usd");
    expect(params.payment_method_types).toEqual(["card", "us_bank_account", "link"]);
    expect(params.payment_method_options).toEqual({ us_bank_account: { verification_method: "automatic" } });
  });

  it("builds a monthly Subscription on the settings' product", () => {
    const params = subscriptionParams(request({ frequency: "monthly" }), cadSettings, "cus_1");
    expect(params).toMatchObject({
      customer: "cus_1",
      items: [
        {
          price_data: {
            currency: "cad",
            unit_amount: 5000,
            product: "monthly_donation",
            recurring: { interval: "month" },
          },
        },
      ],
      description: "Monthly donation to Acme Foundation",
      payment_behavior: "default_incomplete",
      payment_settings: {
        payment_method_options: {
          acss_debit: { verification_method: "automatic", mandate_options: { transaction_type: "personal" } },
        },
        save_default_payment_method: "on_subscription",
      },
    });
  });

  it("reads a PaymentIntent id from its client secret", () => {
    expect(paymentIntentIdFromSecret("pi_123_secret_abc")).toBe("pi_123");
    expect(paymentIntentIdFromSecret("seti_123_secret_abc")).toBeNull();
    expect(paymentIntentIdFromSecret(null)).toBeNull();
  });
});

describe("webhook signature", () => {
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000;

  it("tells the mode from the secret that signed it", async () => {
    const header = await signStripePayload("whsec_live", now, body);
    const secrets = [
      { mode: "test" as const, secret: "whsec_test" },
      { mode: "live" as const, secret: "whsec_live" },
    ];
    expect(await verifyStripeSignature(body, header, secrets, now)).toBe("live");
  });

  it("refuses a wrong secret, a changed body, an old timestamp or no header", async () => {
    const header = await signStripePayload("whsec_test", now, body);
    const secrets = [{ mode: "test" as const, secret: "whsec_test" }];
    expect(await verifyStripeSignature(body, header, [{ mode: "test", secret: "other" }], now)).toBeNull();
    expect(await verifyStripeSignature('{"id":"evt_2"}', header, secrets, now)).toBeNull();
    expect(await verifyStripeSignature(body, header, secrets, now + 301)).toBeNull();
    expect(await verifyStripeSignature(body, null, secrets, now)).toBeNull();
  });
});

describe("records", () => {
  const intent = {
    id: "pi_1",
    livemode: false,
    created: 1_800_000_000,
    amount: 3500,
    currency: "CAD",
    status: "succeeded",
    customer: { id: "cus_1" },
    metadata: { purpose: "donation", frequency: "monthly", subscription_id: "sub_1", fundraiser_id: "f1" },
    latest_charge: {
      billing_details: {
        email: " Donor@Example.com ",
        name: " Test Donor ",
        address: { line1: "1 St", country: "CA" },
      },
    },
  };

  it("turns a donation PaymentIntent into a gift keyed by its subscription", () => {
    expect(donationFromPaymentIntent(intent, "paid")).toEqual({
      key: "sub_1",
      livemode: false,
      email: "donor@example.com",
      name: "Test Donor",
      amountCents: 3500,
      currency: "cad",
      frequency: "monthly",
      status: "paid",
      customerId: "cus_1",
      subscriptionId: "sub_1",
      paymentIntentId: "pi_1",
      address: { line1: "1 St", country: "CA" },
      createdAt: new Date(1_800_000_000_000).toISOString(),
      metadata: intent.metadata,
    });
    expect(donationFromPaymentIntent({ ...intent, metadata: {} }, "paid")).toBeNull();
  });

  it("summarizes a gift for the thank-you page", () => {
    expect(statusViewFromPaymentIntent(intent)).toMatchObject({
      status: "complete",
      paymentStatus: "paid",
      firstName: "Test",
      frequency: "monthly",
      testMode: true,
    });
    expect(statusViewFromPaymentIntent({ ...intent, status: "processing" }).status).toBe("processing");
    expect(statusViewFromPaymentIntent({ ...intent, status: "requires_payment_method" }).status).toBe("failed");
  });

  it("reports renewals, not first invoices", () => {
    const invoice = {
      id: "in_1",
      billing_reason: "subscription_cycle",
      amount_paid: 3500,
      currency: "cad",
      status_transitions: { paid_at: 1_800_000_000 },
      parent: { subscription_details: { subscription: "sub_1" } },
    };
    expect(renewalFromInvoice(invoice)).toMatchObject({
      invoiceId: "in_1",
      subscriptionId: "sub_1",
      amountCents: 3500,
    });
    expect(renewalFromInvoice({ ...invoice, billing_reason: "subscription_create" })).toBeNull();
    expect(
      failedRenewalFromInvoice({ ...invoice, amount_due: 3500, attempt_count: 2, next_payment_attempt: null }),
    ).toMatchObject({
      attempt: 2,
      nextAttemptAt: null,
    });
  });

  it("names a monthly gift's change, and ignores subscriptions that aren't donations", () => {
    const sub = {
      id: "sub_1",
      status: "active",
      metadata: { purpose: "donation" },
      cancel_at_period_end: true,
      items: { data: [{ current_period_end: 1_800_000_000, price: { unit_amount: 3500, currency: "cad" } }] },
    };
    expect(subscriptionChange(sub, { cancel_at_period_end: false }, "updated")).toMatchObject({
      kind: "cancel_scheduled",
    });
    expect(subscriptionChange(sub, {}, "deleted")).toMatchObject({ kind: "cancelled" });
    expect(
      subscriptionChange(
        { ...sub, cancel_at_period_end: false },
        { items: { data: [{ price: { unit_amount: 1500 } }] } },
        "updated",
      ),
    ).toMatchObject({ kind: "amount_changed", previousAmountCents: 1500, amountCents: 3500 });
    expect(subscriptionChange({ ...sub, metadata: {} }, {}, "deleted")).toBeNull();
  });

  it("checks failure reports", () => {
    expect(parseFailureReport({ stage: "nope", mode: "test" })).toHaveProperty("error");
    expect(parseFailureReport({ stage: "confirm", mode: "live", message: " boom ", amountCents: 500 })).toMatchObject({
      stage: "confirm",
      message: "boom",
      amountCents: 500,
      clientSecret: null,
    });
  });
});
