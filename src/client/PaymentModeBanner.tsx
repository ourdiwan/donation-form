import { Alert } from "@heroui/react";

import { stripeMode, type DonateFormConfig } from "./config";

/** Says so when the page takes test payments (previews) or none at all (no publishable key). */
export function PaymentModeBanner({ config, className }: { config: DonateFormConfig; className?: string }) {
  const mode = stripeMode(config);
  if (mode === "live") return null;
  return (
    <Alert status="warning" className={className}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>
          {mode === "test"
            ? "Test mode: no real money is charged. Use Stripe's test card 4242 4242 4242 4242."
            : "Online donations aren't set up on this site yet."}
        </Alert.Description>
      </Alert.Content>
    </Alert>
  );
}
