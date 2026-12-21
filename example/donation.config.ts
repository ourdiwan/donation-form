// One project's donation config, imported by both the page and the Worker. Copy this file into a project
// and change the values: this is where the brand and the money rules live.
import type { DonateFormConfig } from "../src/client";
import { defineDonationSettings } from "../src/shared";

export const donationSettings = defineDonationSettings({
  orgName: "Acme Foundation",
  contactEmail: "give@acme.example",
  currency: "cad", // or "usd": the Stripe account must accept it
});

/** The page's config. The publishable key comes from the Worker (env var), so one build serves test and live. */
export function donationConfig(publishableKey: string | undefined): DonateFormConfig {
  return {
    settings: donationSettings,
    publishableKey,
    endpoint: "/api/donate",
    returnPath: "/donate/thank-you",
    // Stripe's fields can't read the page's CSS: restate the brand in hex (keep in step with theme.css).
    stripeTheme: {
      primary: "#0f766e",
      text: "#0f172a",
      mutedText: "#475569",
      border: "#cbd5e1",
      selectedBackground: "#f0fdfa",
      borderRadius: "10px",
      fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
      fonts: [{ cssSrc: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" }],
    },
    copy: {
      amountNote: "Acme Foundation is a registered charity. You will receive an email receipt for every gift.",
    },
    onEvent: (name, properties) => console.info(name, properties),
  };
}
