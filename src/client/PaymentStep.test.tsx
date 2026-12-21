import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { testConfig } from "../test/fixtures";
import type { DonorProfile } from "./payment";
import { GivingAs, PaymentStep } from "./PaymentStep";

const base: DonorProfile = { name: null, email: "donor@example.com", phone: null, address: null, partialAddress: null };

describe("GivingAs", () => {
  it("leads with the name and lists the email under it", () => {
    render(<GivingAs donor={{ ...base, name: "Test Donor" }} showEmail showAddress={false} onEdit={() => {}} />);
    expect(screen.getByText("Test Donor")).toBeInTheDocument();
    expect(screen.getByText("donor@example.com")).toBeInTheDocument();
  });

  it("shows the email once when there is no name", () => {
    render(<GivingAs donor={base} showEmail showAddress={false} onEdit={() => {}} />);
    expect(screen.getAllByText("donor@example.com")).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------------------------------
 * Regression carried over from Our Diwan (2026-12-10): pressing Donate re-rendered the form in a way
 * that remounted the divs holding Stripe's iframes, so every gift failed. A fake Stripe records where
 * each Element was mounted and checks it is still on the page when the payment confirms.
 * -----------------------------------------------------------------------------------------------*/

type Handler = (event?: unknown) => void;
const mountedNodes = new Map<string, HTMLElement>();
const created: { kind: string; options: unknown }[] = [];
const confirmCalls: { paymentNodeStillOnPage: boolean; params: unknown }[] = [];
let confirmOutcome: "declined" | "throws" = "declined";

function fakeElement(kind: string) {
  const handlers: Record<string, Handler> = {};
  return {
    on: (name: string, handler: Handler) => {
      handlers[name] = handler;
    },
    mount: (node: HTMLElement) => {
      mountedNodes.set(kind, node);
      queueMicrotask(() => handlers.ready?.({ availablePaymentMethods: null }));
    },
    destroy: () => {},
    getValue: async () => ({ value: null }),
  };
}

const fakeStripe = {
  elements: () => ({
    create: (kind: string, options: unknown) => {
      created.push({ kind, options });
      return fakeElement(kind);
    },
    submit: async () => ({}),
  }),
  confirmPayment: async (options: { confirmParams: unknown }) => {
    const node = mountedNodes.get("payment");
    confirmCalls.push({
      paymentNodeStillOnPage: Boolean(node && document.contains(node)),
      params: options.confirmParams,
    });
    if (confirmOutcome === "throws") {
      throw Object.assign(new Error("We could not retrieve data from the specified Element."), {
        name: "IntegrationError",
      });
    }
    return { error: { type: "card_error", message: "Your card was declined." } };
  },
};

const reported = vi.fn();
const started = vi.fn();

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return {
    ...actual,
    loadStripeJs: async () => fakeStripe,
    startCheckout: async (_config: unknown, request: unknown) => {
      started(request);
      return "pi_test_secret_test";
    },
    reportDonationFailure: (_config: unknown, report: unknown) => reported(report),
  };
});

describe("PaymentStep submit", () => {
  beforeEach(() => {
    mountedNodes.clear();
    created.length = 0;
    confirmCalls.length = 0;
    confirmOutcome = "declined";
    reported.mockClear();
    started.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  async function donate(donor: DonorProfile | null, expectedMessage = "Your card was declined.") {
    const user = userEvent.setup();
    render(
      <PaymentStep
        config={testConfig({ publishableKey: "pk_test_x" })}
        publishableKey="pk_test_x"
        amountInCents={1500}
        frequency="monthly"
        mode="test"
        metadata={{ fundraiser: "spring" }}
        donor={donor}
        returnPath="/donate/thank-you"
        onChangeDonation={() => {}}
      />,
    );
    const button = await screen.findByRole("button", { name: "Donate $15.00 CAD monthly" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await screen.findByText(expectedMessage);
  }

  it("keeps Stripe's payment iframe on the page while a known donor's gift confirms", async () => {
    await donate({
      name: "Test Donor",
      email: "donor@example.com",
      address: { line1: "1 Test St", city: "Vancouver", state: "BC", postal_code: "V6B 0B9", country: "CA" },
    });
    expect(confirmCalls).toHaveLength(1);
    expect(confirmCalls[0].paymentNodeStillOnPage).toBe(true);
    expect(screen.getByText(/Giving as/)).toBeInTheDocument();
  });

  it("keeps every Stripe iframe on the page while a visitor's gift confirms", async () => {
    await donate(null);
    expect(confirmCalls[0].paymentNodeStillOnPage).toBe(true);
    for (const kind of ["payment", "linkAuthentication", "address"]) {
      expect(document.contains(mountedNodes.get(kind)!)).toBe(true);
    }
  });

  it("starts the gift with the page's metadata and the configured name and methods", async () => {
    await donate(null);
    expect(started).toHaveBeenCalledWith({
      amountInCents: 1500,
      frequency: "monthly",
      mode: "test",
      metadata: { fundraiser: "spring" },
    });
    const payment = created.find((c) => c.kind === "payment")!.options as Record<string, unknown>;
    expect(payment.paymentMethodOrder).toEqual(["card", "acss_debit", "link"]);
    expect(payment.business).toEqual({ name: "Acme Foundation" });
  });

  it("reports an error the donor can't fix, with the gift's client secret", async () => {
    confirmOutcome = "throws";
    await donate(null, "Your payment didn't go through. Please check your details and try again.");
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported.mock.calls[0][0]).toMatchObject({
      stage: "confirm",
      clientSecret: "pi_test_secret_test",
      amountInCents: 1500,
    });
  });

  it("never reports a declined card: that one is the donor's to fix", async () => {
    await donate(null);
    expect(reported).not.toHaveBeenCalled();
  });
});
