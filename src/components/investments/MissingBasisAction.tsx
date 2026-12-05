import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useUpdateStockTransaction } from "@/hooks/useStocks";
import { useUpdatePersonalIncome } from "@/hooks/usePersonalIncome";
import type { InvestmentRecord } from "@/lib/investmentCalculation";

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n);

/**
 * Lets the user complete a legacy sale that has no cost basis or realized
 * gain. Only the fields the user confirms here are saved; proceeds, date and
 * every other value on the record stay as recorded.
 */
export function MissingBasisAction({ record }: { record: InvestmentRecord }) {
  const [open, setOpen] = useState(false);
  const [basis, setBasis] = useState("");
  const updateStock = useUpdateStockTransaction();
  const updatePersonal = useUpdatePersonalIncome();
  const proceeds = record.proceeds ?? 0;
  const parsed = basis.trim() === "" ? null : Number(basis);
  const valid = parsed != null && Number.isFinite(parsed) && parsed >= 0;
  const gain = valid ? Math.round((proceeds - parsed!) * 100) / 100 : null;
  const pending = updateStock.isPending || updatePersonal.isPending;

  const save = () => {
    if (!valid || gain == null) return;
    const done = { onSuccess: () => { setOpen(false); setBasis(""); } };
    if (record.ledger === "stock") updateStock.mutate({ id: record.id, cost_basis: parsed!, gain_loss: gain }, done);
    else updatePersonal.mutate({ id: record.id, cost_basis: parsed!, realized_gain_loss: gain } as any, done);
  };

  return (
    <>
      <Button size="sm" variant="outline" className="h-7" onClick={() => setOpen(true)}>Add cost basis</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Add cost basis</DialogTitle>
            <DialogDescription>
              {record.label} — proceeds {money(proceeds)}. Enter what you originally paid, from your brokerage statement or Form 1099-B.
            </DialogDescription>
          </DialogHeader>
          <div>
            <Label htmlFor="missing-basis-input" className="text-xs text-muted-foreground mb-1 block">Cost basis</Label>
            <Input id="missing-basis-input" type="number" min="0" step="0.01" placeholder="0.00" value={basis} onChange={(e) => setBasis(e.target.value)} />
            {gain != null && (
              <p className="mt-2 text-xs text-muted-foreground">
                Realized {gain < 0 ? "loss" : "gain"}: <span className="font-medium text-foreground">{money(Math.abs(gain))}</span>
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={!valid || pending}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
