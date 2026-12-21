/**
 * The donate form's React side (HeroUI v3). Pages import from here:
 *
 *   <PaymentModeBanner config={donationConfig} />
 *   <DonateForm config={donationConfig} />
 *   <DonateForm config={donationConfig} placement="home" appearance="plain" metadata={{ fundraiser: "spring" }} />
 *   <DonationResult config={donationConfig} />          // the thank-you page
 *
 * See README.md.
 */
export { DonateForm, type DonateFormProps } from "./DonateForm";
export { DonationResult, type DonationResultProps } from "./DonationResult";
export { PaymentModeBanner } from "./PaymentModeBanner";
export {
  DEFAULT_PRESETS,
  DEFAULT_STRIPE_THEME,
  DEFAULT_SUGGESTED,
  stripeMode,
  type DonateFormConfig,
  type DonateFormCopy,
  type StripeTheme,
} from "./config";
export { giftOutcome, giftPhrase, loadGiftView, STRIPE_RETURN_PARAMS, type GiftView } from "./outcome";
export type { DonationStatus } from "./api";
export type { DonorAddress, DonorProfile } from "./payment";
export * from "../shared";
