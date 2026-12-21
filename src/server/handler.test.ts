// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

import { cadSettings } from "../test/fixtures";
import { signStripePayload } from "./donations";
import { createDonationHandler, type DonationHandlerOptions } from "./handler";

const SITE = "https://give.acme.test";

function fakeStripe() {
  const intents = new Map<string, Record<string, unknown>>();
  const calls: { method: string; args: unknown[] }[] = [];
  const record = (method: string, ...args: unknown[]) => calls.push({ method, args });
  const stripe = {
    paymentIntents: {
      create: vi.fn(async (params: Record<string, unknown>) => {
        record("paymentIntents.create", params);
        const intent = { id: "pi_new", client_secret: "pi_new_secret_abc", ...params };
        intents.set("pi_new", intent);
        return intent;
      }),
      retrieve: vi.fn(async (id: string) => {
        const intent = intents.get(id);
        if (!intent) throw Object.assign(new Error("No such payment_intent"), { type: "StripeInvalidRequestError" });
        return intent;
      }),
      update: vi.fn(async (id: string, params: Record<string, unknown>) => {
        record("paymentIntents.update", id, params);
        intents.set(id, { ...intents.get(id), ...params });
        return intents.get(id);
      }),
    },
    products: {
      retrieve: vi.fn(async () => {
        throw Object.assign(new Error("missing"), { code: "resource_missing" });
      }),
      create: vi.fn(async (params: unknown) => record("products.create", params)),
    },
    customers: { create: vi.fn(async () => ({ id: "cus_1" })) },
    subscriptions: {
      create: vi.fn(async (params: unknown) => {
        record("subscriptions.create", params);
        intents.set("pi_sub", { id: "pi_sub", client_secret: "pi_sub_secret_abc", metadata: {} });
        return { id: "sub_1", latest_invoice: { confirmation_secret: { client_secret: "pi_sub_secret_abc" } } };
      }),
    },
  };
  return { stripe: stripe as unknown as Stripe, intents, calls };
}

let fake: ReturnType<typeof fakeStripe>;
const keysSeen: string[] = [];

function handler(over: Partial<DonationHandlerOptions> = {}) {
  return createDonationHandler({
    settings: cadSettings,
    secrets: {
      testSecretKey: "sk_test_1",
      liveSecretKey: "sk_live_1",
      testWebhookSecret: "whsec_t",
      liveWebhookSecret: "whsec_l",
    },
    createStripe: (key) => {
      keysSeen.push(key);
      return fake.stripe;
    },
    ...over,
  });
}

const post = (path: string, body: unknown, headers: Record<string, string> = { origin: SITE }) =>
  new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const gift = { amountInCents: 5000, frequency: "one_time", mode: "test", currency: "cad" };

