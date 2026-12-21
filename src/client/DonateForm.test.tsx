import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { testConfig, usdSettings } from "../test/fixtures";
import { DonateForm } from "./DonateForm";

Element.prototype.getAnimations ??= () => [];

const chips = () => screen.getAllByRole("button", { name: /^\$[\d,]+$/ }).map((b) => b.textContent);

describe("DonateForm", () => {
  it("opens on monthly, with its four chips and $35 suggested", () => {
    render(<DonateForm config={testConfig()} />);
    expect(screen.getByRole("radio", { name: "Give monthly" })).toBeChecked();
    expect(chips()).toEqual(["$15", "$35", "$75", "$150"]);
    expect(screen.getByRole("button", { name: "$35" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Suggested")).toBeInTheDocument();
    expect(screen.getByText("/mo")).toBeInTheDocument();
  });

  it("switches to the one-time chips and their suggestion, and keeps a typed amount", async () => {
    const user = userEvent.setup();
    render(<DonateForm config={testConfig()} />);
    await user.click(screen.getByRole("radio", { name: "Give once" }));
    expect(chips()).toEqual(["$20", "$50", "$200", "$1,000"]);
    expect(screen.getByRole("button", { name: "$50" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText("/mo")).not.toBeInTheDocument();
    const amount = screen.getByLabelText("Donation amount in Canadian dollars");
    await user.clear(amount);
    await user.type(amount, "40");
    await user.click(screen.getByRole("radio", { name: "Give monthly" }));
    expect(amount).toHaveValue("40.00");
  });

  it("takes presets, suggestion, cadence and labels from the config and props", () => {
    render(
      <DonateForm
        config={testConfig({
          copy: { giveOnce: "One gift", giveMonthly: "Every month" },
          defaultFrequency: "one_time",
        })}
        presets={[1100, 2600, 5100]}
        suggestedAmount={2600}
      />,
    );
    expect(chips()).toEqual(["$11", "$26", "$51"]);
    expect(screen.getByRole("button", { name: "$26" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("radio", { name: "One gift" })).toBeChecked();
  });

  it("can show no suggested preset", () => {
    render(<DonateForm config={testConfig()} presets={[1100, 2600]} suggestedAmount={null} />);
    expect(screen.queryByText("Suggested")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "$11" })).toHaveAttribute("aria-pressed", "true");
  });

  it("speaks the configured currency", () => {
    render(<DonateForm config={testConfig({ settings: usdSettings })} />);
    expect(screen.getByLabelText("Donation amount in US dollars")).toBeInTheDocument();
  });

  it("keeps two forms on one page independent", async () => {
    const user = userEvent.setup();
    render(
      <>
        <section aria-label="first">
          <DonateForm config={testConfig()} />
        </section>
        <section aria-label="second">
          <DonateForm config={testConfig()} appearance="plain" />
        </section>
      </>,
    );
    const first = within(screen.getByRole("region", { name: "first" }));
    const second = within(screen.getByRole("region", { name: "second" }));
    expect(first.getByLabelText(/Donation amount/).id).not.toBe(second.getByLabelText(/Donation amount/).id);
    await user.click(second.getByRole("button", { name: "$75" }));
    expect(second.getByRole("button", { name: "$75" })).toHaveAttribute("aria-pressed", "true");
    expect(first.getByRole("button", { name: "$35" })).toHaveAttribute("aria-pressed", "true");
  });

  it("checks the amount, then says so when there's no publishable key", async () => {
    const user = userEvent.setup();
    render(<DonateForm config={testConfig()} />);
    const input = screen.getByLabelText("Donation amount in Canadian dollars");
    await user.clear(input);
    await user.type(input, "2");
    await user.click(screen.getByRole("button", { name: /Continue to payment/ }));
    expect(screen.getByRole("alert")).toHaveTextContent("$5 or more");
    expect(input).toHaveAttribute("aria-describedby", screen.getByRole("alert").id);

    await user.click(screen.getByRole("button", { name: "$150" }));
    await user.click(screen.getByRole("button", { name: /Continue to payment/ }));
    expect(screen.getByRole("alert")).toHaveTextContent("aren't set up here yet. Please email give@acme.test");
  });

  it("reports the checkout start to analytics and opens the payment step", async () => {
    const user = userEvent.setup();
    const onEvent = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    render(<DonateForm config={testConfig({ publishableKey: "pk_test_x", onEvent })} placement="home" />);
    await user.click(screen.getByRole("button", { name: /Continue to payment/ }));
    expect(onEvent).toHaveBeenCalledWith("Donation Checkout Started", {
      amount: 35,
      frequency: "monthly",
      currency: "CAD",
      placement: "home",
    });
    expect(screen.getByText("Your monthly donation")).toBeInTheDocument();
    expect(screen.getByText("$35.00 CAD")).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
