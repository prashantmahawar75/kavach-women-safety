import { useState } from "react";
import { LocateFixed, MapPin } from "lucide-react";
import { Button } from "./ui/button";
import MapView from "./map-view";
import { currentLocation, recentLocation, useDeviceLocation, type Coordinates, type LocatedPoint } from "@/lib/location";

export type SelectedLocation = LocatedPoint | (Coordinates & { source: "manual" });

export default function LocationPicker({ onChange, value, title = "Your location" }: {
  onChange: (point: SelectedLocation) => void;
  value?: SelectedLocation | null;
  title?: string;
}) {
  const location = useDeviceLocation();
  const [localPoint, setLocalPoint] = useState<SelectedLocation | null>(null);
  const point = value === undefined ? localPoint : value;
  const [error, setError] = useState("");
  const [showMap,setShowMap]=useState(false);
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  function select(p: SelectedLocation) {
    setLocalPoint(p);
    onChange(p);
    setError("");
  }
  async function gps() {
    setError("");
    try { select(await currentLocation()); }
    catch (e) { setError((e as Error).message); }
  }
  return <section className="my-4 space-y-3 rounded-xl border border-slate-200 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold"><MapPin className="h-4 w-4 text-teal-700"/>{title}</h3>
      <Button type="button" variant="outline" size="sm" disabled={location.status === "locating"} onClick={gps}>
        <LocateFixed className="mr-2 h-4 w-4"/>{location.status === "locating" ? "Locating…" : "Use my location"}
      </Button>
    </div>
    <p className="text-xs text-slate-600">Use your device, place a pin, or enter coordinates. Map tiles are provided by OpenStreetMap.</p>
    {(error || (!point && location.error)) && <div role="alert" className="space-y-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
      <p>{error || location.error}</p>
      <p>You can choose a pin while GPS is unavailable. Moving-location updates need a working device GPS fix.</p>
      <Button type="button" size="sm" variant="outline" onClick={async () => { try { select(await currentLocation(true)); } catch (e) { setError((e as Error).message); } }}>Retry GPS</Button>
    </div>}
    <button className="min-h-11 font-semibold text-sm text-teal-800 underline" type="button" aria-expanded={showMap} onClick={()=>setShowMap(!showMap)}>{showMap?"Hide map":"Choose a point on the map"}</button>
    {showMap&&<MapView className="h-[240px] sm:h-[300px]" focus={point || location.point}
      markers={point ? [{ ...point, id: "selected", label: point.source === "gps" ? "Device location" : "Selected pin", color: "#0f766e" }] : []}
      onSelect={p => select({ ...p, source: "manual" })}/>}
    {point && <p role="status" className="rounded-lg bg-teal-50 p-3 text-xs text-teal-900">
      <strong>{point.source === "gps" ? !recentLocation(point)?"Last known GPS; refresh before use":point.accuracy>250?"Approximate GPS; consider a manual pin":"GPS acquired" : "Selected map pin"}</strong> · {point.latitude.toFixed(5)}, {point.longitude.toFixed(5)}
      {point.source === "gps" && " · ±" + Math.round(point.accuracy) + " m · " + new Date(point.capturedAt).toLocaleTimeString()}
    </p>}
    <details>
      <summary className="cursor-pointer text-xs font-medium text-slate-600">Enter coordinates</summary>
      <div className="mt-3 flex flex-wrap gap-2">
        <input aria-label="Latitude" className="min-w-0 w-28 rounded border p-2 text-sm" inputMode="decimal" placeholder="Latitude" value={lat} onChange={e => setLat(e.target.value)}/>
        <input aria-label="Longitude" className="min-w-0 w-28 rounded border p-2 text-sm" inputMode="decimal" placeholder="Longitude" value={lng} onChange={e => setLng(e.target.value)}/>
        <Button type="button" size="sm" variant="outline" onClick={() => {
          const a = Number(lat), b = Number(lng);
          if (!lat.trim() || !lng.trim() || !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) {
            setError("Enter valid latitude and longitude.");
            return;
          }
          select({ latitude: a, longitude: b, source: "manual" });
        }}>Set location</Button>
      </div>
    </details>
  </section>;
}
