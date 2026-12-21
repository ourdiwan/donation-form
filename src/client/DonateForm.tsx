import { useState, type ReactNode } from "react";
import { Button, Card, Link } from "@heroui/react";

import { amountProblem, donationTotal } from "../shared/money";
import type { DonationFrequency } from "../shared/settings";
import { AmountStep } from "./AmountStep";
import { notSetUpMessage } from "./api";
import { DEFAULT_PRESETS, DEFAULT_RETURN_PATH, DEFAULT_SUGGESTED, stripeMode, type DonateFormConfig } from "./config";
import type { DonorProfile } from "./payment";
import { PaymentStep } from "./PaymentStep";

export type DonateFormProps = {
  /** The project's donation config (settings, publishable key, presets, theme, copy). */
  config: DonateFormConfig;
  /** Where the form sits, for analytics ("donate_page", "home", …). Default "donate_page". */
  placement?: string;
  /** Overrides the config's opening cadence for this instance. */
  defaultFrequency?: DonationFrequency;
  /** Preset amounts in cents for both cadences, overriding the config's for this instance. */
  presets?: readonly number[];
  /** The preset marked "Suggested" for this instance; null for none. */
  suggestedAmount?: number | null;
  /** Passed to the server's `metadata` hook (e.g. `{ fundraiser: "spring-drive" }`); the server decides. */
  metadata?: Record<string, string>;
  /** What the page knows about the donor (a signed-in user): the payment step then asks only for the rest. */
  donor?: DonorProfile | null;
  /** Same-site path Stripe returns to after payment. Default: the config's, else `/donate/thank-you`. */
  returnPath?: string;
  /** "card" (default) draws the form in its own card; "plain" sits inside a host's own panel. */
  appearance?: "card" | "plain";
  className?: string;
};

/**
 * The donate form. Two steps: choose the gift, then pay with our own form on Stripe's Payment Element
 * (`PaymentStep`). The amount and cadence are fixed once the payment step opens, because they define the
 * PaymentIntent (or the monthly Subscription); "Change donation" goes back and the next step starts afresh.
 *
 * Safe to server-render: Stripe.js loads only when a donor continues to payment. Every instance is
 * independent, so a page can hold more than one. Render `PaymentModeBanner` on pages that embed it.
 */
export function DonateForm({
  config,
  placement = "donate_page",
  defaultFrequency,
  presets,
  suggestedAmount,
  metadata,
  donor,
  returnPath,
  appearance = "card",
  className,
}: DonateFormProps) {
  const { settings } = config;
  const mode = stripeMode(config);
  const presetsFor = (which: DonationFrequency) => presets ?? (config.presets ?? DEFAULT_PRESETS)[which];
  const suggestedFor = (which: DonationFrequency) =>
    suggestedAmount === undefined ? (presets ? null : (config.suggested ?? DEFAULT_SUGGESTED)[which]) : suggestedAmount;

  // null until the donor chooses: the cadence and amount then follow the defaults.
  const [frequencyChoice, setFrequencyChoice] = useState<DonationFrequency | null>(null);
  const [amountChoice, setAmountChoice] = useState<number | null>(null);
  const frequency = frequencyChoice ?? defaultFrequency ?? config.defaultFrequency ?? "monthly";
  const amountInCents = amountChoice ?? suggestedFor(frequency) ?? presetsFor(frequency)[0] ?? 0;
  const [step, setStep] = useState<"amount" | "payment">("amount");
  const [error, setError] = useState<string | null>(null);

  function changeAmount(cents: number) {
    setAmountChoice(cents);
    setFrequencyChoice(frequency);
    setError(null);
  }

  function changeFrequency(next: DonationFrequency) {
    // A chosen chip follows the cadence to its suggestion; a typed amount is the donor's and stays.
    if (
      amountChoice !== null &&
      presetsFor(frequency).includes(amountChoice) &&
      (!presetsFor(next).includes(amountChoice) || (!presets && amountChoice === suggestedFor(frequency)))
    ) {
      setAmountChoice(null);
    }
    setFrequencyChoice(next);
    setError(null);
  }

  function continueToPayment() {
    const problem = amountProblem(amountInCents, settings);
    if (problem) return setError(problem);
    if (!mode) return setError(notSetUpMessage(config));
    setError(null);
    setStep("payment");
    config.onEvent?.("Donation Checkout Started", {
      amount: amountInCents / 100,
      frequency,
      currency: settings.currency.toUpperCase(),
      placement,
    });
  }

  const card = appearance === "card";
  const contact = (
    <Link href={`mailto:${settings.contactEmail}`} className="inline">
      {settings.contactEmail}
    </Link>
  );

  if (step === "payment" && mode && config.publishableKey) {
    return (
      <Frame card={card} className={className}>
        <Card variant="secondary" className="mb-6">
          <Card.Content className="flex flex-row items-center justify-between gap-3">
            <div>
              <p className="text-sm text-muted">
                {frequency === "monthly" ? "Your monthly donation" : "Your donation"}
              </p>
              <p className="text-xl font-semibold">{donationTotal(amountInCents, settings)}</p>
            </div>
            <Button variant="ghost" size="sm" onPress={() => setStep("amount")} className="shrink-0">
              Change donation
            </Button>
          </Card.Content>
        </Card>

        <PaymentStep
          key={`${frequency}-${amountInCents}`}
          config={config}
          publishableKey={config.publishableKey}
          amountInCents={amountInCents}
          frequency={frequency}
          mode={mode}
          metadata={metadata}
          donor={donor}
          returnPath={returnPath ?? config.returnPath ?? DEFAULT_RETURN_PATH}
          onChangeDonation={() => setStep("amount")}
        />

        <div className="mt-4 text-center text-xs text-muted">
          {config.copy?.paymentNote ??
            "Payment is processed securely by Stripe; we never see or store your card details. Your receipt is issued to the name and address you enter above."}
        </div>
      </Frame>
    );
  }

  return (
    <Frame card={card} className={className}>
      <AmountStep
        settings={settings}
        presets={presetsFor(frequency)}
        suggested={suggestedFor(frequency) ?? undefined}
        frequency={frequency}
        amountInCents={amountInCents}
        error={error}
        labels={{
          giveOnce: config.copy?.giveOnce ?? "Give once",
          giveMonthly: config.copy?.giveMonthly ?? "Give monthly",
        }}
        note={
          config.copy?.amountNote ?? (
            <>You will receive an email receipt for every gift. Questions about your gift? Email {contact}.</>
          )
        }
        onFrequencyChange={changeFrequency}
        onAmountChange={changeAmount}
        onContinue={continueToPayment}
      />
    </Frame>
  );
}

/** "card" draws the form in a HeroUI Card; "plain" leaves the host's own panel around it. */
function Frame({ card, className, children }: { card: boolean; className?: string; children: ReactNode }) {
  if (!card) return <div className={className}>{children}</div>;
  return (
    <Card className={className}>
      <Card.Content>{children}</Card.Content>
    </Card>
  );
}
