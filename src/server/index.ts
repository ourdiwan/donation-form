/**
 * The donation server, for a Cloudflare Worker:
 *
 *   import { createDonationHandler } from "@ourdiwan/donation-form/server";
 *   const donations = createDonationHandler({ settings, secrets: { testSecretKey: env.STRIPE_TEST_SECRET_KEY, … } });
 *   export default { fetch: async (req) => (await donations.handle(req)) ?? renderPage(req) };
 *
 * See README.md.
 */
export {
  createDonationHandler,
  describeStripeError,
  STRIPE_API_VERSION,
  type DonationEvent,
  type DonationHandler,
  type DonationHandlerOptions,
  type DonationHooks,
  type DonationSecrets,
  type HookContext,
} from "./handler";
export type {
  DonationRequest,
  DonationStatusView,
  FailedRenewal,
  FailureRecord,
  RecordedCharge,
  RecordedDonation,
  StripeAddress,
  SubscriptionChange,
} from "./donations";
export * from "../shared";
