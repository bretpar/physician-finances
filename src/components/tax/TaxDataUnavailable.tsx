import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Shown in place of a tax amount or recommendation when a saved record failed
 * to load. A failed request is not "no records", so nothing is calculated and
 * no $0 is shown — only a retry.
 */
export default function TaxDataUnavailable({
  subject = "Your tax figures",
  detail = "Some of your saved records couldn't be loaded, so no amount is shown.",
  onRetry,
  className,
  testId = "tax-data-unavailable",
}: {
  subject?: string;
  detail?: string;
  onRetry: () => void;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={cn("rounded-lg border border-border bg-card p-4 space-y-2", className)} role="alert" data-testid={testId}>
      <p className="text-sm font-medium text-foreground flex items-start gap-2">
        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-warning" />
        <span>{subject} {subject.endsWith("s") ? "aren't" : "isn't"} available right now.</span>
      </p>
      <p className="text-xs text-muted-foreground">{detail}</p>
      <Button type="button" size="sm" variant="outline" onClick={onRetry} data-testid={`${testId}-retry`}>
        Try again
      </Button>
    </div>
  );
}