beforeEach(() => {
  fake = fakeStripe();
  keysSeen.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("routing", () => {
  it("ignores paths outside its base, so a Worker can fall through", async () => {
    expect(await handler().handle(new Request(`${SITE}/donate`))).toBeNull();
    expect(await handler({ basePath: "/x/donate" }).handle(post("/api/donate/checkout", gift))).toBeNull();
  });
});

describe("checkout", () => {
  it("starts a one-time gift from the page's own origin", async () => {
    const res = await handler().handle(post("/api/donate/checkout", gift));
    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({ clientSecret: "pi_new_secret_abc" });
    expect(keysSeen).toEqual(["sk_test_1"]);
    expect(fake.calls[0].args[0]).toMatchObject({ amount: 5000, currency: "cad", metadata: { purpose: "donation" } });
  });

  it("refuses other origins, and live gifts from origins not listed for live", async () => {
    expect((await handler().handle(post("/api/donate/checkout", gift, { origin: "https://evil.test" })))!.status).toBe(
      403,
    );
    const h = handler({ allowedOrigins: [SITE, "http://localhost:5173"], liveOrigins: [SITE] });
    const local = { origin: "http://localhost:5173" };
    expect((await h.handle(post("/api/donate/checkout", gift, local)))!.status).toBe(200);
    expect((await h.handle(post("/api/donate/checkout", { ...gift, mode: "live" }, local)))!.status).toBe(403);
    expect((await h.handle(post("/api/donate/checkout", { ...gift, mode: "live" })))!.status).toBe(200);
  });

  it("answers CORS preflights only for allowed cross-origin pages", async () => {
    const h = handler({ allowedOrigins: [SITE, "http://localhost:5173"] });
    const res = await h.handle(
      new Request(`${SITE}/api/donate/checkout`, { method: "OPTIONS", headers: { origin: "http://localhost:5173" } }),
    );
    expect(res!.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });

  it("says donations aren't set up when the mode has no key, and never uses a key of the other mode", async () => {
    const res = await handler({ secrets: { testSecretKey: "sk_live_oops" } }).handle(
      post("/api/donate/checkout", gift),
    );
    expect(res!.status).toBe(503);
    expect(await res!.json()).toEqual({ error: expect.stringContaining("give@acme.test") });
  });

  it("refuses a bad amount with a donor-readable message", async () => {
    const res = await handler().handle(post("/api/donate/checkout", { ...gift, amountInCents: 100 }));
    expect(res!.status).toBe(400);
    expect(await res!.json()).toEqual({ error: "Please enter an amount of $5 or more." });
  });

  it("lets the metadata hook credit or refuse a gift", async () => {
    const metadata = vi.fn(
      async (request: {
        clientMetadata: Record<string, string>;
      }): Promise<Record<string, string> | { error: string }> =>
        request.clientMetadata.fundraiser === "spring"
          ? { fundraiser_id: "f1" }
          : { error: "We couldn't find that fundraiser." },
    );
    const h = handler({ hooks: { metadata } });
    expect(
      (await h.handle(post("/api/donate/checkout", { ...gift, metadata: { fundraiser: "spring" } })))!.status,
    ).toBe(200);
    expect(fake.calls[0].args[0]).toMatchObject({ metadata: { fundraiser_id: "f1", purpose: "donation" } });
    const refused = await h.handle(post("/api/donate/checkout", { ...gift, metadata: { fundraiser: "nope" } }));
    expect(refused!.status).toBe(409);
  });

  it("starts a monthly gift: product once, subscription, first PaymentIntent tagged", async () => {
    const onCheckoutStarted = vi.fn();
    const h = handler({ hooks: { onCheckoutStarted } });
    const res = await h.handle(post("/api/donate/checkout", { ...gift, frequency: "monthly" }));
    expect(await res!.json()).toEqual({ clientSecret: "pi_sub_secret_abc" });
    expect(fake.calls.map((c) => c.method)).toEqual([
      "products.create",
      "subscriptions.create",
      "paymentIntents.update",
    ]);
    expect(fake.calls[2].args[1]).toMatchObject({
      description: "Monthly donation to Acme Foundation",
      metadata: { purpose: "donation", frequency: "monthly", subscription_id: "sub_1" },
    });
    expect(onCheckoutStarted).toHaveBeenCalledWith(expect.objectContaining({ ref: "sub_1" }), expect.anything());
  });

  it("reports a checkout Stripe refuses to onFailure, and answers 502", async () => {
    const onFailure = vi.fn();
    fake.stripe.paymentIntents.create = vi.fn(async () => {
      throw Object.assign(new Error("Invalid currency"), {
        type: "StripeInvalidRequestError",
        code: "parameter_invalid",
      });
    }) as never;
    const res = await handler({ hooks: { onFailure } }).handle(post("/api/donate/checkout", gift));
    expect(res!.status).toBe(502);
    expect(onFailure.mock.calls[0][0]).toMatchObject({
      source: "server",
      stage: "checkout",
      errorCode: "parameter_invalid",
    });
  });
});

describe("status", () => {
  it("shows a gift only to the holder of its client secret", async () => {
    fake.intents.set("pi_12345678", {
      id: "pi_12345678",
      client_secret: "pi_12345678_secret_abc",
      status: "succeeded",
      amount: 5000,
      currency: "cad",
      metadata: { purpose: "donation", frequency: "one_time" },
      latest_charge: { billing_details: { name: "Test Donor", email: "d@x.test" } },
    });
    const ok = await handler().handle(
      new Request(
        `${SITE}/api/donate/status?payment_intent=pi_12345678&client_secret=pi_12345678_secret_abc&mode=test`,
      ),
    );
    expect(await ok!.json()).toMatchObject({ status: "complete", firstName: "Test" });
    const wrong = await handler().handle(
      new Request(
        `${SITE}/api/donate/status?payment_intent=pi_12345678&client_secret=pi_12345678_secret_zzz&mode=test`,
      ),
    );
    expect(wrong!.status).toBe(404);
  });
});

describe("failure reports", () => {
  it("passes a verified PaymentIntent to onFailure", async () => {
    fake.intents.set("pi_9", { id: "pi_9", client_secret: "pi_9_secret_a", metadata: { purpose: "donation" } });
    const onFailure = vi.fn();
    const res = await handler({ hooks: { onFailure } }).handle(
      post("/api/donate/failure", { stage: "confirm", mode: "test", message: "boom", clientSecret: "pi_9_secret_a" }),
    );
    expect(res!.status).toBe(202);
    expect(onFailure.mock.calls[0][0]).toMatchObject({ source: "browser", stage: "confirm", paymentIntent: "pi_9" });
    expect(onFailure.mock.calls[0][0]).not.toHaveProperty("clientSecret");
  });
});

describe("webhook", () => {
  async function deliver(event: unknown, secret = "whsec_l", h = handler()) {
    const body = JSON.stringify(event);
    const signature = await signStripePayload(secret, Math.floor(Date.now() / 1000), body);
    return h.handle(
      new Request(`${SITE}/api/donate/webhook`, { method: "POST", headers: { "stripe-signature": signature }, body }),
    );
  }

  const paidIntent = {
    id: "pi_w",
    livemode: true,
    status: "succeeded",
    amount: 5000,
    currency: "cad",
    metadata: { purpose: "donation", frequency: "one_time" },
    latest_charge: { billing_details: { email: "d@x.test", name: "Test Donor" } },
  };

  it("refuses a bad signature", async () => {
    const res = await deliver({ id: "evt_1", type: "payment_intent.succeeded" }, "whsec_wrong");
    expect(res!.status).toBe(400);
  });

  it("reports a paid gift to onDonation and asks Stripe to email the receipt (live)", async () => {
    fake.intents.set("pi_w", paidIntent);
    const onDonation = vi.fn();
    const res = await deliver(
      {
        id: "evt_1",
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_w", metadata: paidIntent.metadata } },
      },
      "whsec_l",
      handler({ hooks: { onDonation } }),
    );
    expect(res!.status).toBe(200);
    expect(onDonation.mock.calls[0][0]).toMatchObject({
      type: "donation.paid",
      eventId: "evt_1",
      donation: { key: "pi_w", email: "d@x.test", amountCents: 5000 },
    });
    expect(onDonation.mock.calls[0][1]).toMatchObject({ mode: "live" });
    expect(fake.calls).toContainEqual({
      method: "paymentIntents.update",
      args: ["pi_w", { receipt_email: "d@x.test" }],
    });
    expect(keysSeen).toEqual(["sk_live_1"]);
  });

  it("leaves receipts to the project when stripeReceipts is off", async () => {
    fake.intents.set("pi_w", paidIntent);
    await deliver(
      {
        id: "evt_1",
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_w", metadata: paidIntent.metadata } },
      },
      "whsec_l",
      handler({ stripeReceipts: false }),
    );
    expect(fake.calls).toEqual([]);
  });

  it("ignores PaymentIntents that aren't donations, but still passes the raw event on", async () => {
    const onDonation = vi.fn();
    const onStripeEvent = vi.fn();
    await deliver(
      { id: "evt_2", type: "payment_intent.succeeded", data: { object: { id: "pi_x", metadata: {} } } },
      "whsec_t",
      handler({ hooks: { onDonation, onStripeEvent } }),
    );
    expect(onDonation).not.toHaveBeenCalled();
    expect(onStripeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ id: "evt_2" }),
      expect.objectContaining({ mode: "test" }),
    );
  });

  it("answers 500 when a hook fails, so Stripe retries", async () => {
    const res = await deliver(
      {
        id: "evt_3",
        type: "invoice.paid",
        data: {
          object: { id: "in_1", billing_reason: "subscription_cycle", amount_paid: 3500, subscription: "sub_1" },
        },
      },
      "whsec_t",
      handler({ hooks: { onDonation: async () => Promise.reject(new Error("db down")) } }),
    );
    expect(res!.status).toBe(500);
  });
});
