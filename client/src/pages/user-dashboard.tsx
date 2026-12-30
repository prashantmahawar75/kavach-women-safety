import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { Shield, Plus, LogOut, UserCircle, HandHeart, MapPin, Radio, LocateFixed, ChevronRight, AlertTriangle, Wallet, Clock3 } from "lucide-react";
import Map from "@/components/ui/map";
import EmergencyModal from "@/components/emergency-modal";
import ReportModal from "@/components/report-modal";
import ZoneInfoModal from "@/components/zone-info-modal";
import ProfilePage from "@/pages/profile";
import HelpPage from "./help";
import { useTracking } from "@/hooks/use-tracking";
import { currentLocation, preciseLocation, recentLocation, useDeviceLocation } from "@/lib/location";
import { sessionMarkers } from "@/components/live-tracking";
import type { MapZone } from "@/types";
import type { Report } from "@shared/schema";

export default function UserDashboard() {
  const [page, setPage] = useState<"home"|"profile"|"book"|"wallet"|"helper">("home");
  const [showSOS,setShowSOS] = useState(false);
  const [showReport,setShowReport] = useState(false);
  const [selectedZone,setSelectedZone] = useState<MapZone|null>(null);
  const {user,logout} = useAuth();
  const location = useDeviceLocation();
  const recent=location.status==="ready"&&recentLocation(location.point), precise=recent&&preciseLocation(location.point,60000);
  const tracking = useTracking();
  const {data: reports=[],isLoading,error} = useQuery<Report[]>({queryKey:["/api/reports"]});
  const liveMarkers = tracking.sessions.flatMap(sessionMarkers);
  const activeSOS = tracking.sessions.some(s=>s.kind==="sos");
  const activeBooking = tracking.sessions.some(s=>s.kind==="booking");
  const firstName = (user?.fullName || user?.username || "there").split(" ")[0];

  if(page==="profile") return <ProfilePage onBack={()=>setPage("home")}/>;
  if(page!=="home") return <HelpPage initialTab={page} onBack={()=>setPage("home")}/>;

  return <div className="min-h-screen bg-[#f4f7f6] text-slate-900">
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-3 px-4 py-3 sm:px-7">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-800 text-white"><Shield className="h-6 w-6"/></div>
          <div><h1 className="text-xl font-bold tracking-tight">Kavach</h1><p className="text-[11px] font-medium text-slate-500">Community safety</p></div>
        </div>
        <nav className="hidden items-center gap-1 md:flex" aria-label="Main navigation">
          <Button variant="ghost" className="bg-teal-50 text-teal-800"><MapPin className="mr-2 h-4 w-4"/>Safety map</Button>
          <Button variant="ghost" onClick={()=>setPage("book")}><HandHeart className="mr-2 h-4 w-4"/>Find help</Button>
          <Button variant="ghost" onClick={()=>setPage("helper")}><Shield className="mr-2 h-4 w-4"/>Be a helper</Button>
          <Button variant="ghost" onClick={()=>setPage("wallet")}><Wallet className="mr-2 h-4 w-4"/>Wallet</Button>
        </nav>
        <div className="flex items-center gap-1">
          <a href="tel:112" className="emergency-dial px-2 sm:px-4">Call 112</a>
          <Button variant="ghost" size="sm" onClick={()=>setPage("profile")} data-testid="button-profile" aria-label="Profile"><UserCircle className="h-5 w-5"/></Button>
          <Button variant="ghost" size="sm" onClick={logout} data-testid="button-logout" aria-label="Log out"><LogOut className="h-5 w-5"/></Button>
        </div>
      </div>
    </header>
    <main className="mx-auto max-w-[1600px] px-4 py-5 sm:px-7">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-sm font-medium text-teal-800" data-testid="text-welcome">Hello, {firstName}</p><h2 className="mt-1 text-2xl font-bold tracking-tight sm:text-[30px]">Safety near you</h2></div>
        <Button size="sm" variant="outline" onClick={()=>setShowReport(true)} data-testid="button-report-incident"><Plus className="mr-1.5 h-4 w-4"/>Report an incident</Button>
      </div>

      <div className="mb-4 flex gap-2 xl:hidden"><Button className="h-12 flex-1 bg-red-600 text-base font-semibold hover:bg-red-700" onClick={()=>setShowSOS(true)}><AlertTriangle className="mr-2 h-5 w-5"/>{activeSOS?"View active SOS":"Send SOS"}</Button><Button variant="outline" className="h-12" onClick={()=>setPage("book")}><HandHeart className="mr-2 h-4 w-4"/>{activeBooking?"Track help":"Find help"}</Button></div>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_330px]">
        <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="text-lg font-bold">Explore safety zones</h3><p className="text-xs text-slate-500">Tap a reported area to see details.</p></div>
            <span className={"inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium "+(precise?"bg-emerald-50 text-emerald-800":"bg-slate-100 text-slate-600")}><LocateFixed className="h-3.5 w-3.5"/>{precise?"Location available":recent?"Approximate location":location.point?"Last known location":"Locate yourself"}</span>
          </div>
          <Map height="h-[52vh] min-h-[360px] xl:h-[calc(100vh-255px)] xl:min-h-[500px]" liveMarkers={liveMarkers} onZoneClick={setSelectedZone}/>
        </section>
        <aside className="space-y-4">
          <section className="hidden rounded-2xl bg-[#0d3737] p-5 text-white shadow-sm xl:block">
            <p className="text-xs font-medium text-teal-200">Emergency support</p>
            <h3 className="mt-2 text-xl font-bold">Need help right now?</h3>
            <p className="mt-2 text-sm leading-relaxed text-teal-50/80">Alert nearby helpers and share your current location.</p>
            <Button className="mt-4 h-12 w-full bg-red-600 text-base font-semibold hover:bg-red-700" onClick={()=>setShowSOS(true)} data-testid="button-emergency" aria-label="Emergency Button"><AlertTriangle className="mr-2 h-5 w-5"/>{activeSOS?"View active SOS":"Send SOS"}</Button>
            <a href="tel:112" className="mt-3 block text-center text-xs font-medium text-teal-100 underline underline-offset-4">Call 112 for emergency services</a>
          </section>
          <section className="rounded-2xl border bg-white p-4">
            <h3 className="text-sm font-semibold">Your location</h3>
            <div className="my-3 flex items-start gap-2"><span className={"mt-1 h-2.5 w-2.5 shrink-0 rounded-full "+(precise?"bg-emerald-500":"bg-slate-300")}/><div className="min-w-0">
              <p className="text-sm font-medium">{precise?"Recent device fix":recent?"Approximate device fix":location.status==="locating"?"Getting location…":location.status==="error"?"GPS needs attention":location.point?"Last known only · not live":"Location inactive"}</p>
              <p className="mt-1 text-xs text-slate-500">{location.point ? "Last fix "+new Date(location.point.capturedAt).toLocaleTimeString()+" · ±"+Math.round(location.point.accuracy)+" m" : "Enable GPS to find support near you."}</p>
            </div></div>
            <Button variant="outline" className="w-full" disabled={location.status==="locating"} onClick={()=>void currentLocation(true).catch(()=>{})}><LocateFixed className="mr-2 h-4 w-4"/>Refresh location</Button>
          </section>
          <section className="overflow-hidden rounded-2xl border bg-white">
            <button className="flex w-full items-center gap-3 p-4 text-left hover:bg-teal-50" onClick={()=>setPage("book")}><span className="rounded-xl bg-teal-50 p-2.5 text-teal-700"><HandHeart className="h-5 w-5"/></span><span className="flex-1"><strong className="block text-sm">{activeBooking?"Track active booking":"Find nearby help"}</strong><span className="text-xs text-slate-500">Community support · ₹89</span></span><ChevronRight className="h-4 w-4 text-slate-400"/></button>
            <button className="flex w-full items-center gap-3 border-t p-4 text-left hover:bg-teal-50" onClick={()=>setPage("helper")}><span className="rounded-xl bg-teal-50 p-2.5 text-teal-700"><Shield className="h-5 w-5"/></span><span className="flex-1"><strong className="block text-sm">Be a helper</strong><span className="text-xs text-slate-500">Availability and incoming requests</span></span><ChevronRight className="h-4 w-4 text-slate-400"/></button>
          </section>
          {tracking.sessions.length>0 && <section className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-900"><Radio className="mr-2 inline h-4 w-4"/>{tracking.sessions.length} active request{tracking.sessions.length===1?"":"s"} · {tracking.sessions.some(s=>s.sharing)?"Live sharing enabled":"Live sharing off"}</section>}
          <section className="rounded-2xl border bg-white p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><Clock3 className="h-4 w-4 text-slate-500"/>Your recent reports</h3>
            {isLoading?<p className="mt-4 text-xs text-slate-500">Loading reports…</p>:error?<p className="mt-4 text-xs text-red-700">Unable to load reports.</p>:reports.length===0?<div className="mt-4"><p className="text-xs text-slate-500">No incidents reported yet.</p><button onClick={()=>setShowReport(true)} className="mt-2 text-xs font-semibold text-teal-800 underline">Submit your first report</button></div>:
              <div className="mt-3 max-h-52 space-y-2 overflow-auto">{reports.map(report=><div key={report.id} className="rounded-lg border p-3" data-testid={"report-"+report.id}><div className="flex flex-wrap items-center justify-between gap-2"><strong className="capitalize text-xs">{report.incidentType}</strong><Badge variant="secondary" className="text-[10px] capitalize">{report.status||"pending"}</Badge></div><p className="mt-1 text-xs text-slate-500">{report.location}</p></div>)}</div>}
          </section>
        </aside>
      </div>
      <a href="tel:112" className="mt-4 block text-center text-sm font-medium text-red-700 underline xl:hidden">Call 112 for emergency services</a>
      <div className="mt-5 flex flex-wrap gap-2 md:hidden">
        <Button className="flex-1" variant="outline" onClick={()=>setPage("book")}><HandHeart className="mr-2 h-4 w-4"/>Find help</Button>
        <Button className="flex-1" variant="outline" onClick={()=>setPage("helper")}><Shield className="mr-2 h-4 w-4"/>Helper</Button>
        <Button className="flex-1" variant="outline" onClick={()=>setPage("wallet")}><Wallet className="mr-2 h-4 w-4"/>Wallet</Button>
      </div>
    </main>
    {showSOS && <EmergencyModal isOpen onClose={()=>setShowSOS(false)}/>}
    {showReport && <ReportModal isOpen onClose={()=>setShowReport(false)}/>}
    <ZoneInfoModal isOpen={!!selectedZone} onClose={()=>setSelectedZone(null)} zone={selectedZone}/>
  </div>;
}
