# Donation form

Our Diwan's `/donate` form, extracted so other projects can reuse it: amount step (once or monthly, preset
amounts, typed amount), then our own payment form on Stripe's Elements (Apple Pay, Google Pay and Link
buttons; email; billing address; card, Link and bank debit), and a thank-you page that confirms the gift.

- **Client** (`src/client`): React 19 + HeroUI v3 (open-source `@heroui/react`). Safe to server-render;
  Stripe.js loads only when a donor continues to payment.
- **Server** (`src/server`): one request handler for a Cloudflare Worker (Web-standard `Request`/`Response`,
  so it runs anywhere). Creates PaymentIntents and monthly Subscriptions, reads a gift's status back, takes
  failure reports and Stripe webhooks, and passes gifts to your hooks.
- **Shared** (`src/shared`): the settings both sides read (organization, contact email, currency, limits,
  payment methods) and the money formatting.
- **Example** (`example/`): a Worker that server-renders `/donate` and `/donate/thank-you` and mounts the API.

Not plug-and-play on purpose: copy it into a project (or install from git) and adjust.

## Using it in a project

### 1. Bring the code in

Either copy `src/` into the project (e.g. as `src/donate/`), or install from git:

```bash
npm install github:ourdiwan/donation-form
```

and import `@ourdiwan/donation-form/client`, `/server` and `/shared`. The package ships TypeScript source,
so the project's bundler (Vite, wrangler) compiles it. Peer dependencies: `react`, `react-dom`,
`@heroui/react`, `@heroui/styles`, `lucide-react`, `@stripe/stripe-js` (client) and `stripe` (server).

The project's stylesheet must let Tailwind see the form's classes:

```css
@import "tailwindcss";
@source "../node_modules/@ourdiwan/donation-form/src/client"; /* or wherever you copied it */
@import "@heroui/styles";
```

### 2. Write the config (brand and money rules)

One file, imported by both the page and the Worker. See `example/donation.config.ts`.

```ts
import { defineDonationSettings } from "@ourdiwan/donation-form/shared";

export const donationSettings = defineDonationSettings({
  orgName: "Acme Foundation", // Stripe descriptions, Apple Pay label, "Monthly donation to …"
  contactEmail: "give@acme.org", // shown in errors and the form's note
  currency: "usd", // "cad" (default) or "usd"; the Stripe account must accept it
  // optional: locale, minCents (500), maxCents (2_000_000), paymentMethods, monthlyProductId
});
```

The page's config adds the publishable key and the look:

| Field                                      | What it does                                                                              |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `settings`                                 | The shared settings above.                                                                |
| `publishableKey`                           | `pk_test_…` or `pk_live_…`; the prefix sets the mode. Missing: "donations aren't set up". |
| `endpoint`                                 | Where the handler is mounted. Default `/api/donate`.                                      |
| `presets`, `suggested`, `defaultFrequency` | Preset amounts per cadence (cents), the suggested one, the opening cadence.               |
| `returnPath`                               | Same-site path Stripe returns to. Default `/donate/thank-you`.                            |
| `stripeTheme`                              | Hex colours, font and radius for Stripe's fields (they can't read your CSS).              |
| `copy`                                     | `amountNote`, `paymentNote`, `giveOnce`, `giveMonthly`.                                   |
| `onEvent`                                  | Analytics: called with `"Donation Checkout Started"`.                                     |

Everything else is branded the HeroUI way: set the theme variables (`--accent`, `--background`,
`--foreground`, `--radius`, …) in your stylesheet. See `example/theme.css`.

Payment methods default by currency: **CAD** → card, Canadian pre-authorized debit (`acss_debit`), Link;
**USD** → card, US bank account (`us_bank_account`), Link. Apple Pay and Google Pay ride on `card`. Trim the
list to what the Stripe account has turned on, or checkout fails.

### 3. Render the pages

```tsx
import { DonateForm, DonationResult, PaymentModeBanner } from "@ourdiwan/donation-form/client";

<PaymentModeBanner config={config} />            // says "test mode" / "not set up"; nothing when live
<DonateForm config={config} />                   // /donate
<DonateForm config={config} appearance="plain" placement="home" metadata={{ campaign: "spring" }} />
<DonationResult config={config} />               // /donate/thank-you
```

