import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ rpc: vi.fn(), tables: [] as string[] }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: db.rpc,
    from: (table: string) => {
      db.tables.push(table);
      const query: any = {
        select: () => query, eq: () => query, is: () => query,
        maybeSingle: async () => ({ data: { id: "shared", name: "Clinic", organization_id: "org" }, error: null }),
        limit: async () => ({ data: [], error: null }),
      };
      return query;
    },
  },
}));
import { applyApprovedCompanyRemovals } from "@/hooks/useAnnualSetup";

beforeEach(() => {
  db.tables.length = 0;
  db.rpc.mockReset().mockResolvedValue({ data: "closure", error: null });
});

it("closes a shared company after approval without relying on invisible member records", async () => {
  const result = await applyApprovedCompanyRemovals([{ companyId: "shared", companyName: "Clinic", closeOn: "2027-01-01" }], { canClose: true });
  expect(db.rpc).toHaveBeenCalledWith("close_company", { _company_id: "shared", _closed_on: "2027-01-01" });
  expect(result).toEqual({ deleted: [], closed: [{ name: "Clinic", closeOn: "2027-01-01" }], kept: [] });
  expect(db.tables).toEqual(["companies", "company_closure_periods"]);
});

it("reports a refused closure without deleting the company or its records", async () => {
  db.rpc.mockResolvedValue({ data: null, error: { message: "Not authorized" } });
  const result = await applyApprovedCompanyRemovals([{ companyId: "shared", companyName: "Clinic", closeOn: "2027-01-01" }], { canClose: true });
  expect(result.deleted).toEqual([]);
  expect(result.closed).toEqual([]);
  expect(result.kept).toHaveLength(1);
});