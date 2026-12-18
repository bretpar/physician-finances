import { describe, expect, it } from "vitest";
import { describeActivationFailure, plannerApprovalAllowed, plannerApprovalTitle } from "@/lib/annualSetupApproval";

describe("Annual Setup approval uses the Income Planner entitlement", () => {
  it("permits an entitled approval", () => {
    expect(plannerApprovalAllowed("allowed")).toBe(true);
    expect(plannerApprovalTitle("allowed")).toBeUndefined();
  });

  it("blocks a non-entitled approval and reports why without changing anything", () => {
    expect(plannerApprovalAllowed("denied")).toBe(false);
    expect(plannerApprovalTitle("denied")).toBe("Income Planner access is required to approve a plan");
    expect(describeActivationFailure({ code: "42501", message: "Income Planner access is required to approve this plan." })).toMatchObject({
      code: "not_authorized",
      message: "Income Planner access is required to approve this plan. Nothing was changed.",
      retryable: false,
      reload: false,
    });
  });

  it("does not approve while the entitlement is still resolving", () => {
    expect(plannerApprovalAllowed("pending")).toBe(false);
    expect(plannerApprovalTitle("pending")).toBe("Checking Income Planner access…");
  });
});
