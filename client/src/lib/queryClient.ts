import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { getAuthToken,authHeaders,removeAuthToken } from "./auth-utils";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const detail=await res.json().catch(()=>null);const message=detail?.message||res.statusText;
    if((res.status===401||res.status===403)&&getAuthToken()&&/token|session ended/i.test(message)){
      removeAuthToken();if(typeof window!=="undefined")window.location.replace("/");
    }
    throw new Error(message||"Request failed. Please try again.");

  }
}

const getAuthHeaders=authHeaders;

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const headers: Record<string, string> = {
    ...getAuthHeaders(),
  };
  
  if (data) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(url, {
    method,
    headers,
    body: data ? JSON.stringify(data) : undefined,
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const headers = getAuthHeaders();
    
    const res = await fetch(queryKey.join("/") as string, {
      headers,
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
