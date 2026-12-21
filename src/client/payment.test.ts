import { describe, expect, it } from "vitest";

import {
  addressLine,
  applePayOption,
  CONFIRM_FALLBACK,
  confirmErrorMessage,
  hasExpressMethods,
  isDonorFacingError,
  knownDetails,
  receiptDetails,
  returnUrl,
  stripeAppearance,
} from "./payment";

describe("payment helpers", () => {
  it("passes Stripe's donor-facing messages through and hides the rest", () => {
    expect(confirmErrorMessage({ type: "card_error", message: "Your card was declined." })).toBe(
      "Your card was declined.",
    );
    expect(confirmErrorMessage({ type: "api_error", message: "Internal error req_123" })).toBe(CONFIRM_FALLBACK);
    expect(confirmErrorMessage(null)).toBe(CONFIRM_FALLBACK);
    expect(isDonorFacingError(Object.assign(new Error("x"), { name: "IntegrationError" }))).toBe(false);
  });

  it("tells Apple Pay a monthly gift recurs, naming the organization", () => {
    expect(applePayOption(5000, "one_time", "https://a.test/donate", "Acme")).toEqual({});
    expect(applePayOption(5000, "monthly", "https://a.test/donate", "Acme")).toMatchObject({
      recurringPaymentRequest: {
        paymentDescription: "Monthly donation to Acme",
        managementURL: "https://a.test/donate",
        regularBilling: { amount: 5000, recurringPaymentIntervalUnit: "month" },
      },
    });
  });

  it("keeps return URLs on this site", () => {
    expect(returnUrl("https://a.test", "/thanks?x=1")).toBe("https://a.test/thanks?x=1");
    expect(returnUrl("https://a.test", "https://evil.test")).toBe("https://a.test/donate/thank-you");
    expect(returnUrl("https://a.test", "//evil.test")).toBe("https://a.test/donate/thank-you");
    expect(returnUrl("https://a.test", "javascript:alert(1)")).toBe("https://a.test/donate/thank-you");
  });

  it("skips only the fields a known donor fills", () => {
    expect(knownDetails(null)).toEqual({ email: false, address: false });
    expect(knownDetails({ name: null, email: "a@a", address: { line1: "1" } })).toEqual({
      email: true,
      address: false,
    });
    expect(knownDetails({ name: "A", email: null, address: { line1: "1" } })).toEqual({ email: false, address: true });
  });

  it("prefers what the donor typed for the receipt", () => {
    const donor = { name: "On File", email: "file@a.test", address: { line1: "1 File St", country: "CA" } };
    expect(receiptDetails(donor, "", null)).toMatchObject({ name: "On File", email: "file@a.test" });
    expect(
      receiptDetails(donor, "typed@a.test", { name: "Typed", address: { line1: "2 Typed St", country: "US" } }),
    ).toMatchObject({ name: "Typed", email: "typed@a.test", address: { line1: "2 Typed St", country: "US" } });
    expect(addressLine({ line1: "32 Regan Rd", city: "Brampton", state: "ON", postal_code: "L7A 1B2" })).toBe(
      "32 Regan Rd, Brampton ON L7A 1B2",
    );
    expect(hasExpressMethods({ applePay: false, link: true })).toBe(true);
    expect(hasExpressMethods(null)).toBe(false);
  });

  it("draws Stripe's fields in the brand's colours", () => {
    const appearance = stripeAppearance({ primary: "#123456", text: "#000000" });
    expect(appearance.variables).toMatchObject({ colorPrimary: "#123456", colorText: "#000000" });
    expect(appearance.rules?.[".Input:focus"]).toEqual({ border: "1px solid #123456" });
  });
});
