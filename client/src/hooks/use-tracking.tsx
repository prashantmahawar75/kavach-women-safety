import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { currentLocation, retainLocationWatch, useDeviceLocation, type LocatedPoint, type Coordinates } from "@/lib/location";

export type SessionKind = "sos" | "booking";
export type SharedPosition = Coordinates & { accuracy: number; capturedAt: string };
export type TrackingSession = {
  id: string;
  kind: SessionKind;
  role: "requester" | "helper";
  status: "searching" | "accepted";
  initial: Coordinates & { source: "manual" | "gps" };
  sharing: boolean;
  self: SharedPosition | null;
  peer: SharedPosition | null;
  route?: { etaMinutes: number | null; distanceMeters: number; etaSource: string; destination?: "live" | "initial" };
};
type HelperState = { helper?: { approved: boolean; available: boolean; location_consent?: boolean; location_captured_at?: string } | null };
type TrackingContext = {
  sessions: TrackingSession[];
  helper: HelperState["helper"];
  refresh: () => Promise<unknown>;
  start: (kind: SessionKind, id: string) => Promise<void>;
  stop: (kind: SessionKind, id: string) => Promise<void>;
  availability: (available: boolean) => Promise<void>;
  error: string | null;
};
const Context = createContext<TrackingContext | null>(null);

export function useTracking() {
  const value = useContext(Context);
  if (!value) throw new Error("TrackingProvider is required");
  return value;
}

export function TrackingProvider({ children }: { children: ReactNode }) {
  const cache = useQueryClient();
  const location = useDeviceLocation();
  const tracking = useQuery<TrackingSession[]>({ queryKey: ["/api/tracking"], refetchInterval: 3000 });
  const help = useQuery<HelperState>({ queryKey: ["/api/help"], refetchInterval: 8000 });
  const [error, setError] = useState<string | null>(null);
  const sessions = tracking.data || [];
  const helper = help.data?.helper;
  const broadcasting = sessions.some(session => session.sharing) || !!(helper?.available && helper.location_consent);
  const inflight = useRef(false);
  const lastSent = useRef<Record<string, string>>({});
  const suppressed = useRef(new Set<string>());
  const latest = useRef({ sessions, helper, location });
  latest.current = { sessions, helper, location };
  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["/api/tracking"] }),
    cache.invalidateQueries({ queryKey: ["/api/emergencies"] }),
    cache.invalidateQueries({ queryKey: ["/api/help"] }),
  ]);

  useEffect(() => broadcasting ? retainLocationWatch() : undefined, [broadcasting]);

  useEffect(() => {
    if (!broadcasting) return;
    async function sendUpdates() {
      const current = latest.current;
      const point = current.location.point;
      if (inflight.current || !point || current.location.status === "error" || Date.now() - Date.parse(point.capturedAt) > 45000) return;
      inflight.current = true;
      try {
        const active = current.sessions.filter(s => s.sharing && !suppressed.current.has(s.kind + ":" + s.id));
        for (const session of active) {
          const key = session.kind + ":" + session.id;
          if (lastSent.current[key] === point.capturedAt) continue;
          await apiRequest("POST", "/api/tracking/" + session.kind + "/" + session.id, { action: "update", point });
          lastSent.current[key] = point.capturedAt;
        }
        if (current.helper?.available && current.helper.location_consent && !suppressed.current.has("availability") && lastSent.current.availability !== point.capturedAt) {
          await apiRequest("POST", "/api/emergencies/helper-location", { ...point, available: true, shareConsent: true });
          lastSent.current.availability = point.capturedAt;
        }
        setError(null);
        void cache.invalidateQueries({ queryKey: ["/api/tracking"] });
      } catch (e) {
        setError("Live updates could not be sent. " + (e as Error).message);
        void refresh();
      } finally {
        inflight.current = false;
      }
    }
    const timer = setInterval(() => void sendUpdates(), 5000);
    void sendUpdates();
    return () => clearInterval(timer);
  }, [broadcasting, cache]);

  async function start(kind: SessionKind, id: string) {
    const point = await currentLocation();
    await apiRequest("POST", "/api/tracking/" + kind + "/" + id, { action: "start", point });
    suppressed.current.delete(kind + ":" + id);
    await refresh();
  }
  async function stop(kind: SessionKind, id: string) {
    const key = kind + ":" + id;
    suppressed.current.add(key);
    try {
      await apiRequest("POST", "/api/tracking/" + kind + "/" + id, { action: "stop" });
      await refresh();
    } catch (error) {
      // Keep local updates paused even if the server cannot receive the stop request.
      throw error;
    }
  }
  async function availability(available: boolean) {
    if (!available) suppressed.current.add("availability");
    let body: { available: boolean; shareConsent: boolean } | (LocatedPoint & { available: boolean; shareConsent: boolean }) = { available: false, shareConsent: false };
    if (available) body = { ...await currentLocation(), available: true, shareConsent: true };
    await apiRequest("POST", "/api/emergencies/helper-location", body);
    if (available) suppressed.current.delete("availability");
    await refresh();
  }

  return <Context.Provider value={{ sessions, helper, refresh, start, stop, availability, error }}>
    {children}
  </Context.Provider>;
}
