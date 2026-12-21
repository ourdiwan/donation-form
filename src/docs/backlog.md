# Backlog

Deferred risks and ideas for the donation form. Picked up only on request.

## Left out of the extraction from Our Diwan (2026-12-21)

These lived in Our Diwan's `/donate` form and depend on its database, auth or messaging. Each can be rebuilt
on the server hooks (`metadata`, `onDonation`, `onFailure`) and the form's `donor` and `metadata` props.

- **Signed-in member prefill from a session.** Our Diwan read the Supabase session and asked its server for
  the member's profile. Here the page passes `donor` itself; nothing fetches it.
- **Raising an existing monthly gift** ("top-up" step and the `donor-wallet` function).
- **Fundraiser and shared-link credit.** Possible today through the `metadata` prop and hook; no
  ready-made resolver.
- **Recording gifts, renewals and failures in a database**, donor stages, and the hourly cap on failure
  alerts. Hooks only; the project writes its own.
- **Customer.io receipts and change emails.** Stripe's own receipts are the default (`stripeReceipts`).
- **Re-reading a subscription before reporting a change** (Our Diwan's `changeStillHolds`): late or
  out-of-order `customer.subscription.*` events are reported as they arrive.

## Risks

- **Stripe receipts for monthly renewals** depend on the Stripe Dashboard setting "Email customers about
  successful payments"; the handler only sets `receipt_email` on first payments.
- **Test-mode receipts aren't emailed by Stripe.** Only live gifts get Stripe's receipt email.
- **Payment methods the account lacks fail checkout.** E.g. `acss_debit` on a US account. Trim
  `paymentMethods` in the settings to what the account has turned on.
- **HeroUI Pro.** The form uses only open-source `@heroui/react` (the Pro Segment became a
  `ToggleButtonGroup`). A project with Pro can swap it back if the look must match exactly.
- **Not published to a registry.** Projects copy `src/` in or install from git; updates don't flow
  automatically.
