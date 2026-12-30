import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ArrowLeft, HandHeart, Wallet, Navigation, ShieldCheck, Bell, Radio, Clock3 } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { currentLocation, currentLiveLocation, preciseLocation, useDeviceLocation } from "@/lib/location";
import { useTracking } from "@/hooks/use-tracking";
import LocationPicker, { type SelectedLocation } from "@/components/location-picker";
import EmergencyPanel from "@/components/emergency-panel";
import LiveTracking from "@/components/live-tracking";

type Booking = {
  id: string; user_id: string; helper_id: string | null; helper_name?: string; helper_quiet?:boolean;
  status: string; latitude: number; longitude: number; note: string; created_at: string;
  offered_distance_meters?: number | null; offered_eta_minutes?: number | null;
  email_fallback_status?:string;notification_status?: { sms?: {status: string}; call?: {status: string} };
};
type HelpState = {
  balance: number; demo: boolean;
  entries: {id: string; amount: number; kind: string; created_at: string}[];
  helper: null | {approved: boolean; available: boolean; location_consent?: boolean; blocked_until?: string; reject_count: number};
  bookings: Booking[];
  offers: {id: string; note: string; expires_at: string; distance_meters?: number | null; eta_minutes?: number | null}[];
  inbox: {id: string; message: string}[];
};
const money = (n: number) => new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",maximumFractionDigits:0}).format(n/100);
type Tab = "book" | "wallet" | "helper";

export default function HelpPage({onBack, admin = false, initialTab = "book"}: {onBack: () => void; admin?: boolean; initialTab?: Tab}) {
  return admin ? <AdminHelp onBack={onBack}/> : <CommunityHelp onBack={onBack} initialTab={initialTab}/>;
}

function PageHeader({onBack, title}: {onBack:()=>void; title:string}) {
  return <header className="border-b bg-white"><div className="mx-auto flex max-w-[1500px] items-center justify-between gap-3 px-4 py-4 sm:px-8">
    <Button variant="ghost" onClick={onBack}><ArrowLeft className="mr-2 h-4 w-4"/>Home</Button>
    <div className="font-bold tracking-tight text-slate-900">Kavach <span className="font-normal text-slate-500">/ {title}</span></div><a className="emergency-dial whitespace-nowrap" href="tel:112">Call 112</a>
  </div></header>;
}

function useHelpAction() {
  const {toast} = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({path,body}: {path:string;body?:unknown}) => (await apiRequest("POST",path,body || {})).json(),
    onSuccess: result => {
      toast({title: result.message});
      for (const key of ["/api/help","/api/help/admin","/api/tracking","/api/emergencies"]) void qc.invalidateQueries({queryKey:[key]});
    },
    onError: (e:Error) => toast({title:"Action failed",description:e.message,variant:"destructive"}),
  });
}

