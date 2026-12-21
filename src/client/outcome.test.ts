import { afterEach, describe, expect, it, vi } from "vitest";

import { cadSettings, testConfig } from "../test/fixtures";
import type { DonationStatus } from "./api";
import { giftOutcome, giftPhrase, loadGiftView } from "./outcome";

const status = (over: Partial<DonationStatus>): DonationStatus => ({
  status: "complete",
  paymentStatus: "paid",
  amountTotal: 3500,
  currency: "cad",
  email: "a@a.test",
  firstName: "A",
  frequency: "monthly",
  testMode: true,
  ...over,
});

describe("outcome", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("tells received, processing and failed apart", () => {
    expect(giftOutcome(status({}))).toBe("received");
    expect(giftOutcome(status({ status: "processing", paymentStatus: "unpaid" }))).toBe("processing");
    expect(giftOutcome(status({ status: "failed" }))).toBe("failed");
    expect(giftOutcome(status({ status: "open" }))).toBe("failed");
  });

  it("names the gift", () => {
    expect(giftPhrase(status({}), cadSettings)).toBe("Your monthly gift of $35");
    expect(giftPhrase(status({ frequency: "one_time", currency: "usd", amountTotal: 5000 }), cadSettings)).toBe(
      "Your gift of US$50.00",
    );
    expect(giftPhrase(status({ amountTotal: null }), cadSettings)).toBe("Your gift");
  });

  it("asks the configured endpoint for the returned gift's status", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(status({})), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const config = testConfig({ publishableKey: "pk_test_x", endpoint: "/donations/" });
    expect(await loadGiftView(config, "")).toEqual({ kind: "missing" });
    const view = await loadGiftView(config, "?payment_intent=pi_123&payment_intent_client_secret=pi_123_secret_abc");
    expect(view).toMatchObject({ kind: "status" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/donations/status?payment_intent=pi_123&client_secret=pi_123_secret_abc&mode=test",
      { method: "GET" },
    );
  });

  it("shows the server's message when the status can't be read", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ error: "We couldn't find that donation." }), { status: 404 }),
    );
    const view = await loadGiftView(
      testConfig({ publishableKey: "pk_test_x" }),
      "?payment_intent=pi_1&payment_intent_client_secret=pi_1_secret_a",
    );
    expect(view).toEqual({ kind: "error", message: "We couldn't find that donation." });
  });
});
