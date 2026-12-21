import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Stripe, StripeAddressElement, StripeElements, StripeLinkAuthenticationElement } from "@stripe/stripe-js";
import { Alert, Button, Card, Fieldset, Form, Separator, Skeleton } from "@heroui/react";
import { Lock } from "lucide-react";
import clsx from "clsx";

import { donateButtonLabel } from "../shared/money";
import type { DonationFrequency, StripeMode } from "../shared/settings";
import {
  DonationError,
  donorMessage,
  loadStripeJs,
  reportDonationFailure,
  startCheckout,
  type FailureReport,
} from "./api";
import type { DonateFormConfig } from "./config";
import {
  applePayOption,
  confirmErrorMessage,
  addressLine,
  hasExpressMethods,
  isDonorFacingError,
  knownDetails,
  receiptDetails,
  returnUrl,
  stripeAppearance,
  type DonorProfile,
} from "./payment";

const cn = clsx;

type PaymentStepProps = {
  config: DonateFormConfig;
  publishableKey: string;
  amountInCents: number;
  frequency: DonationFrequency;
  mode: StripeMode;
  /** Passed to the server's `metadata` hook. */
  metadata?: Record<string, string>;
  /** What the page already knows about the donor; the form then asks only for the rest. */
  donor?: DonorProfile | null;
  /** Same-site path Stripe returns to after payment, e.g. `/donate/thank-you`. */
  returnPath: string;
  /** Back to the amount step; the parent remounts this component for a new amount. */
  onChangeDonation: () => void;
};

type Phase = "loading" | "ready" | "submitting" | "failed";

/** What the submit handler needs once Stripe is ready. */
type Ready = { stripe: Stripe; elements: StripeElements; clientSecret: string };

/** The email field (Stripe's Link Authentication Element), prefilled when we know the email. */
function mountEmailField(
  elements: StripeElements,
  node: HTMLElement,
  onEmail: (email: string) => void,
  email?: string,
) {
  const field = elements.create("linkAuthentication", email ? { defaultValues: { email } } : undefined);
  field.on("change", (event) => onEmail(event.value.email));
  field.mount(node);
  return field;
}

/** The billing name and address field, prefilled with whatever the profile holds. */
function mountAddressField(elements: StripeElements, node: HTMLElement, donor: DonorProfile | null) {
  const known = donor?.address ?? donor?.partialAddress;
  const field = elements.create("address", {
    mode: "billing",
    display: { name: "full" },
    ...(donor?.name || known
      ? {
          defaultValues: {
            ...(donor?.name ? { name: donor.name } : {}),
            ...(known?.country
              ? {
                  address: {
                    line1: known.line1 ?? undefined,
                    line2: known.line2 ?? undefined,
                    city: known.city ?? undefined,
                    state: known.state ?? undefined,
                    postal_code: known.postal_code ?? undefined,
                    country: known.country,
                  },
                }
              : {}),
          },
        }
      : {}),
  });
  field.mount(node);
  return field;
}

/**
 * The payment step of the donate form: our own form on Stripe's Payment Element. The edge function
 * creates a PaymentIntent for a one-time gift, or a Subscription whose first invoice's
 * PaymentIntent we confirm for a monthly one, and this component mounts Stripe's Elements in
 * Stripe's recommended order:
 *
 * - Express Checkout: Apple Pay, Google Pay and Link buttons (Apple Pay is told a monthly gift
 *   recurs);
 * - Link Authentication: the donor's email (receipt) and Link sign-in;
 * - Address (billing): the name and address the receipt is issued to;
 * - Payment Element: card, Link and the currency's bank debit (Canadian PAD or US ACH), for
 *   one-time and monthly gifts.
 *
 * Card and bank details never touch our code: each Element is a Stripe iframe. Confirmation
 * redirects to `returnPath?payment_intent=…` (normally `/donate/thank-you`), and the server's
 * webhook reports the gift to the project's hooks.
 */
