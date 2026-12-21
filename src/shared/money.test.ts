import { describe, expect, it } from "vitest";

import { cadSettings, usdSettings } from "../test/fixtures";
import {
  amountProblem,
  currencySymbol,
  donateButtonLabel,
  donationTotal,
  formatAmountField,
  formatMoney,
  parseAmountDraft,
} from "./money";
import { bankMethod, defineDonationSettings, keyMatchesMode, stripeModeFor } from "./settings";

describe("settings", () => {
  it("defaults to CAD, $5 to $20,000, card + PAD + Link", () => {
    expect(cadSettings).toMatchObject({
      currency: "cad",
      locale: "en-CA",
      minCents: 500,
      maxCents: 2_000_000,
      paymentMethods: ["card", "acss_debit", "link"],
    });
    expect(bankMethod(cadSettings)).toBe("acss_debit");
  });

  it("gives USD its own locale and US bank accounts", () => {
    expect(usdSettings.locale).toBe("en-US");
    expect(bankMethod(usdSettings)).toBe("us_bank_account");
  });

  it("keeps explicit values, even next to an undefined one", () => {
    const s = defineDonationSettings({ orgName: "A", contactEmail: "a@a", minCents: 100, locale: undefined });
    expect(s.minCents).toBe(100);
    expect(s.locale).toBe("en-CA");
  });

  it("reads the mode from key prefixes", () => {
    expect(stripeModeFor("pk_test_abc")).toBe("test");
    expect(stripeModeFor("pk_live_abc")).toBe("live");
    expect(stripeModeFor("sk_test_abc")).toBeNull();
    expect(stripeModeFor(undefined)).toBeNull();
    expect(keyMatchesMode("sk_live_x", "live")).toBe(true);
    expect(keyMatchesMode("rk_test_x", "test")).toBe(true);
    expect(keyMatchesMode("sk_test_x", "live")).toBe(false);
  });
});

describe("money", () => {
  it("formats presets, the amount field and settled gifts", () => {
    expect(formatMoney(10000, cadSettings)).toBe("$100");
    expect(formatMoney(2650, cadSettings)).toBe("$26.50");
    expect(formatMoney(5000, cadSettings, "usd")).toBe("US$50.00");
    expect(formatMoney(5000, usdSettings)).toBe("$50");
    expect(formatAmountField(100000, cadSettings)).toBe("1,000.00");
    expect(formatAmountField(0, cadSettings)).toBe("");
    expect(currencySymbol(cadSettings)).toBe("$");
    expect(currencySymbol(usdSettings)).toBe("$");
  });

  it("keeps digits and one decimal point from what was typed", () => {
    expect(parseAmountDraft("$1,000.50")).toEqual({ draft: "1000.50", cents: 100050 });
    expect(parseAmountDraft("12.3.4")).toEqual({ draft: "12.34", cents: 1234 });
    expect(parseAmountDraft("abc")).toEqual({ draft: "", cents: 0 });
  });

  it("explains amounts outside the limits, naming the contact email", () => {
    expect(amountProblem(499, cadSettings)).toMatch(/\$5 or more/);
    expect(amountProblem(500, cadSettings)).toBeNull();
    expect(amountProblem(2_000_000, cadSettings)).toBeNull();
    expect(amountProblem(2_000_001, cadSettings)).toBe(
      "For gifts over $20,000, please contact us directly at give@acme.test.",
    );
    expect(amountProblem(500.5, cadSettings)).toMatch(/or more/);
  });

  it("spells out the amount being charged", () => {
    expect(donationTotal(2500, cadSettings)).toBe("$25.00 CAD");
    expect(donationTotal(250050, usdSettings)).toBe("$2,500.50 USD");
    expect(donateButtonLabel(10000, "one_time", cadSettings)).toBe("Donate $100.00 CAD");
    expect(donateButtonLabel(250050, "monthly", cadSettings)).toBe("Donate $2,500.50 CAD monthly");
  });
});
