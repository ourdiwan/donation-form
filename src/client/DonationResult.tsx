import { useEffect, useState, type ReactNode } from "react";
import { Chip, Link, Spinner } from "@heroui/react";

import type { DonateFormConfig } from "./config";
import { giftOutcome, giftPhrase, loadGiftView, type GiftView } from "./outcome";

export type DonationResultProps = {
  config: DonateFormConfig;
  /** Where "Try again" points after a failed payment. Default `/donate`. */
  donatePath?: string;
  /** A word of thanks above the donor's name, e.g. "Dhanvaad". */
  eyebrow?: string;
  className?: string;
};

/**
 * The thank-you page's body: reads the gift Stripe appended to the return URL and says whether it was
 * received, is processing (bank debit) or failed. Server rendering shows "Confirming…", since the query
 * string is read in the browser.
 */
export function DonationResult({ config, donatePath = "/donate", eyebrow, className }: DonationResultProps) {
  const [view, setView] = useState<GiftView>({ kind: "loading" });

  useEffect(() => {
    let active = true;
    void loadGiftView(config, window.location.search).then((next) => {
      if (active) setView(next);
    });
    return () => {
      active = false;
    };
  }, [config]);

  return (
    <div className={className ?? "flex flex-col items-center gap-4 text-center"}>
      <ResultBody view={view} config={config} donatePath={donatePath} eyebrow={eyebrow} />
    </div>
  );
}

function Intro({ eyebrow, title, lead }: { eyebrow?: string; title: string; lead: ReactNode }) {
  return (
    <div className="flex max-w-xl flex-col items-center gap-3">
      {eyebrow ? <p className="text-xs font-medium tracking-wider text-muted uppercase">{eyebrow}</p> : null}
      <h1 className="text-3xl font-semibold">{title}</h1>
      <p className="text-lg text-muted">{lead}</p>
    </div>
  );
}

function ResultBody({
  view,
  config,
  donatePath,
  eyebrow,
}: {
  view: GiftView;
  config: DonateFormConfig;
  donatePath: string;
  eyebrow?: string;
}) {
  const { settings } = config;
  if (view.kind === "loading") {
    return (
      <div role="status" className="flex flex-col items-center gap-4">
        <Spinner size="lg" />
        <p className="text-lg text-muted">Confirming your donation…</p>
      </div>
    );
  }
  if (view.kind === "missing") {
    return <Intro title="Nothing to show here" lead="We couldn't find a donation to confirm." />;
  }
  if (view.kind === "error") {
    return (
      <Intro
        title="We couldn't confirm your donation"
        lead={`${view.message} If you were charged, your receipt will still arrive by email.`}
      />
    );
  }

  const { donation } = view;
  const outcome = giftOutcome(donation);
  if (outcome === "failed") {
    return (
      <Intro
        title="Your donation didn't go through"
        lead={
          <>
            You haven't been charged.{" "}
            <Link href={donatePath} className="inline">
              Try again
            </Link>{" "}
            with another payment method, or email {settings.contactEmail} and we'll help you give.
          </>
        }
      />
    );
  }
  if (outcome === "processing") {
    return (
      <Intro
        title="Your donation is processing"
        lead="Bank payments can take a few business days to settle. We'll email your receipt once it clears."
      />
    );
  }
  return (
    <div className="flex flex-col items-center gap-6">
      <Intro
        eyebrow={eyebrow}
        title={`Thank you${donation.firstName ? `, ${donation.firstName}` : ""}`}
        lead={`${giftPhrase(donation, settings)} has been received. A receipt is on its way${donation.email ? ` to ${donation.email}` : ""}.`}
      />
      {donation.testMode ? (
        <Chip size="sm" variant="soft" color="warning">
          This was a test donation: no money was charged.
        </Chip>
      ) : null}
    </div>
  );
}
