import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Chip, Form, InputGroup, TextField, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { ChevronRight } from "lucide-react";

import { currencySymbol, formatAmountField, formatMoney, parseAmountDraft } from "../shared/money";
import type { DonationFrequency, DonationSettings } from "../shared/settings";

type AmountStepProps = {
  settings: DonationSettings;
  /** Preset amounts in cents, shown as buttons. */
  presets: readonly number[];
  /** The preset marked "Suggested", if any. */
  suggested?: number;
  frequency: DonationFrequency;
  amountInCents: number;
  error: string | null;
  labels: { giveOnce: string; giveMonthly: string };
  /** The note under the button: who receives the gift, receipts, how to reach you. */
  note: ReactNode;
  onFrequencyChange: (frequency: DonationFrequency) => void;
  onAmountChange: (amountInCents: number) => void;
  onContinue: () => void;
};

const CURRENCY_NAME: Record<string, string> = { cad: "Canadian dollars", usd: "US dollars" };

/**
 * Step one of the donate form: once or monthly (a single-selection ToggleButtonGroup), then a preset
 * (ToggleButton) or a typed amount (TextField with an InputGroup).
 */
export function AmountStep({
  settings,
  presets,
  suggested,
  frequency,
  amountInCents,
  error,
  labels,
  note,
  onFrequencyChange,
  onAmountChange,
  onContinue,
}: AmountStepProps) {
  // Unique per form, so several donate forms can share a page.
  const id = useId();
  const errorId = `${id}-amount-error`;
  // The typed text while the field is focused; null shows the formatted amount.
  const [draft, setDraft] = useState<string | null>(null);
  const [typed, setTyped] = useState(!presets.includes(amountInCents));

  function choosePreset(cents: number) {
    setDraft(null);
    setTyped(false);
    onAmountChange(cents);
  }

  function editAmount(value: string) {
    const parsed = parseAmountDraft(value);
    setDraft(parsed.draft);
    setTyped(true);
    onAmountChange(parsed.cents);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onContinue();
  }

  const displayValue = draft ?? formatAmountField(amountInCents, settings);

  return (
    <Form onSubmit={submit} validationBehavior="aria" className="flex flex-col gap-6">
      <ToggleButtonGroup
        aria-label="Donation frequency"
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={new Set([frequency])}
        onSelectionChange={(keys) => {
          const [next] = [...keys];
          if (next === "one_time" || next === "monthly") onFrequencyChange(next);
        }}
        size="lg"
        fullWidth
      >
        <ToggleButton id="one_time" className="flex-1">
          {labels.giveOnce}
        </ToggleButton>
        <ToggleButton id="monthly" className="flex-1">
          {labels.giveMonthly}
        </ToggleButton>
      </ToggleButtonGroup>

      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-4 gap-2 sm:gap-3">
          {presets.map((preset) => (
            <div key={preset} className="flex min-w-0 flex-col items-center gap-1.5">
              <ToggleButton
                isSelected={!typed && amountInCents === preset}
                onChange={() => choosePreset(preset)}
                className="w-full"
              >
                {formatMoney(preset, settings)}
              </ToggleButton>
              {preset === suggested ? (
                <Chip size="sm" variant="soft" color="accent">
                  Suggested
                </Chip>
              ) : null}
            </div>
          ))}
        </div>

        <TextField
          aria-label={`Donation amount in ${CURRENCY_NAME[settings.currency] ?? settings.currency.toUpperCase()}`}
          aria-describedby={error ? errorId : undefined}
          value={displayValue}
          onChange={editAmount}
          onFocus={() => setDraft(displayValue)}
          onBlur={() => setDraft(null)}
          isInvalid={Boolean(error)}
          validationBehavior="aria"
          autoComplete="off"
          fullWidth
        >
          <InputGroup fullWidth className="h-auto">
            <InputGroup.Prefix className="text-4xl font-light">{currencySymbol(settings)}</InputGroup.Prefix>
            {/* A zero basis (it still grows) so the input's intrinsic width can't widen a narrow column. */}
            <InputGroup.Input
              inputMode="decimal"
              placeholder="0.00"
              className="my-2 h-auto w-0 min-w-0 text-center text-4xl font-light tabular-nums"
            />
            {frequency === "monthly" ? <InputGroup.Suffix className="text-lg text-muted">/mo</InputGroup.Suffix> : null}
          </InputGroup>
        </TextField>
      </div>

      {error ? (
        <Alert status="danger" role="alert" id={errorId}>
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{error}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-4">
        <Button type="submit" variant="primary" size="lg" fullWidth>
          Continue to payment
          <ChevronRight aria-hidden />
        </Button>
        <div className="text-center text-xs text-muted">{note}</div>
      </div>
    </Form>
  );
}
