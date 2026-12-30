import { Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import Login from "@/pages/login";
import { TrackingProvider } from "@/hooks/use-tracking";
import ZoneMonitor from "@/components/zone-monitor";
import UserDashboard from "@/pages/user-dashboard";
import AdminDashboard from "@/pages/admin-dashboard";
import NotFound from "@/pages/not-found";

function Router() {
  const { user, isLoading, isAuthenticated } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-gray-600">Loading...</p><a href="tel:112" className="emergency-dial mt-4">Call 112</a>
        </div>
      </div>
    );
  }

  return (
    <Switch>
      <Route path="/" component={() => {
        if (!isAuthenticated) {
          return <Login onAuthSuccess={() => window.location.reload()} />;
        }

        if (user?.role === 'admin') {
          return <AdminDashboard />;
        }

        return <TrackingProvider><ZoneMonitor/><UserDashboard /></TrackingProvider>;
      }} />

      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toaster />
        <Router />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
