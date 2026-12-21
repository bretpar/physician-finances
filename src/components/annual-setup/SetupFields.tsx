/** Small shared inputs for the Annual Financial Setup wizard pages. Presentation only. */
import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export const setupMoney = (v: number, digits = 0) =>
  (Number(v) || 0).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });

export const SETUP_FREQUENCIES: Array<{ value: string; label: string }> = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every two weeks" },
  { value: "semimonthly", label: "Twice a month" },
  { value: "monthly", label: "Monthly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "annual", label: "Yearly" },
  { value: "custom", label: "Custom number of days" },
];
export const setupFrequencyLabel = (v: string) => SETUP_FREQUENCIES.find((f) => f.value === v)?.label ?? v ?? "—";

export const SETUP_INCOME_TYPE_LABEL: Record<string, string> = { w2: "W-2 employer", "1099": "1099 business", k1: "K-1 business", other: "Other income" };

export function Field({ label, hint, children, htmlFor, className }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function MoneyField({ label, value, onChange, hint, disabled, testId }: {
  label: string; value: number; onChange: (v: number) => void; hint?: ReactNode; disabled?: boolean; testId?: string;
}) {
  const id = useId();
  return (
    <Field label={label} hint={hint} htmlFor={id}>
      <div className="relative">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
        <Input
          id={id}
          data-testid={testId}
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          className="pl-7"
          disabled={disabled}
          placeholder="0"
          value={value > 0 ? value : ""}
          onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))}
        />
      </div>
    </Field>
  );
}

export function PreviewRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("text-right text-card-foreground", strong ? "font-semibold" : "font-medium")}>{value}</span>
    </div>
  );
}

/** One expandable company section. */
export function SourceSection({ title, subtitle, summary, defaultOpen, children, testId, compact }: {
  title: string; subtitle: string; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode; testId?: string;
  /** Tighter spacing for pages made of several collapsible groups. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="glass-card rounded-xl" data-testid={testId}>
      <CollapsibleTrigger className={cn("flex w-full items-center justify-between gap-3 rounded-xl text-left", compact ? "p-3" : "p-4")}>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-card-foreground">{title || "Unnamed income"}</span>
          <span className="block text-xs text-muted-foreground">{subtitle}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {summary && <span className="text-right text-xs font-medium text-muted-foreground">{summary}</span>}
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className={cn("border-t border-border", compact ? "space-y-2.5 p-3" : "space-y-4 p-4")}>{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A collapsible group of fields inside a company section. Its one-line summary stays visible when closed. */
export function SetupSubsection({ title, summary, defaultOpen, children, testId }: {
  title: string; summary?: string; defaultOpen?: boolean; children: ReactNode; testId?: string;
}) {
  const [open, setOpen] = useState(!!defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border border-border" data-testid={testId}>
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left">
        <span className="shrink-0 text-sm font-medium text-card-foreground">{title}</span>
        <span className="flex min-w-0 items-center gap-2">
          {summary && <span className="truncate text-right text-xs text-muted-foreground">{summary}</span>}
          <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 border-t border-border p-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}
