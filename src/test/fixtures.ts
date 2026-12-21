import type { DonateFormConfig } from "../client/config";
import { defineDonationSettings } from "../shared/settings";

export const cadSettings = defineDonationSettings({ orgName: "Acme Foundation", contactEmail: "give@acme.test" });
export const usdSettings = defineDonationSettings({
  orgName: "Acme Foundation",
  contactEmail: "give@acme.test",
  currency: "usd",
});

export function testConfig(overrides: Partial<DonateFormConfig> = {}): DonateFormConfig {
  return { settings: cadSettings, publishableKey: undefined, ...overrides };
}
