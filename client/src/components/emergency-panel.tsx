import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { currentLocation } from "@/lib/location";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import LocationPicker, { type SelectedLocation } from "@/components/location-picker";
import LiveTracking from "@/components/live-tracking";
import { useTracking } from "@/hooks/use-tracking";
import { Radio, ShieldAlert } from "lucide-react";

export default function EmergencyPanel({ helperOnly = false }: { helperOnly?: boolean }) {
  const { user } = useAuth();
  const tracking = useTracking();
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [contact, setContact] = useState(false);
  const [selected, setSelected] = useState<SelectedLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, isLoading, error: loadError } = useQuery<any>({queryKey: ["/api/emergencies"], refetchInterval: 3000});
  const mutation = useMutation({
    mutationFn: async ({ url, body }: {url: string;body: unknown}) => (await apiRequest("POST", url, body)).json(),
    onSuccess: () => { void tracking.refresh(); setError(""); },
    onError: (e: Error) => setError(e.message),
  });
  const active = data?.events?.find((event: any) => event.user_id === user?.id && ["searching","accepted"].includes(event.status));

  async function create() {
    setBusy(true); setError("");
    try {
      const point = selected?.source === "manual" ? selected : await currentLocation();
      await mutation.mutateAsync({ url: "/api/emergencies", body: { ...point, locationConsent: consent, contactConsent: contact } });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function accept(id: string) {
    setBusy(true); setError("");
    try {
      await mutation.mutateAsync({ url: "/api/emergencies/" + id + "/accept", body: { shareConsent: !!tracking.helper?.location_consent } });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return <section className="space-y-4">
    <div>
      <h2 className="flex items-center gap-2 text-xl font-bold"><ShieldAlert className="h-5 w-5 text-red-700"/>{helperOnly ? "SOS offers" : "Emergency response"}</h2>
      <p className="mt-2 text-sm text-slate-600">{helperOnly ? "Review and accept requests from people nearby." : "Request nearby approved helpers and share your live location. For immediate police or medical emergency, call 112."}</p>
    </div>
    {data?.notificationMode === "mock" && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Development mock · Phone alerts are simulated.</p>}
    {data?.notificationMode === "disabled" && !helperOnly && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Guardian SMS and calls are currently unavailable. SOS can still request nearby helpers through Kavach.</p>}
    {loadError && <p role="alert">Unable to load emergency status.</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {!active && !helperOnly && <>
      <LocationPicker title="Share your current position" value={selected} onChange={point => { setSelected(point); setError(""); }}/>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I agree to share my location and subsequent GPS updates with my assigned helper.</label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={contact} onChange={e=>setContact(e.target.checked)}/>My emergency contact agrees to receive an alert with my location.</label>
      <Button className="w-full bg-red-700 hover:bg-red-800" disabled={!consent || busy || mutation.isPending || isLoading} onClick={create}>{busy ? "Getting location…" : "Create SOS & find helpers"}</Button>
    </>}
    {data?.events?.filter((e:any)=>["searching","accepted"].includes(e.status) && (!helperOnly || e.helper_id === user?.id)).map((e:any) => {
      const session = tracking.sessions.find(s => s.kind === "sos" && s.id === e.id);
      return <div key={e.id} className="space-y-3 rounded-xl border border-red-100 p-4">
        <div className="flex items-center gap-2 text-red-800"><Radio className="h-4 w-4"/><strong>{e.status === "accepted" ? (e.user_id === user?.id ? (e.helper_name || "A helper") + " accepted" : "You accepted this SOS") : "SOS is active"}</strong></div>
        {session && <LiveTracking session={session}/>}
        {e.nearby?.map((h:any)=><p className="text-sm" key={h.helper_id}>{h.name || "Approved helper"} · {(h.distance_meters/1000).toFixed(2)} km at dispatch · {h.eta_minutes ? h.eta_minutes + " min road ETA" : "Route ETA unavailable"} · {h.status}</p>)}
        {e.status === "searching" && !e.nearby?.length && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No available helper found within 5 km. Your SOS remains active. For immediate emergency assistance, call 112.</p>}
        {e.user_id === user?.id && <Button variant="outline" disabled={mutation.isPending} onClick={()=>mutation.mutate({url:"/api/emergencies/"+e.id+"/close",body:{}})}>Close emergency</Button>}
      </div>;
    })}
    {tracking.helper?.approved && data?.offers?.map((o:any)=><div key={o.event_id} className="rounded-xl border border-teal-200 bg-teal-50 p-4">
      <p className="mb-3 text-sm font-medium">SOS request · {(o.distance_meters/1000).toFixed(2)} km away · {o.eta_minutes ? o.eta_minutes + " min road ETA" : "Route ETA unavailable"}</p>
      <Button disabled={busy || mutation.isPending} onClick={()=>accept(o.event_id)}>{tracking.helper?.location_consent ? "Accept & share live location" : "Accept request"}</Button>
    </div>)}
    {helperOnly && !data?.offers?.length && !data?.events?.some((e:any)=>e.helper_id===user?.id&&e.status==="accepted") && <p className="text-sm text-slate-500">No active SOS offers.</p>}
    {data?.messages?.length > 0 && <details><summary className="cursor-pointer text-sm">Notification status</summary>{data.messages.map((m:any)=><p key={m.id} className="mt-2 text-xs">{m.channel}: {m.status} · {m.detail || "Waiting for processing"}</p>)}</details>}
  </section>;
}
