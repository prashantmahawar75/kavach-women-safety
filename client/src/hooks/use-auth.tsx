import { useQuery, useQueryClient } from "@tanstack/react-query";
import { authHeaders,getAuthToken, removeAuthToken } from "@/lib/auth-utils";
import type { AuthUser } from "@/types";

export function useAuth() {
  const queryClient = useQueryClient();

  const { data: user, isLoading, error } = useQuery({
    queryKey: ["/api/auth/me"],
    enabled: !!getAuthToken(),
    retry: false,
    queryFn: async (): Promise<AuthUser | null> => {
      const token = getAuthToken();
      if (!token) return null;

      const response = await fetch('/api/auth/me', {
        headers: {
          ...authHeaders(),
        },
      });

      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          removeAuthToken();
          return null;
        }
        throw new Error(`${response.status}: ${response.statusText}`);
      }

      return response.json();
    },
  });

  const logout = async () => {
    try{const r=await fetch('/api/auth/logout',{method:'POST',headers:authHeaders()});if(!r.ok&&r.status!==401&&r.status!==403)throw Error();}
    catch{window.alert("Sign-out could not be confirmed. Reconnect and retry before leaving this device.");return;}

    removeAuthToken();
    queryClient.clear();
    window.location.href = '/';
  };

  return {
    user,
    isLoading,
    isAuthenticated: !!user && !error,
    logout,
  };
}
