import type { DonationFrequency, DonationSettings } from "./settings";

type MoneySettings = Pick<DonationSettings, "currency" | "locale">;

/**
 * The one way the form writes an amount: "$35", with cents only when there are some ("$26.50"). A gift in
 * another currency than the form's (a status read back from Stripe) gets its symbol and cents ("US$50.00").
 */
export function formatMoney(cents: number, settings: MoneySettings, currency: string = settings.currency): string {
  const code = currency.toUpperCase();
  const own = code === settings.currency.toUpperCase();
  const digits = own && cents % 100 === 0 ? 0 : 2;
  return new Intl.NumberFormat(settings.locale, {
    style: "currency",
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
}

/** The amount field's display value: `1,000.00`, or empty for nothing. */
export function formatAmountField(cents: number, settings: Pick<DonationSettings, "locale">): string {
  if (!Number.isFinite(cents) || cents <= 0) return "";
  return (cents / 100).toLocaleString(settings.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Keeps digits and one decimal point from what was typed; cents are rounded. */
export function parseAmountDraft(value: string): { draft: string; cents: number } {
  const draft = value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
  const parsed = Number.parseFloat(draft);
  return { draft, cents: Number.isFinite(parsed) ? Math.round(parsed * 100) : 0 };
}

/** The currency's symbol on its own ("$"), for the amount field's prefix. */
export function currencySymbol(settings: MoneySettings): string {
  const part = new Intl.NumberFormat(settings.locale, { style: "currency", currency: settings.currency.toUpperCase() })
    .formatToParts(0)
    .find((p) => p.type === "currency");
  return part?.value ?? "$";
}

/** A donor-readable problem with the amount, or null when it is within the limits. */
export function amountProblem(cents: number, settings: DonationSettings): string | null {
  if (!Number.isInteger(cents) || cents < settings.minCents) {
    return `Please enter an amount of ${formatMoney(settings.minCents, settings)} or more.`;
  }
  if (cents > settings.maxCents) {
    return `For gifts over ${formatMoney(settings.maxCents, settings)}, please contact us directly at ${settings.contactEmail}.`;
  }
  return null;
}

/** The amount being charged, spelled out in full: "$100.00 CAD". */
export function donationTotal(cents: number, settings: MoneySettings): string {
  const amount = new Intl.NumberFormat(settings.locale, {
    style: "currency",
    currency: settings.currency.toUpperCase(),
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
  }).format(cents / 100);
  return `${amount} ${settings.currency.toUpperCase()}`;
}

/** The submit button: "Donate $100.00 CAD" or "Donate $25.00 CAD monthly". */
export function donateButtonLabel(cents: number, frequency: DonationFrequency, settings: MoneySettings): string {
  const amount = donationTotal(cents, settings);
  return frequency === "monthly" ? `Donate ${amount} monthly` : `Donate ${amount}`;
}