`DonateForm` props: `config`, `placement`, `defaultFrequency`, `presets`, `suggestedAmount`, `metadata`
(sent to your server's `metadata` hook), `donor` (a signed-in user's name, email and address: the form
then asks only for the rest), `returnPath`, `appearance` (`"card"` or `"plain"`), `className`.

Pass the publishable key from the Worker's env into the server-rendered HTML (see `example/worker.ts`),
so one build serves test keys on previews and live keys in production.

### 4. Mount the handler in the Worker

```ts
import { createDonationHandler } from "@ourdiwan/donation-form/server";

const donations = createDonationHandler({
  settings: donationSettings,
  secrets: {
    testSecretKey: env.STRIPE_TEST_SECRET_KEY,
    liveSecretKey: env.STRIPE_LIVE_SECRET_KEY,
    testWebhookSecret: env.STRIPE_TEST_WEBHOOK_SECRET,
    liveWebhookSecret: env.STRIPE_LIVE_WEBHOOK_SECRET,
  },
  liveOrigins: ["https://acme.org", "https://www.acme.org"], // only these may take real money
  allowedOrigins: [own, "http://localhost:5173"], // test gifts: previews, local dev
  hooks: {
    metadata: async (request) => ({ campaign: request.clientMetadata.campaign ?? "general" }),
    onDonation: async (event) => {
      /* write to your database, keyed on event.eventId or the gift's key */
    },
    onFailure: async (failure) => {
      /* alert the team */
    },
  },
});

export default {
  async fetch(request, env) {
    return (await donations.handle(request)) ?? renderYourPages(request, env);
  },
};
```

Routes, under `basePath` (default `/api/donate`): `POST /checkout`, `GET /status`, `POST /failure`,
`POST /webhook`.

`onDonation` receives `donation.paid`, `donation.pending` (bank debit settling), `donation.failed`,
`renewal.paid`, `renewal.failed` and `subscription.changed` (cancelled, set to end, resumed, new amount).
Stripe retries webhooks, so a hook may see the same event twice: key writes on `eventId`. A hook that
throws answers 500 and Stripe retries.

Receipts: by default the handler sets `receipt_email` on each live paid gift, and Stripe emails its
receipt. For monthly renewals, turn on **Settings → Customer emails → Successful payments** in Stripe. Send
your own receipts instead with `stripeReceipts: false` and `onDonation`.

### 5. Stripe set-up (per project, per mode)

1. Get the publishable and secret keys (Developers → API keys). A restricted key (`rk_…`) works if it can
   write PaymentIntents, Customers, Subscriptions and Products.
2. Turn on the payment methods you list (Settings → Payment methods).
3. Add a webhook endpoint at `https://<site>/api/donate/webhook` for: `payment_intent.succeeded`,
   `payment_intent.processing`, `payment_intent.payment_failed`, `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated`, `customer.subscription.deleted`. Copy its signing secret.
4. Store the secrets on the Worker:

```bash
npx wrangler secret put STRIPE_LIVE_SECRET_KEY
```

```bash
npx wrangler secret put STRIPE_LIVE_WEBHOOK_SECRET
```

and the publishable key as a plain var (`vars` in `wrangler.jsonc`). Locally, use `.dev.vars`. 5. For Apple Pay on a live domain, register the domain in Stripe (Settings → Payment method domains).

## Running the example

```bash
npm install
```

```bash
cp example/.dev.vars.example example/.dev.vars   # then add your Stripe test keys
```

```bash
npm run dev    # builds the browser bundle, then wrangler dev on http://localhost:8787/donate
```

Use Stripe's test card `4242 4242 4242 4242`. For webhooks locally:

```bash
stripe listen --forward-to localhost:8787/api/donate/webhook
```

## Checks

```bash
npm run check   # typecheck, lint, tests, build
```

## What changed from Our Diwan's form

Kept: the two steps, the Stripe flow and Element order, Apple Pay's recurring request, the payment
methods, the safe return URL, error wording and failure reporting, the regression test for Stripe's
iframes. Changed: brand, currency (CAD or USD), limits and copy come from config; HeroUI Pro's Segment is
HeroUI's open-source `ToggleButtonGroup`; Supabase edge functions became one Worker handler with hooks.
Left out (see `src/docs/backlog.md`): member sessions, raising a monthly gift, fundraiser credit,
database recording and Customer.io.
