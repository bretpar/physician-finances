import { startLocalDateRefresh } from "@/lib/localDateStore";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, Navigate, useLocation } from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CompanyProvider } from "@/contexts/CompanyContext";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { useTaxSettings } from "@/hooks/useTaxSettings";
import { useAccountRole } from "@/hooks/useAccountRole";

import AppLayout from "@/components/AppLayout";
import Dashboard from "@/pages/Dashboard";
import BusinessActivity from "@/pages/BusinessActivity";
import PersonalIncome from "@/pages/PersonalIncome";
import InvestmentIncome from "@/pages/InvestmentIncome";
import Settings from "@/pages/Settings";
import Mileage from "@/pages/Mileage";
import Taxes from "@/pages/Taxes";
import Reports from "@/pages/Reports";
import LinkReview from "./pages/LinkReview";
// Accounts page removed — consolidated into Settings
import Login from "@/pages/Login";
import Signup from "@/pages/Signup";
import ResetPassword from "@/pages/ResetPassword";
import Onboarding from "@/pages/Onboarding";
import AnnualSetup from "@/pages/AnnualSetup";
import { OnboardingErrorBoundary } from "@/components/OnboardingErrorBoundary";
import Estimate from "@/pages/Estimate";
import Tax1099Deductions from "@/pages/blog/Tax1099Deductions";
import PhysicianScorpVsSoleProprietorship from "@/pages/blog/PhysicianScorpVsSoleProprietorship";
import LocumTenensTaxGuide from "@/pages/blog/LocumTenensTaxGuide";
import LocumTenensSetAside from "@/pages/blog/LocumTenensSetAside";
import LlcForLocumTenens from "@/pages/blog/LlcForLocumTenens";
import TaxPlanningForDoctors from "@/pages/blog/TaxPlanningForDoctors";
import ProjectedIncome from "@/pages/ProjectedIncome";
import StudentLoans from "@/pages/StudentLoans";
import DebugTransactions from "@/pages/DebugTransactions";
import DataIsolationReport from "@/pages/admin/DataIsolationReport";
import Admin from "@/pages/admin/Admin";
import TaxValidation from "@/pages/admin/TaxValidation";
import StudentLoanValidation from "@/pages/admin/StudentLoanValidation";
import DiagnosticsBuild from "@/pages/DiagnosticsBuild";
import NotFound from "@/pages/NotFound";
import Trust from "@/pages/Trust";
import Privacy from "@/pages/Privacy";
import Terms from "@/pages/Terms";
import { DeveloperRoute } from "@/components/auth/DeveloperRoute";
import Landing from "@/pages/Landing";
import { RouteHead } from "@/components/RouteHead";
import { PageAccessGate } from "@/components/PageAccessGate";

const queryClient = new QueryClient();

