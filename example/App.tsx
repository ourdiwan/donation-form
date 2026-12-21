import { DonateForm, DonationResult, PaymentModeBanner } from "../src/client";
import { donationConfig } from "./donation.config";

/** The demo site's two pages, rendered on the Worker and hydrated in the browser. */
export function App({ path, publishableKey }: { path: string; publishableKey: string | undefined }) {
  const config = donationConfig(publishableKey);
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl flex-col gap-6 px-4 py-10">
      <PaymentModeBanner config={config} />
      {path === "/donate/thank-you" ? (
        <DonationResult config={config} eyebrow="With gratitude" />
      ) : (
        <>
          <header className="flex flex-col gap-2 text-center">
            <h1 className="text-3xl font-semibold">Support Acme Foundation</h1>
            <p className="text-muted">Every gift goes straight to our programs.</p>
          </header>
          <DonateForm config={config} />
        </>
      )}
    </main>
  );
}