export function PaymentStep({
  config,
  publishableKey,
  amountInCents,
  frequency,
  mode,
  metadata,
  donor: knownDonor = null,
  returnPath,
  onChangeDonation,
}: PaymentStepProps) {
  const expressRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const paymentRef = useRef<HTMLDivElement>(null);
  const readyRef = useRef<Ready | null>(null);
  const emailFieldRef = useRef<StripeLinkAuthenticationElement | null>(null);
  const addressFieldRef = useRef<StripeAddressElement | null>(null);
  const typedEmail = useRef("");

  /** The page's donor details, captured when this payment step starts. */
  const [donor, setDonor] = useState<DonorProfile | null>(null);
  // The latest values for the effect, without restarting the checkout when the page re-renders.
  const latest = useRef({ config, knownDonor, metadata });
  useEffect(() => {
    latest.current = { config, knownDonor, metadata };
  });
  const metadataKey = JSON.stringify(metadata ?? {});
  const { settings } = config;
  /** Which fields are on screen: everything the profile can't fill, plus whatever the donor edits. */
  const [showEmail, setShowEmail] = useState(false);
  const [showAddress, setShowAddress] = useState(false);

  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [expressAvailable, setExpressAvailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const expressNode = expressRef.current;
    const emailNode = emailRef.current;
    const addressNode = addressRef.current;
    const paymentNode = paymentRef.current;
    if (!expressNode || !emailNode || !addressNode || !paymentNode) return;

    let cancelled = false;
    const mounted: { destroy: () => void }[] = [];
    const fail = (message: string) => {
      if (cancelled) return;
      setError(message);
      setPhase("failed");
    };

    (async () => {
      const { config: cfg, knownDonor: profile, metadata: extra } = latest.current;
      // Stripe.js and the PaymentIntent load together.
      const [stripe, clientSecret] = await Promise.all([
        loadStripeJs(publishableKey),
        startCheckout(cfg, { amountInCents, frequency, mode, metadata: extra }),
      ]);
      if (cancelled) return;
      const known = knownDetails(profile);
      setDonor(profile);
      setShowEmail(!known.email);
      setShowAddress(!known.address);

      const elements = stripe.elements({
        clientSecret,
        appearance: stripeAppearance(cfg.stripeTheme),
        fonts: cfg.stripeTheme?.fonts ?? [],
        loader: "never",
      });

      const express = elements.create("expressCheckout", {
        buttonHeight: 48,
        buttonTheme: { applePay: "black", googlePay: "black" },
        buttonType: { applePay: "donate", googlePay: "donate" },
        layout: { maxColumns: 2, maxRows: 2, overflow: "auto" },
        paymentMethodOrder: ["apple_pay", "google_pay", "link"],
        // The wallet supplies the receipt's email, name and address.
        emailRequired: true,
        billingAddressRequired: true,
        business: { name: cfg.settings.orgName },
        applePay: applePayOption(amountInCents, frequency, window.location.href, cfg.settings.orgName),
      });
      // No wallets is fine: the Payment Element below still takes cards and bank debit.
      express.on("loaderror", () => {
        if (!cancelled) setExpressAvailable(false);
      });
      express.on("ready", (event) => {
        if (!cancelled) setExpressAvailable(hasExpressMethods(event.availablePaymentMethods));
      });
      express.on("confirm", async (event) => {
        setError(null);
        setPhase("submitting");
        const wallet = event.billingDetails;
        const { error: confirmError } = await stripe.confirmPayment({
          elements,
          clientSecret,
          confirmParams: {
            return_url: returnUrl(window.location.origin, returnPath),
            // The wallet's own name, email and address, passed on because the Payment Element
            // doesn't collect them (see `fields` below).
            ...(wallet
              ? {
                  payment_method_data: {
                    billing_details: {
                      name: wallet.name,
                      email: wallet.email,
                      address: {
                        line1: wallet.address.line1,
                        line2: wallet.address.line2 ?? undefined,
                        city: wallet.address.city,
                        state: wallet.address.state,
                        postal_code: wallet.address.postal_code,
                        country: wallet.address.country,
                      },
                    },
                  },
                }
              : {}),
          },
        });
        // Success redirects to the thank-you page; we only get here on an error.
        event.paymentFailed({ reason: "fail" });
        logStripeFailure(cfgFor(latest), {
          stage: "express",
          error: confirmError,
          clientSecret,
          amountInCents,
          frequency,
        });
        if (cancelled) return;
        setError(confirmErrorMessage(confirmError));
        setPhase("ready");
      });

      // Only the fields the profile can't fill are mounted; "Edit" mounts the rest later.
      const onEmail = (value: string) => {
        typedEmail.current = value;
      };
      const email = known.email ? null : mountEmailField(elements, emailNode, onEmail);
      const address = known.address ? null : mountAddressField(elements, addressNode, profile);
      emailFieldRef.current = email;
      addressFieldRef.current = address;
      const payment = elements.create("payment", {
        layout: { type: "accordion", defaultCollapsed: false, radios: "always", spacedAccordionItems: true },
        paymentMethodOrder: [...cfg.settings.paymentMethods],
        business: { name: cfg.settings.orgName },
        // Apple Pay and Google Pay live in the Express Checkout buttons above.
        wallets: { applePay: "never", googlePay: "never" },
        // The email and address Elements above already hold these; confirmPayment passes them,
        // so no method (PAD asked for the email again) repeats a field.
        fields: { billingDetails: { name: "never", email: "never", address: "never" } },
        // A known donor's email lets Link recognise them (a one-time code, no email field);
        // the phone prefills Link sign-up for donors who don't have Link yet.
        ...(profile
          ? {
              defaultValues: {
                billingDetails: {
                  name: profile.name ?? undefined,
                  email: profile.email ?? undefined,
                  phone: profile.phone ?? undefined,
                },
              },
            }
          : {}),
      });
      payment.on("ready", () => {
        if (cancelled) return;
        readyRef.current = { stripe, elements, clientSecret };
        setPhase((current) => (current === "loading" ? "ready" : current));
      });
      // Without email, address or payment fields the gift can't go through: offer a retry.
      const loadFailed = (event: { error?: unknown }) => {
        logStripeFailure(cfgFor(latest), {
          stage: "load",
          error: event.error ?? "Stripe Element failed to load",
          clientSecret,
          amountInCents,
          frequency,
        });
        fail(donorMessage(null));
      };
      email?.on("loaderror", loadFailed);
      address?.on("loaderror", loadFailed);
      payment.on("loaderror", loadFailed);

      mounted.push(express, payment, ...(email ? [email] : []), ...(address ? [address] : []));
      express.mount(expressNode);
      payment.mount(paymentNode);
    })().catch((caught: unknown) => {
      // Our own messages (a refused amount, no connection, the server's error, which it records itself) are
      // expected; anything else is a bug the team should hear about.
      if (!(caught instanceof DonationError))
        logStripeFailure(cfgFor(latest), { stage: "load", error: caught, amountInCents, frequency });
      fail(donorMessage(caught));
    });

    return () => {
      cancelled = true;
      readyRef.current = null;
      const later = [emailFieldRef.current, addressFieldRef.current].filter(
        (field): field is NonNullable<typeof field> => Boolean(field) && !mounted.includes(field!),
      );
      emailFieldRef.current = null;
      addressFieldRef.current = null;
      for (const element of [...mounted, ...later]) {
        try {
          element.destroy();
        } catch {
          // Stripe may already have torn it down (for example after a load error).
        }
      }
    };
  }, [publishableKey, amountInCents, frequency, mode, metadataKey, returnPath, attempt]);

  async function donate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ready = readyRef.current;
    if (!ready || phase !== "ready") return;
    setError(null);
    setPhase("submitting");
    try {
      // Validates every Element and shows Stripe's inline messages.
      const { error: submitError } = await ready.elements.submit();
      if (submitError) {
        logStripeFailure(cfgFor(latest), {
          stage: "submit",
          error: submitError,
          clientSecret: ready.clientSecret,
          amountInCents,
          frequency,
        });
        setError(confirmErrorMessage(submitError));
        setPhase("ready");
        return;
      }
      const typedAddress = addressFieldRef.current ? (await addressFieldRef.current.getValue()).value : null;
      const { error: confirmError } = await ready.stripe.confirmPayment({
        elements: ready.elements,
        clientSecret: ready.clientSecret,
        confirmParams: {
          return_url: returnUrl(window.location.origin, returnPath),
          // The receipt's details, stated outright so every method (PAD included) carries them:
          // what the donor typed, or what their profile holds.
          payment_method_data: { billing_details: receiptDetails(donor, typedEmail.current, typedAddress) },
        },
      });
      // Success redirects to the thank-you page; we only get here on an error.
      logStripeFailure(cfgFor(latest), {
        stage: "confirm",
        error: confirmError,
        clientSecret: ready.clientSecret,
        amountInCents,
        frequency,
      });
      setError(confirmErrorMessage(confirmError));
    } catch (caught) {
      // Stripe.js throws (rather than returns) integration errors; keep them visible.
      logStripeFailure(cfgFor(latest), {
        stage: "confirm",
        error: caught,
        clientSecret: ready.clientSecret,
        amountInCents,
        frequency,
      });
      setError(confirmErrorMessage(null));
    }
    setPhase("ready");
  }

  /** Shows the email and address fields, prefilled from the profile, for a donor who wants to change them. */
  function editDetails() {
    const ready = readyRef.current;
    // Mounting new Elements while a payment confirms would change what Stripe is reading.
    if (!ready || phase !== "ready") return;
    if (!emailFieldRef.current && emailRef.current) {
      emailFieldRef.current = mountEmailField(
        ready.elements,
        emailRef.current,
        (value) => {
          typedEmail.current = value;
        },
        donor?.email ?? undefined,
      );
    }
    if (!addressFieldRef.current && addressRef.current) {
      addressFieldRef.current = mountAddressField(ready.elements, addressRef.current, donor);
    }
    setShowEmail(true);
    setShowAddress(true);
  }

  function retry() {
    setError(null);
    setExpressAvailable(false);
    setPhase("loading");
    setAttempt((count) => count + 1);
  }

  const busy = phase === "loading" || phase === "submitting";

  return (
    <Form onSubmit={donate} validationBehavior="aria" aria-busy={busy} className="relative">
      {phase === "loading" ? <PaymentSkeleton /> : null}

      {phase === "failed" ? (
        <Alert status="danger" role="alert">
          <Alert.Indicator />
          <Alert.Content className="flex flex-col gap-4">
            <Alert.Description>{error}</Alert.Description>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button variant="primary" onPress={retry}>
                Try again
              </Button>
              <Button variant="outline" onPress={onChangeDonation}>
                Change donation
              </Button>
            </div>
          </Alert.Content>
        </Alert>
      ) : null}

      {/* The Elements stay mounted (hidden) while loading so Stripe can size its iframes. */}
      <div
        className={cn(
          phase === "loading" && "pointer-events-none absolute inset-x-0 top-0 opacity-0",
          phase === "failed" && "hidden",
        )}
      >
        <div ref={expressRef} />
        {expressAvailable ? (
          <div className="my-6 flex items-center gap-3">
            <Separator className="flex-1" />
            <p className="shrink-0 text-xs font-medium tracking-wider text-muted uppercase">Or pay another way</p>
            <Separator className="flex-1" />
          </div>
        ) : null}

        {donor && (!showEmail || !showAddress) ? (
          <GivingAs donor={donor} showEmail={!showEmail} showAddress={!showAddress} onEdit={editDetails} />
        ) : null}

        {/* Never pass `disabled` to these Fieldsets: a disabled HeroUI Fieldset wraps its children
            in a React Aria Provider, so toggling it remounts the divs below and throws away the
            Stripe iframes mounted in them. Stripe
            locks its own Elements while a payment confirms, and the Donate button is disabled. */}
        <Fieldset className={cn("flex min-w-0 flex-col gap-4", !showEmail && !showAddress && "hidden")}>
          <Fieldset.Legend className="sr-only">Your details</Fieldset.Legend>
          <div ref={emailRef} className={cn(!showEmail && "hidden")} />
          <div ref={addressRef} className={cn(!showAddress && "hidden")} />
        </Fieldset>

        <Fieldset className="mt-6 flex min-w-0 flex-col gap-3">
          <Fieldset.Legend>Payment</Fieldset.Legend>
          <div ref={paymentRef} />
        </Fieldset>

        {error && phase !== "failed" ? (
          <Alert status="danger" role="alert" className="mt-4">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{error}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}

        <Button type="submit" variant="primary" size="lg" fullWidth isDisabled={phase !== "ready"} className="mt-6">
          <Lock aria-hidden />
          {phase === "submitting" ? "Processing…" : donateButtonLabel(amountInCents, frequency, settings)}
        </Button>
      </div>
    </Form>
  );
}

