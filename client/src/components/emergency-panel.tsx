import { useEffect,useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { currentLocation, preciseLocation } from "@/lib/location";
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
  const [live,setLive]=useState(false);
  const [guardianLive,setGuardianLive]=useState(false);
  const [contact, setContact] = useState(false);
  const [whatsapp,setWhatsapp]=useState(false);
  const {data:wa}=useQuery<{configured:boolean;mode:string;verified:boolean;allowed:boolean}>({queryKey:["/api/whatsapp-consent"],enabled:!helperOnly,refetchInterval:5000,staleTime:3000});
  useEffect(()=>{if(wa&&(!wa.configured||!wa.verified)){setWhatsapp(false);if(!contact)setGuardianLive(false);}},[wa?.configured,wa?.verified,contact]);
  const [selected, setSelected] = useState<SelectedLocation | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, isLoading, error: loadError } = useQuery<any>({queryKey: ["/api/emergencies"], refetchInterval: 3000});
  const mutation = useMutation({
    networkMode:"always",retry:false,
    mutationFn: async ({ url, body }: {url: string;body: unknown}) => {
      if(!navigator.onLine)throw Error("Offline. No request sent. Call 112 directly if you need emergency services.");
      return (await apiRequest("POST", url, body)).json();
    },
    onSuccess: () => { void tracking.refresh(); setError(""); },
    onError: (e: Error) => setError(e.message),
  });
  const active = data?.events?.find((event: any) => event.user_id === user?.id && ["searching","accepted"].includes(event.status));

  async function create() {
    if(!navigator.onLine){setError("Offline. No SOS sent. Call 112 directly if you need emergency services.");return;}
    setBusy(true); setError("");
    try {
      const point = selected?.source === "manual" ? selected : await currentLocation();
      const moving=live&&(point.source==="manual"||preciseLocation(point));
      const result=await mutation.mutateAsync({ url: "/api/emergencies", body: { ...point, locationConsent: consent,liveConsent:moving, contactConsent: contact,whatsappConsent:whatsapp&&!!wa?.verified&&wa.configured,guardianLiveConsent:moving&&(contact||whatsapp&&!!wa?.verified&&wa.configured)&&guardianLive } });
      if(live&&!moving)setError("Your SOS was created with an approximate fixed point. Moving GPS is off; retry using a precise fix or correct the meeting point.");
      if(moving && point.source==="manual") await tracking.start("sos",result.event.id).catch(()=>setError("Your SOS was created with the fixed pin. Moving GPS is off. You can enable it below."));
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
      <p className="mt-2 text-sm text-slate-600">{helperOnly ? "Review and accept requests from people nearby." : "Ask nearby community helpers. No one is assigned until a helper accepts."}</p>
    </div>
    {!helperOnly&&<a href="tel:112" className="emergency-dial sticky top-0 z-10">Call 112 · Emergency services</a>}
    {data?.notificationMode==="live"&&<p role="status">Guardian channels: SMS {data.channelReadiness?.sms?"configured":"unavailable"} · call {data.channelReadiness?.call?"configured":"unavailable"} · WhatsApp {wa?.configured&&wa.verified?wa.mode==="test"?"test-only, recipient verified (template checked before send)":"configured, recipient verified (template checked before send)":"unavailable / opt-in needed"} · fallback email {data.channelReadiness?.email?"configured (recipient must opt in)":"unavailable"}. Delivery is not guaranteed.</p>}
    {data?.notificationMode === "mock" && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Development mock · Phone alerts are simulated.</p>}
    {data?.notificationMode === "disabled" && !helperOnly && <p role="status" className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Guardian phone / online alerts are currently unavailable. SOS can still request nearby helpers through Kavach.</p>}
    {loadError && <p role="alert">Unable to load emergency status.</p>}
    {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {!active && !helperOnly && <>
      <LocationPicker title="Share your current position" value={selected} onChange={point => { setSelected(point); setError(""); }}/>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={consent} onChange={e=>setConsent(e.target.checked)}/>Share this meeting point with the helper who accepts.</label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={live} onChange={e=>{setLive(e.target.checked);if(!e.target.checked)setGuardianLive(false);}}/>Also share moving GPS while this request is active (optional).</label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={contact} onChange={e=>{setContact(e.target.checked);if(!e.target.checked&&!whatsapp)setGuardianLive(false);}}/>Send SMS and voice alerts to my trusted contact, who agrees to receive them. A temporary fixed meeting-point link can be opened by anyone holding it.</label>
      <div className="rounded-lg border border-slate-200 p-3 space-y-2"><label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={whatsapp&&!!wa?.configured&&!!wa?.verified} disabled={!wa?.configured||!wa?.verified} onChange={e=>{setWhatsapp(e.target.checked);if(!e.target.checked&&!contact)setGuardianLive(false);}}/>{wa?.mode==="test"?"Send a test-only WhatsApp check-in to my verified trusted contact.":"Send an online WhatsApp check-in to my verified, opted-in trusted contact."}</label><p className="text-xs text-slate-600">WhatsApp needs internet and an active recipient WhatsApp account. The temporary link can be opened by anyone holding it; sharing it further is unsafe. It does not replace offline calls/SMS or <a className="underline font-semibold" href="tel:112">112</a>. {wa?.verified?"Meta template approval is checked before sending. Delivery and help are never guaranteed.":"Enable consent in Profile → WhatsApp check-ins first."}</p></div>
      {(contact||whatsapp&&wa?.configured&&wa.verified)&&live&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={guardianLive} onChange={e=>setGuardianLive(e.target.checked)}/>Also allow my trusted contact to see my recent moving GPS in the temporary link (separate consent; stop any time).</label>}
      <Button className="w-full bg-red-700 hover:bg-red-800" disabled={!consent || busy || mutation.isPending || isLoading} onClick={create}>{busy ? "Getting location…" : "Create SOS & find helpers"}</Button>
    </>}
    {data?.events?.filter((e:any)=>["searching","accepted"].includes(e.status) && (!helperOnly || e.helper_id === user?.id)).map((e:any) => {
      const session = tracking.sessions.find(s => s.kind === "sos" && s.id === e.id);
      return <div key={e.id} className="space-y-3 rounded-xl border border-red-100 p-4">
        <div className="flex items-center gap-2 text-red-800"><Radio className="h-4 w-4"/><strong>{e.status === "accepted" ? (e.user_id === user?.id ? (e.helper_name || "A helper") + " accepted" : "You accepted this SOS") : "SOS is active"}</strong></div>
        {e.status==="searching"&&e.rematch_reason&&<p className="text-sm text-amber-900" role="status">{e.rematch_reason}</p>}
        {e.status==="accepted"&&e.helper_quiet&&<p className="text-sm text-amber-900" role="status">The helper has not checked in recently. Their arrival is not confirmed.</p>}
        {e.status==="accepted"&&e.helper_id===user?.id&&<p className="text-xs text-slate-600">Keep Kavach open. After three minutes without a check-in, the next dispatch run may reassign this request.</p>}
        {e.initial_source==="gps" && e.accuracy>250 && <p role="status" className="text-sm text-amber-900">Approximate meeting point (±{Math.round(e.accuracy)} m). Confirm a closer point before Kavach looks for helpers.</p>}
        {e.status==="searching" && e.user_id===user?.id && <details open={e.initial_source==="gps"&&e.accuracy>250||undefined}><summary className="cursor-pointer min-h-11 text-sm font-semibold">Correct the meeting point</summary><LocationPicker title="New meeting point" onChange={p=>mutation.mutate({url:"/api/emergencies/"+e.id+"/meeting-point",body:p})}/></details>}
        {session && <LiveTracking session={session}/>}
        {e.nearby?.map((h:any)=><p className="text-sm" key={h.helper_id}>{h.name || "Approved helper"} · {(h.distance_meters/1000).toFixed(2)} km at dispatch · {h.eta_minutes ? h.eta_minutes + " min road ETA" : "Route ETA unavailable"} · {h.status}</p>)}
        {e.status === "searching" && !(e.initial_source==="gps"&&e.accuracy>250) && !e.nearby?.some((h:any)=>h.status==="pending") && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">No available helper found within 5 km. Your SOS remains active. For immediate emergency assistance, call 112.</p>}
        {e.user_id===user?.id&&e.contact_consent&&<div className="flex flex-wrap gap-2">{e.guardian_live_consent?<Button variant="outline" onClick={()=>mutation.mutate({url:"/api/emergencies/"+e.id+"/guardian-live",body:{enabled:false}})}>Stop contact live sharing</Button>:session?.sharing&&<Button variant="outline" onClick={()=>{if(window.confirm("Allow anyone holding the temporary trusted-contact link to view recent moving GPS?"))mutation.mutate({url:"/api/emergencies/"+e.id+"/guardian-live",body:{enabled:true}});}}>Enable contact live sharing</Button>}<Button variant="outline" onClick={()=>mutation.mutate({url:"/api/emergencies/"+e.id+"/revoke-contact",body:{}})}>Revoke contact links</Button></div>}
        {e.user_id === user?.id && <Button variant="outline" disabled={mutation.isPending} onClick={()=>mutation.mutate({url:"/api/emergencies/"+e.id+"/close",body:{}})}>Close emergency</Button>}
      </div>;
    })}
    {tracking.helper?.approved && data?.offers?.map((o:any)=><div key={o.event_id} className="rounded-xl border border-teal-200 bg-teal-50 p-4">
      <p className="mb-3 text-sm font-medium">SOS request · {(o.distance_meters/1000).toFixed(2)} km away · {o.eta_minutes ? o.eta_minutes + " min road ETA" : "Route ETA unavailable"}</p>
      <Button disabled={busy || mutation.isPending} onClick={()=>accept(o.event_id)}>{tracking.helper?.location_consent ? "Accept & share live location" : "Accept request"}</Button>
      <Button className="ml-2" variant="outline" disabled={busy||mutation.isPending} onClick={()=>mutation.mutate({url:"/api/emergencies/"+o.event_id+"/decline",body:{}})}>Decline</Button>
    </div>)}
    {helperOnly && !data?.offers?.length && !data?.events?.some((e:any)=>e.helper_id===user?.id&&e.status==="accepted") && <p className="text-sm text-slate-500">No active SOS offers.</p>}
    {active&&data.messages?.some((m:any)=>m.event_id===active.id) && <details><summary className="cursor-pointer text-sm">Alerts for this SOS</summary>{data.messages.filter((m:any)=>m.event_id===active.id).map((m:any)=><p key={m.id} className="mt-2 text-sm"><strong>{m.purpose==="guardian"?"Trusted contact":"Helper"} · {m.channel.toUpperCase()}: {m.status}</strong><br/>{m.detail||"Waiting for dispatch"} · {new Date(m.created_at).toLocaleTimeString()}</p>)}</details>}
  </section>;
}