function CommunityHelp({onBack, initialTab}: {onBack:()=>void;initialTab:Tab}) {
  const {user} = useAuth();
  const tracking = useTracking();
  const location = useDeviceLocation();
  const [tab,setTab] = useState<Tab>(initialTab);
  const [selected,setSelected] = useState<SelectedLocation|null>(null);
  const [email,setEmail] = useState("");
  const [note,setNote] = useState("");
  const [share,setShare] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const {data,isLoading,error:loadError} = useQuery<HelpState>({queryKey:["/api/help"],refetchInterval:4000});
  const action = useHelpAction();
  const active = data?.bookings.find(b=>b.user_id===user?.id && ["searching","accepted"].includes(b.status));
  const blocked = !!data?.helper?.blocked_until && new Date(data.helper.blocked_until)>new Date();
  async function book() {
    setBusy(true);setError("");
    try {
      const point = selected?.source === "manual" ? selected : await currentLocation();
      await action.mutateAsync({path:"/api/help/book",body:{latitude:point.latitude,longitude:point.longitude,note,...(point.source === "gps" ? {point} : {}),...(share?{livePoint:point.source==="gps"&&preciseLocation(point)?point:await currentLiveLocation()}: {})}});
    } catch(e) { setError((e as Error).message); }
    finally {setBusy(false);}
  }
  async function availability() {
    setBusy(true);setError("");
    try { await tracking.availability(!data?.helper?.available || !data.helper.location_consent); }
    catch(e) { setError((e as Error).message); }
    finally {setBusy(false);}
  }
  function trackingCard(booking:Booking) {
    const session = tracking.sessions.find(s=>s.kind==="booking"&&s.id===booking.id);
    return session && <LiveTracking session={session}/>;
  }

  return <div className="min-h-screen bg-[#f5f7f8] text-slate-900">
    <PageHeader onBack={onBack} title="Community help"/>
    <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Community help</h1><p className="mt-1 text-sm text-slate-500">Request support, track your helper, or become a responder.</p></div>
        {data && <button onClick={()=>setTab("wallet")} className="flex items-center gap-3 rounded-xl border bg-white px-4 py-3 text-sm font-semibold"><Wallet className="h-5 w-5 text-teal-700"/>{money(data.balance)}</button>}
      </div>
      {data?.demo && <p className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">Demo wallet · Test credits only. Live payments and bank payouts are unavailable.</p>}
      <div className="mb-5 flex gap-1.5 rounded-xl border bg-white p-1.5 sm:w-fit" role="tablist">
        {([["book","Find help"],["wallet","Wallet"],["helper","Be a helper"]] as const).map(([id,label])=>
          <Button key={id} role="tab" aria-selected={tab===id} variant={tab===id?"default":"ghost"} onClick={()=>{setTab(id);setError("");}} className={"flex-1 "+(tab===id?"bg-teal-800 hover:bg-teal-900":"")}>{label}</Button>)}
      </div>
      {(loadError||error) && <p role="alert" className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error || "Could not load community help. Retry shortly."}</p>}
      {isLoading && <p role="status">Loading community help…</p>}
      {data && <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="min-w-0 rounded-2xl border bg-white p-4 sm:p-6">
          {tab==="book" && <>
            <div className="flex items-center gap-3"><HandHeart className="h-7 w-7 text-teal-700"/><h2 className="text-xl font-semibold">Find help nearby</h2></div>
            <p className="mt-2 text-sm text-slate-600">Available approved helpers within 5 km receive your request.</p>
            {active ? <div className="mt-5 space-y-4 rounded-xl border border-teal-200 bg-teal-50 p-4">
              <strong>{active.status==="searching"?"Finding your helper…":(active.helper_name||"Your helper")+" accepted"}</strong>
              {active.status==="searching" && active.offered_distance_meters != null && <p className="text-sm text-slate-600">Helper offer sent · {(active.offered_distance_meters/1000).toFixed(2)} km away · {active.offered_eta_minutes ? active.offered_eta_minutes+" min road ETA" : "Route ETA unavailable"}</p>}
              {active.status==="accepted"&&<p role="status" className="text-sm text-slate-700">{active.helper_quiet?"Your helper is offline or hasn’t checked in recently. Arrival is not confirmed. You can cancel for a wallet refund.":"Acceptance does not confirm the helper has arrived."}</p>}
              {trackingCard(active)}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={action.isPending} onClick={()=>action.mutate({path:"/api/help/bookings/"+active.id+"/cancel"})}>Cancel & refund</Button>
                {active.status==="accepted" && <Button disabled={action.isPending} onClick={()=>action.mutate({path:"/api/help/bookings/"+active.id+"/complete"})}>Confirm completed</Button>}
              </div>
            </div> : <>
              <div className="my-5 flex items-center justify-between rounded-xl bg-teal-50 p-4"><div><strong>One help request</strong><p className="text-xs text-slate-600">₹60 helper earning · ₹29 platform share</p></div><strong className="text-3xl">₹89</strong></div>
              <LocationPicker value={selected} onChange={setSelected} title="Where do you need help?"/>
              <label className="mb-4 flex items-start gap-2 text-sm"><input type="checkbox" checked={share} onChange={e=>setShare(e.target.checked)} className="mt-1"/>Share moving GPS updates with my assigned helper while the request is active.</label>
              <label className="text-sm font-medium" htmlFor="help-note">What should your helper know?</label>
              <textarea id="help-note" value={note} onChange={e=>setNote(e.target.value)} maxLength={500} placeholder="Describe the help you need…" className="mt-2 min-h-20 w-full rounded-xl border p-3"/>
              {!data.demo&&data.balance<8900&&<p role="status" className="mt-3 text-sm text-slate-700">Wallet top-ups are not available. Free community SOS is on Home. For emergency services, <a href="tel:112" className="font-semibold underline">call 112</a>.</p>}
              <Button className="mt-4 min-h-12 w-full bg-teal-800 hover:bg-teal-900" disabled={busy||action.isPending||data.balance<8900} onClick={book}><Navigation className="mr-2 h-4 w-4"/>{busy?"Getting location…":data.balance<8900?(data.demo?"Add demo credit to book":"Paid booking unavailable"):"Request help · ₹89"}</Button>
              <p className="mt-3 text-xs text-slate-500">If no helper accepts, your ₹89 is refunded automatically.</p>
            </>}
          </>}
          {tab==="wallet" && <>
            <h2 className="flex items-center gap-2 text-xl font-semibold"><Wallet className="h-6 w-6 text-teal-700"/>Your wallet</h2>
            <p className="my-5 text-4xl font-bold">{money(data.balance)}</p>
            {data.demo ? <Button disabled={action.isPending||data.entries.some(e=>e.kind==="demo credit")} onClick={()=>action.mutate({path:"/api/help/demo-credit"})}>Add ₹267 demo credit once</Button> : <p className="text-sm">Online top-up is unavailable.</p>}
            <h3 className="mb-3 mt-8 font-semibold">Transactions</h3>
            {data.entries.length===0 && <p className="text-sm text-slate-500">No transactions yet.</p>}
            {data.entries.map(e=><div key={e.id} className="flex justify-between gap-4 border-b py-3"><div><p className="capitalize">{e.kind}</p><p className="text-xs text-slate-500">{new Date(e.created_at).toLocaleString()}</p></div><strong className={e.amount>0?"text-teal-700":""}>{e.amount>0?"+":""}{money(e.amount)}</strong></div>)}
          </>}
          {tab==="helper" && <>
            <h2 className="flex items-center gap-2 text-xl font-semibold"><a className="emergency-dial whitespace-nowrap" href="tel:112">Call 112</a>Helper dashboard</h2>
            <p className="my-3 text-sm text-slate-600">Earn ₹60 after completed community help. Three rejections in a day limit availability for 24 hours.</p>
            {!data.helper ? <form className="space-y-3" onSubmit={e=>{e.preventDefault();action.mutate({path:"/api/help/apply",body:{email}});}}><label htmlFor="helper-email" className="text-sm">Email for helper updates</label><Input id="helper-email" type="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="you@example.com"/><Button disabled={action.isPending}>Apply to be a helper</Button></form> :
              !data.helper.approved ? <p className="rounded-xl bg-amber-50 p-4 text-sm">Application received. An admin must approve your account.</p> :
              <div className="my-5 space-y-3 rounded-xl border p-4"><p className="flex items-center gap-2 font-semibold"><Radio className="h-4 w-4 text-teal-700"/>{data.helper.available&&data.helper.location_consent?"Available nearby":"Offline"}</p>
                {blocked && <p className="text-sm text-red-700">Blocked until {new Date(data.helper.blocked_until!).toLocaleString()}</p>}
                <p className="text-xs text-slate-600">Going available shares GPS for matching. When you accept a request, you can share your live location with the requester.</p>
                <Button disabled={busy||blocked||location.status==="locating"} onClick={availability}>{busy?"Updating…":data.helper.available&&data.helper.location_consent?"Go offline":"Go available with GPS"}</Button>
                {data.helper.available&&location.error&&<p className="text-xs text-amber-800">{location.error}</p>}
              </div>}
            {data.helper?.approved && <div className="mt-6 border-t pt-5"><EmergencyPanel helperOnly/></div>}
            {data.offers.map(o=><div key={o.id} className="mt-5 rounded-xl border-2 border-teal-600 p-4"><strong>Someone nearby needs help</strong><p className="my-2 text-sm">{o.note||"No additional details"}</p>{o.distance_meters != null && <p className="my-2 text-sm">{(o.distance_meters/1000).toFixed(2)} km away · {o.eta_minutes ? o.eta_minutes+" min road ETA" : "Route ETA unavailable"}</p>}<p className="text-xs"><Clock3 className="mr-1 inline h-3 w-3"/>Expires {new Date(o.expires_at).toLocaleTimeString()}</p><div className="mt-3 flex flex-wrap gap-2"><Button disabled={busy||action.isPending} onClick={async()=>{
              setBusy(true);setError("");try{
                await action.mutateAsync({path:"/api/help/offers/"+o.id+"/accept",body:{shareConsent:!!tracking.helper?.location_consent}});
              }catch(e){setError((e as Error).message);}finally{setBusy(false);}
            }}>{tracking.helper?.location_consent?"Accept & share live location":"Accept"}</Button><Button variant="outline" disabled={action.isPending} onClick={()=>action.mutate({path:"/api/help/offers/"+o.id+"/reject"})}>Reject</Button></div></div>)}
            {data.bookings.filter(b=>b.helper_id===user?.id&&b.status==="accepted").map(b=><div key={b.id} className="mt-5 space-y-3 rounded-xl bg-teal-50 p-4"><strong>Accepted request</strong><p className="text-sm">{b.note}</p>{trackingCard(b)}<p className="text-xs">SMS: {b.notification_status?.sms?.status||"pending"} · Call: {b.notification_status?.call?.status||"pending"}{b.email_fallback_status&&" · Email fallback: "+b.email_fallback_status}</p><p className="text-xs">The requester confirms completion to release your earning.</p></div>)}
          </>}
        </section>
        <aside className="space-y-4">
          <div className="rounded-2xl bg-slate-900 p-5 text-white"><p className="text-xs text-slate-300">Available balance</p><p className="mt-2 text-3xl font-semibold">{money(data.balance)}</p><button className="mt-4 text-sm text-teal-200 underline" onClick={()=>setTab("wallet")}>View wallet history</button></div>
          <div className="rounded-2xl border bg-white p-5"><h2 className="mb-3 flex items-center gap-2 font-semibold"><Bell className="h-4 w-4"/>Inbox</h2>{data.inbox.length===0?<p className="text-sm text-slate-500">No messages.</p>:data.inbox.map(i=><p key={i.id} className="border-b py-3 text-sm">{i.message}</p>)}</div>
          <div className="rounded-2xl border bg-white p-5"><h2 className="mb-3 font-semibold">Recent requests</h2>{data.bookings.length===0?<p className="text-sm text-slate-500">No requests yet.</p>:data.bookings.slice(0,5).map(b=><div key={b.id} className="border-b py-3 text-sm"><span className="font-medium capitalize">{b.status==="unmatched"?"No helper available · Refunded":b.status}</span><p className="mt-1 text-xs text-slate-500">{new Date(b.created_at).toLocaleString()}</p></div>)}</div>
        </aside>
      </div>}
    </main>
  </div>;
}