/**
 * A failed payment the donor can't act on: logged, so the real cause shows in the console, and reported, so the
 * team hears about it. Stripe's own donor-facing errors (a declined card) are neither.
 */
function logStripeFailure(config: DonateFormConfig, report: FailureReport) {
  if (!report.error || isDonorFacingError(report.error)) return;
  console.error(`Donation ${report.stage} failed:`, report.error);
  reportDonationFailure(config, report);
}

const cfgFor = (latest: { current: { config: DonateFormConfig } }) => latest.current.config;

/** What the receipt will use for a known donor, in place of the fields we didn't need to show. Exported for tests. */
export function GivingAs({
  donor,
  showEmail,
  showAddress,
  onEdit,
}: {
  donor: DonorProfile;
  showEmail: boolean;
  showAddress: boolean;
  onEdit: () => void;
}) {
  return (
    <Card variant="secondary" className="mb-4">
      <Card.Content className="flex flex-row items-start justify-between gap-4">
        <div className="min-w-0 text-sm">
          <p className="truncate">
            Giving as <span className="font-semibold">{donor.name ?? donor.email}</span>
          </p>
          {/* Without a name the email is already the headline; don't say it twice. */}
          {showEmail && donor.email && donor.name ? <p className="truncate text-muted">{donor.email}</p> : null}
          {showAddress && donor.address ? <p className="text-muted">{addressLine(donor.address)}</p> : null}
        </div>
        <Button variant="ghost" size="sm" onPress={onEdit} className="shrink-0">
          Edit
        </Button>
      </Card.Content>
    </Card>
  );
}

function PaymentSkeleton() {
  return (
    <div role="status" aria-label="Loading secure payment form" className="flex flex-col gap-4">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-36 w-full" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  );
}
