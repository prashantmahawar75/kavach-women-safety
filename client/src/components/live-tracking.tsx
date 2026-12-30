import { useState } from "react";
import { LocateFixed, Radio, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import MapView, { type MapMarker } from "@/components/map-view";
import { useTracking, type TrackingSession } from "@/hooks/use-tracking";
import { preciseLocation, useDeviceLocation } from "@/lib/location";

export function sessionMarkers(session: TrackingSession): MapMarker[] {
  const markers: MapMarker[] = [{
    ...session.initial, id: "initial-" + session.id,
    label: "Last reported requester location", color: "#64748b",
  }];
  if (session.self) markers.push({ ...session.self, id: "self-" + session.id, label: "Your last shared fix", color: "#0284c7" });
  if (session.peer) markers.push({ ...session.peer, id: "peer-" + session.id, label: session.role === "requester" ? "Helper live position" : "Requester live position", color: "#0f766e" });
  return markers;
}

export default function LiveTracking({ session }: { session: TrackingSession }) {
  const tracking = useTracking();
  const location = useDeviceLocation();
  const ready=location.status==="ready"&&preciseLocation(location.point);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const peerName = session.role === "requester" ? "Helper" : "Requester";
  return <div className="space-y-3 rounded-xl border border-teal-100 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 text-sm font-semibold"><Radio className="h-4 w-4 text-teal-700"/>Live location</h4>
      <span className={"rounded-full px-2 py-1 text-xs font-medium " + (session.sharing && ready && session.self ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600")}>
        {session.stopPending?"Paused here · confirming stop":session.sharing ? !ready || !session.self ? "Waiting for GPS" : "Sharing your location" : "Sharing off"}
      </span>
    </div>
    <p className="text-xs text-slate-600">Map tiles use OpenStreetMap. If road routing is enabled, the configured route service receives the two points to estimate travel time. No traffic guarantee.</p>
    <MapView className="h-[260px]" fitMarkers markers={sessionMarkers(session)}/>
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-600">
      <span>● <span className="text-blue-700">Your position</span></span><span>● <span className="text-teal-800">{peerName}</span></span><span>● Last reported point</span>
    </div>
    {session.peer ? <p className="text-sm text-slate-700" role="status">{peerName} updated at {new Date(session.peer.capturedAt).toLocaleTimeString()} · ±{Math.round(session.peer.accuracy)} m</p> :
      <p className="text-xs text-slate-600">{session.status === "searching" ? "Your location becomes visible to the assigned helper on acceptance." : peerName + " has not shared a recent live location."}</p>}
    {session.route?.distanceMeters !== undefined && <p className="text-xs text-slate-600">Straight-line distance {(session.route.distanceMeters / 1000).toFixed(2)} km{session.route.etaMinutes ? " · ETA " + session.route.etaMinutes + " min (" + session.route.etaSource + ")" : " · Route ETA unavailable"}{session.route.destination==="initial" && " · To the last reported point"}</p>}
    {session.sharing&&!ready&&location.point&&<p className="text-xs text-slate-600">Last device fix at {new Date(location.point.capturedAt).toLocaleTimeString()} · ±{Math.round(location.point.accuracy)} m. Waiting for a fresh, sufficiently accurate update.</p>}
    {(error || tracking.error || (session.sharing && location.error)) && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">{error || tracking.error || location.error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant={session.sharing ? "outline" : "default"} disabled={busy} onClick={async () => {
        setBusy(true); setError("");
        try {
          if (session.sharing) await tracking.stop(session.kind, session.id);
          else await tracking.start(session.kind, session.id);
        } catch (e) { setError((e as Error).message); }
        finally { setBusy(false); }
      }}><LocateFixed className="mr-1.5 h-4 w-4"/>{session.sharing ? "Stop sharing" : "Share my live location"}</Button>
      {session.role === "helper" && <a className="flex items-center gap-1 text-sm font-medium text-teal-800 underline" target="_blank" rel="noreferrer" href={"https://maps.google.com/?q=" + (session.peer || session.initial).latitude + "," + (session.peer || session.initial).longitude}><MapPin className="h-4 w-4"/>Directions</a>}
    </div>
    <p className="text-xs text-slate-500">Location updates while Kavach is open and device GPS is available. Sharing ends with the request.</p>
  </div>;
}