function AdminHelp({onBack}: {onBack:()=>void}) {
  const action = useHelpAction();
  const {data,error,isLoading} = useQuery<{helpers:any[];bookings:Booking[]}>({queryKey:["/api/help/admin"],refetchInterval:5000});
  return <div className="min-h-screen bg-slate-50"><PageHeader onBack={onBack} title="Community operations"/><main className="mx-auto max-w-6xl p-5">
    <h1 className="mb-6 text-2xl font-bold">Community operations</h1>
    {error && <p role="alert">Could not load applications.</p>}{isLoading&&<p>Loading…</p>}
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="rounded-2xl border bg-white p-6"><h2 className="mb-4 text-lg font-semibold">Helper applications</h2>{data?.helpers.length===0&&<p>No applications yet.</p>}{data?.helpers.map(h=><div key={h.user_id} className="mb-3 rounded-xl border p-4"><strong>{h.full_name||h.username}</strong><p className="break-all text-sm text-slate-500">{h.email}</p><p className="my-2 text-sm">{h.approved?"Approved by operator · email not verified":"Awaiting review"}</p>{h.approved&&<Button variant="outline" disabled={action.isPending} onClick={()=>{if(window.confirm("Suspend this helper’s access to new assignments?"))action.mutate({path:"/api/help/admin/"+h.user_id+"/suspend"});}}>Suspend approval</Button>}{!h.approved&&<Button disabled={action.isPending} onClick={()=>action.mutate({path:"/api/help/admin/"+h.user_id+"/approve"})}>Approve helper</Button>}</div>)}</section>
      <section className="rounded-2xl border bg-white p-6"><h2 className="mb-4 text-lg font-semibold">Recent bookings</h2>{data?.bookings.map(b=><div key={b.id} className="border-b py-3 text-sm"><strong className="capitalize">{b.status}</strong><p className="break-all text-slate-500">{b.id}</p></div>)}</section>
    </div>
  </main></div>;
}