function ProtectedRoutes() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const { data: taxSettings, isLoading: settingsLoading, isError: settingsError, error: settingsErrorObj } = useTaxSettings(!!user);
  // Narrow exemption: a server-resolved developer may use /admin even while
  // onboarding is incomplete (e.g. right after a QA data reset).
  const { isDeveloper, isResolved: roleResolved } = useAccountRole();
  const isAdminPath = location.pathname === "/admin" || location.pathname.startsWith("/admin/");

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <p className="text-muted-foreground">Loading…</p>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (settingsLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <p className="text-muted-foreground">Loading…</p>
      </div>
    );
  }

  if (location.pathname === "/onboarding") {
    return <OnboardingErrorBoundary><Onboarding /></OnboardingErrorBoundary>;
  }

  // Defensive: if we couldn't load tax_settings (e.g. RLS/permissions error),
  // don't silently bounce the user to onboarding — that would trap completed
  // users. Stay on the current route and surface the issue in the console.
  if (settingsError) {
    console.error("[ProtectedRoutes] tax_settings failed to load; not redirecting to onboarding", settingsErrorObj);
  } else if (taxSettings?.onboardingComplete !== true) {
    if (isAdminPath) {
      // Wait for role resolution instead of redirecting a developer away.
      if (!roleResolved) {
        return (
          <div className="min-h-screen flex items-center justify-center bg-background">
            <p className="text-muted-foreground">Loading…</p>
          </div>
        );
      }
      if (!isDeveloper) {
        return <Navigate to="/onboarding" replace />;
      }
      // Developer: fall through. /admin keeps its own authorization check.
    } else {
      return <Navigate to="/onboarding" replace />;
    }
  }



  return (
    <CompanyProvider>
      <AppLayout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/business-activity" element={<BusinessActivity />} />
          <Route path="/personal-income" element={<PersonalIncome />} />
          <Route
            path="/investments"
            element={
              <PageAccessGate featureKey="pageInvestments" title="Investments" description="Investment income tracking and tax treatment are Premium features.">
                <InvestmentIncome />
              </PageAccessGate>
            }
          />
          <Route path="/accounts" element={<Navigate to="/settings" replace />} />
          <Route
            path="/projected-income"
            element={
              <PageAccessGate featureKey="pageIncomePlanner" title="Income Planner" description="Planned income and forward-looking tax projections are Premium features.">
                <ProjectedIncome />
              </PageAccessGate>
            }
          />
          <Route path="/deductions" element={<Mileage />} />
          <Route path="/taxes" element={<Taxes />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/link-review" element={<LinkReview />} />
          <Route path="/student-loans" element={<StudentLoans />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/annual-setup" element={<AnnualSetup />} />
          <Route path="/debug/transactions" element={<DeveloperRoute><DebugTransactions /></DeveloperRoute>} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/admin/data-isolation" element={<DataIsolationReport />} />

          <Route path="/admin/tax-validation" element={<DeveloperRoute><TaxValidation /></DeveloperRoute>} />
          <Route path="/admin/student-loan-validation" element={<DeveloperRoute><StudentLoanValidation /></DeveloperRoute>} />
          {/* Legacy redirects */}
          <Route path="/transactions" element={<Navigate to="/business-activity" replace />} />
          <Route path="/income" element={<Navigate to="/personal-income" replace />} />
          <Route path="/mileage" element={<Navigate to="/deductions" replace />} />
          <Route path="/stocks" element={<Navigate to="/investments" replace />} />
          <Route path="/tax-planning" element={<Navigate to="/taxes" replace />} />
          <Route path="/tax-reserve" element={<Navigate to="/taxes" replace />} />
          <Route path="/quarterly-taxes" element={<Navigate to="/taxes" replace />} />
          <Route path="/estimated-tax" element={<Navigate to="/taxes" replace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </AppLayout>
    </CompanyProvider>
  );
}

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <p className="text-muted-foreground">Loading…</p>
      </div>
    );
  }

  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/signup" element={user ? <Navigate to="/onboarding" replace /> : <Signup />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/onboarding" element={<OnboardingErrorBoundary><Onboarding /></OnboardingErrorBoundary>} />
      <Route path="/estimate" element={<Estimate />} />
      <Route path="/blog/1099-tax-deductions" element={<Tax1099Deductions />} />
      <Route path="/blog/physician-scorp-vs-sole-proprietorship" element={<PhysicianScorpVsSoleProprietorship />} />
      <Route path="/blog/locum-tenens-tax-guide" element={<LocumTenensTaxGuide />} />
      <Route path="/blog/how-much-to-set-aside-for-taxes-locum-tenens" element={<LocumTenensSetAside />} />
      <Route path="/blog/llc-for-locum-tenens" element={<LlcForLocumTenens />} />
      <Route path="/blog/tax-planning-for-doctors" element={<TaxPlanningForDoctors />} />
      <Route path="/diagnostics/build" element={<DiagnosticsBuild />} />
      <Route path="/trust" element={<Trust />} />
      <Route path="/privacy" element={<Privacy />} />
      <Route path="/terms" element={<Terms />} />
      <Route path="/" element={user ? <ProtectedRoutes /> : <Landing />} />
      <Route path="/*" element={user ? <ProtectedRoutes /> : <Navigate to="/login" replace />} />

    </Routes>
  );
}

// Keeps the shared local date current at midnight and on app resume.
startLocalDateRefresh();

const App = () => (
  <QueryClientProvider client={queryClient}>
    <AuthProvider>
      <TooltipProvider>
        <Toaster />
        <Sonner />
        <BrowserRouter>
          <RouteHead />
          <AppRoutes />
        </BrowserRouter>
      </TooltipProvider>
    </AuthProvider>
  </QueryClientProvider>
);

export default App;
