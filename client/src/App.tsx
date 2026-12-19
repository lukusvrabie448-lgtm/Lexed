import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch, useLocation } from "wouter";
import { useCallback, useEffect } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import { AuthCallbackPage } from "./components/AuthCallbackPage";
import { AdminEmailHealthPage } from "./components/AdminEmailHealthPage";
import { ForgotPasswordPage } from "./components/ForgotPasswordPage";
import { LexedLoginScreen } from "./components/LexedLoginScreen";
import { PublicSharePage } from "./components/PublicSharePage";
import { ResetPasswordPage } from "./components/ResetPasswordPage";
import { ThemeProvider } from "./contexts/ThemeContext";
import { trpc } from "./lib/trpc";
import Home from "./pages/Home";

function LoginRoute() {
  const [, setLocation] = useLocation();
  const trpcUtils = trpc.useUtils();
  const meQuery = trpc.auth.me.useQuery(undefined, { retry: false });

  useEffect(() => {
    if (meQuery.data) {
      setLocation("/");
    }
  }, [meQuery.data, setLocation]);

  return (
    <LexedLoginScreen
      onClose={() => setLocation("/")}
      onSuccess={() => {
        void trpcUtils.auth.me.invalidate();
        void trpcUtils.lexed.snapshot.invalidate();
        void meQuery.refetch();
        setLocation("/");
      }}
    />
  );
}

function AuthCallbackRoute() {
  const [, setLocation] = useLocation();
  const trpcUtils = trpc.useUtils();

  const handleSuccess = useCallback(
    async (returnTo: string) => {
      await Promise.all([
        trpcUtils.auth.me.invalidate(),
        trpcUtils.lexed.snapshot.invalidate(),
        trpcUtils.auth.me.refetch(),
      ]).catch(() => undefined);
      setLocation(returnTo || "/");
    },
    [setLocation, trpcUtils]
  );

  const handleNavigate = useCallback(
    (path: string) => {
      setLocation(path);
    },
    [setLocation]
  );

  return (
    <AuthCallbackPage
      onSuccess={handleSuccess}
      onNavigate={handleNavigate}
    />
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/share/:id" component={PublicSharePage} />
      <Route path="/login" component={LoginRoute} />
      <Route path="/forgot-password" component={ForgotPasswordPageRoute} />
      <Route path="/reset-password" component={ResetPasswordPageRoute} />
      <Route path="/admin/email-health" component={AdminEmailHealthPageRoute} />
      <Route path="/auth/callback" component={AuthCallbackRoute} />
      <Route path="/404" component={NotFound} />
      <Route component={NotFound} />
    </Switch>
  );
}

function ForgotPasswordPageRoute() {
  const [, setLocation] = useLocation();
  return <ForgotPasswordPage onNavigate={path => setLocation(path)} />;
}

function ResetPasswordPageRoute() {
  const [, setLocation] = useLocation();
  return <ResetPasswordPage onNavigate={path => setLocation(path)} />;
}

function AdminEmailHealthPageRoute() {
  const [, setLocation] = useLocation();
  return <AdminEmailHealthPage onNavigate={path => setLocation(path)} />;
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="dark">
        <TooltipProvider>
          <Toaster />
          <Router />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;

