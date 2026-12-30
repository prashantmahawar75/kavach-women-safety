import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {useAuth} from "./use-auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { currentLiveLocation, preciseLocation, retainLocationWatch, useDeviceLocation, type LocatedPoint, type Coordinates } from "@/lib/location";

export type SessionKind = "sos" | "booking";
export type SharedPosition = Coordinates & { accuracy: number; capturedAt: string };
export type TrackingSession = {
  id: string;
  kind: SessionKind;
  role: "requester" | "helper";
  status: "searching" | "accepted";
  initial: Coordinates & { source: "manual" | "gps" };
  stopPending?:boolean;sharing: boolean;consentEpoch?:number;
  self: SharedPosition | null;
  peer: SharedPosition | null;
  route?: { etaMinutes: number | null; distanceMeters: number; etaSource: string; destination?: "live" | "initial" };
};
type HelperState = { helper?: { approved: boolean; available: boolean;availability_epoch?:number; location_consent?: boolean; location_captured_at?: string } | null };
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
  const {user}=useAuth(), storeKey="kavach:paused:"+user?.id;
  function readPaused(){try{const v=JSON.parse(localStorage.getItem(storeKey)||"[]");return new Set<string>(Array.isArray(v)?v.filter((s:unknown)=>typeof s==="string" && (s==="availability"||/^(sos|booking):[a-f0-9-]{36}$/i.test(s))):[]);}catch{return new Set<string>();}}
  const [paused,setPaused]=useState<Set<string>>(readPaused);
  const suppressed=useRef(paused);
  function mark(k:string,on:boolean){const next=readPaused();for(const s of Array.from(suppressed.current))next.add(s);if(on)next.add(k);else next.delete(k);suppressed.current=next;setPaused(next);try{localStorage.setItem(storeKey,JSON.stringify(Array.from(next)));}catch{setError("Browser storage is unavailable. Keep this page open until the stop is confirmed.");}}
  useEffect(()=>{function sync(e:StorageEvent){if(e.key===storeKey){const v=readPaused();suppressed.current=v;setPaused(v);}}window.addEventListener("storage",sync);return()=>window.removeEventListener("storage",sync);},[storeKey]);

  const tracking = useQuery<TrackingSession[]>({ queryKey: ["/api/tracking"], refetchInterval: 3000 });
  const help = useQuery<HelperState>({ queryKey: ["/api/help"], refetchInterval: 8000 });
  const [error, setError] = useState<string | null>(null);
  const rawSessions=tracking.data||[];
  const sessions=rawSessions.map(s=>paused.has(s.kind+":"+s.id)?{...s,stopPending:s.sharing,sharing:false,self:null}:s);
  const rawHelper=help.data?.helper;
  const helper=rawHelper&&paused.has("availability")?{...rawHelper,available:false,location_consent:false}:rawHelper;
  const broadcasting = sessions.some(session => session.sharing) || !!(helper?.available && helper.location_consent);
  const inflight = useRef(false);
  const lastSent = useRef<Record<string, string>>({});

  const latest = useRef({ sessions, helper, location });
  latest.current = { sessions, helper, location };
  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["/api/tracking"] }),
    cache.invalidateQueries({ queryKey: ["/api/emergencies"] }),
    cache.invalidateQueries({ queryKey: ["/api/help"] }),
  ]);

  useEffect(()=>{
    let busy=false,done=false;
    async function retryStops(){if(busy||!navigator.onLine)return;busy=true;try{
     for(const k of Array.from(suppressed.current)){
      if(k==="availability"){if(rawHelper?.available)await apiRequest("POST","/api/emergencies/helper-location",{available:false,shareConsent:false});}
      else{const [kind,id]=k.split(":");if(rawSessions.some(s=>s.id===id&&s.kind===kind&&s.sharing))await apiRequest("POST","/api/tracking/"+kind+"/"+id,{action:"stop"});}
     }
    }catch{if(!done)setError("Paused on this device. Waiting for the server to confirm.");}finally{busy=false;}}
    void retryStops();window.addEventListener("online",retryStops);return()=>{done=true;window.removeEventListener("online",retryStops);};
  },[tracking.dataUpdatedAt,help.dataUpdatedAt,storeKey]);
  const hasAssignment=sessions.some(s=>s.role==="helper"&&s.status==="accepted");
  useEffect(()=>{if(!hasAssignment)return;const beat=()=>{if(navigator.onLine)void apiRequest("POST","/api/help/presence",{}).catch(()=>{});};beat();const timer=setInterval(beat,30000);window.addEventListener("online",beat);return()=>{clearInterval(timer);window.removeEventListener("online",beat);};},[hasAssignment]);
  useEffect(() => broadcasting ? retainLocationWatch() : undefined, [broadcasting]);

  useEffect(() => {
    if (!broadcasting) return;
    async function sendUpdates() {
      const current = latest.current;
      const point = current.location.point;
      if (inflight.current || !point || current.location.status !== "ready" || !preciseLocation(point)) return;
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
          await apiRequest("POST", "/api/emergencies/helper-location", { ...point, available: true, shareConsent: true,epoch:current.helper.availability_epoch??0 });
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
    const point = await currentLiveLocation();
    const session=rawSessions.find(s=>s.id===id&&s.kind===kind);
    await apiRequest("POST", "/api/tracking/" + kind + "/" + id, { action: "start", point,epoch:session?.consentEpoch??0 });
    mark(kind+":"+id,false);
    await refresh();
  }
  async function stop(kind: SessionKind, id: string) {
    const key = kind + ":" + id;
    mark(key,true);
    try {
      await apiRequest("POST", "/api/tracking/" + kind + "/" + id, { action: "stop" });
      await refresh();
    } catch (error) {
      setError("Paused on this device. The server has not confirmed the stop. Keep Kavach open or reconnect to retry.");
      // Keep local updates paused even if the server cannot receive the stop request.
      throw error;
    }
  }
  async function availability(available: boolean) {
    if (!available) mark("availability",true);
    let body: { available: boolean; shareConsent: boolean } | (LocatedPoint & { available: boolean; shareConsent: boolean }) = { available: false, shareConsent: false };
    if (available) body = { ...await currentLiveLocation(), available: true, shareConsent: true };
    await apiRequest("POST", "/api/emergencies/helper-location", {...body,epoch:rawHelper?.availability_epoch??0});
    if (available) mark("availability",false);
    await refresh();
  }

  return <Context.Provider value={{ sessions, helper, refresh, start, stop, availability, error }}>
    {children}
  </Context.Provider>;
}
