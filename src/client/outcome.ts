import { formatMoney } from "../shared/money";
import type { DonationSettings } from "../shared/settings";
import { DonationError, fetchDonationStatus, returnedGift, type DonationStatus } from "./api";
import type { DonateFormConfig } from "./config";

/** What a return from Stripe's confirmation says about the gift. */
export type GiftView =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string }
  | { kind: "status"; donation: DonationStatus };

/** Reads the gift Stripe appended to the return URL (`?payment_intent=…`) and asks the server for its state. */
export async function loadGiftView(config: DonateFormConfig, search: string): Promise<GiftView> {
  const gift = returnedGift(search);
  if (!gift) return { kind: "missing" };
  try {
    return { kind: "status", donation: await fetchDonationStatus(config, gift) };
  } catch (error) {
    return {
      kind: "error",
      message: error instanceof DonationError ? error.message : "We couldn't confirm your donation.",
    };
  }
}

/** The three ends a confirmed return can have. */
export function giftOutcome(donation: DonationStatus): "failed" | "processing" | "received" {
  if (donation.status === "failed" || donation.status === "open") return "failed";
  if (donation.status === "processing" || donation.paymentStatus === "unpaid") return "processing";
  return "received";
}

/** "Your monthly gift of $35", or "Your gift" when the amount is unknown. */
export function giftPhrase(donation: DonationStatus, settings: Pick<DonationSettings, "currency" | "locale">): string {
  if (!donation.amountTotal || !donation.currency) return "Your gift";
  const kind = donation.frequency === "monthly" ? "monthly gift" : "gift";
  return `Your ${kind} of ${formatMoney(donation.amountTotal, settings, donation.currency)}`;
}

/** The parameters Stripe appends to a return URL, which the page may drop once it has read them. */
export const STRIPE_RETURN_PARAMS = ["payment_intent", "payment_intent_client_secret", "redirect_status"] as const;
