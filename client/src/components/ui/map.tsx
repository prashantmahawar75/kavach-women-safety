import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { Button } from "@/components/ui/button";
import MapView, { type MapMarker } from "@/components/map-view";
import { currentLocation, useDeviceLocation, type Coordinates } from "@/lib/location";
import type { MapZone } from "@/types";

interface MapProps {
  height?: string;
  onLocationSelect?: (lat: number, lng: number, address: string) => void;
  onZoneClick?: (zone: MapZone) => void;
  isAdmin?: boolean;
  onMapClick?: (lat: number, lng: number) => void;
  liveMarkers?: MapMarker[];
}
const emptyMarkers: MapMarker[] = [];

export default function Map({ height = "h-96", onLocationSelect, onZoneClick, isAdmin = false, onMapClick, liveMarkers = emptyMarkers }: MapProps) {
  const location = useDeviceLocation();
  const [focus, setFocus] = useState<Coordinates | null>(null);
  const { data: zones, isLoading, error } = useQuery<MapZone[]>({
    queryKey: ["/api/zones"], refetchInterval: 30000,
  });
  const markers = useMemo(() => {
    const items: MapMarker[] = (zones || []).map(zone => ({
      id: zone.id, latitude: Number(zone.latitude), longitude: Number(zone.longitude), label: zone.name + " · " + zone.riskLevel + " risk",
      color: zone.riskLevel === "high" ? "#dc2626" : zone.riskLevel === "medium" ? "#ea580c" : zone.riskLevel==="unknown"?"#64748b":"#0f766e",
      radius: zone.radius || 100, onClick: onZoneClick ? () => onZoneClick(zone) : undefined,
    }));
    if (location.point && !isAdmin) items.push({ ...location.point, id: "you", label: "Last device fix · "+new Date(location.point.capturedAt).toLocaleTimeString()+" · ±"+Math.round(location.point.accuracy)+" m", color: "#0284c7" });
    return [...items, ...liveMarkers];
  }, [zones, location.point, onZoneClick, isAdmin, liveMarkers]);
  async function locate() {
    try { setFocus({ ...await currentLocation(true) }); } catch { /* Location status is displayed below. */ }
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-600">
        {[["#16a34a", "Lower reported risk"], ["#ea580c", "Medium risk"], ["#dc2626", "High risk"], ["#0284c7", "Your last fix"]].map(([color, label]) =>
          <span className="inline-flex items-center gap-1.5" key={label}><span className="h-2.5 w-2.5 rounded-full" style={{ background: color }}/>{label}</span>
        )}
      </div>
      {!isAdmin && <Button variant="outline" size="sm" onClick={locate} disabled={location.status === "locating"}><LocateFixed className="mr-2 h-4 w-4"/>{location.status === "locating" ? "Locating…" : "My location"}</Button>}
    </div>
    {!isAdmin && location.error && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900" role="status">{location.error}</p>}
    {error && <p className="text-xs text-red-700">Safety zones could not be refreshed. Try again shortly.</p>}
    <MapView markers={markers} focus={isAdmin ? null : focus || location.point} fitMarkers={isAdmin || !location.point} className={height} onSelect={onMapClick || onLocationSelect ? point => {
      onMapClick?.(point.latitude, point.longitude);
      onLocationSelect?.(point.latitude, point.longitude, point.latitude.toFixed(5) + ", " + point.longitude.toFixed(5));
    } : undefined}/>
    <p className="text-xs text-slate-500">{isLoading ? "Loading safety zones…" : (zones?.length || 0) + " reported safety zones"} · Map reports are community observations, not a guarantee of safety.</p>
  </div>;
}
