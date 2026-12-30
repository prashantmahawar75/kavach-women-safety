import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { Coordinates } from "@/lib/location";

export type MapMarker = Coordinates & { id: string; label: string; color: string; accuracy?: number; radius?: number; onClick?: () => void };
const INDIA: L.LatLngTuple = [22.5, 79];

export default function MapView({ markers, onSelect, focus, className = "h-64", fitMarkers = false }: {
  markers: MapMarker[];
  onSelect?: (point: Coordinates) => void;
  focus?: Coordinates | null;
  className?: string;
  fitMarkers?: boolean;
}) {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const clickHandler = useRef(onSelect);
  clickHandler.current = onSelect;
  const [tileError, setTileError] = useState(false);
  const [ready, setReady] = useState(false);
  const fitted = useRef("");
  const [recenter,setRecenter]=useState(0);
  const lastFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!element.current) return;
    const map = L.map(element.current, { scrollWheelZoom: false }).setView(INDIA, 5);
    instance.current = map;
    layer.current = L.layerGroup().addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
      maxZoom: 19,
    }).on("tileerror", () => setTileError(true)).on("tileload", () => setTileError(false)).addTo(map);
    map.on("click", event => clickHandler.current?.({ latitude: event.latlng.lat, longitude: event.latlng.lng }));
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(element.current);
    setReady(true);
    return () => {
      observer.disconnect();
      map.remove();
      instance.current = null;
      layer.current = null;
    };
  }, []);
  useEffect(() => {
    if (!ready || !layer.current || !instance.current) return;
    const currentLayer = layer.current;
    currentLayer.clearLayers();
    const bounds = L.latLngBounds([]);
    for (const marker of markers) {
      if (!Number.isFinite(marker.latitude) || !Number.isFinite(marker.longitude)) continue;
      const position: L.LatLngTuple = [marker.latitude, marker.longitude];
      bounds.extend(position);
      if (marker.accuracy && marker.accuracy > 0) {
        L.circle(position, { radius: marker.accuracy, color: marker.color, fillOpacity: 0.08, weight: 1, interactive: false }).addTo(currentLayer);
      }
      const dot = marker.radius
        ? L.circle(position, { radius: marker.radius, color: marker.color, weight: 2, fillOpacity: 0.25 })
        : L.circleMarker(position, { radius: 9, color: "white", weight: 3, fillColor: marker.color, fillOpacity: 1 });
      const label = document.createElement("span");
      label.textContent = marker.label;
      dot.addTo(currentLayer).bindTooltip(label);
      if (marker.onClick) dot.on("click", event => {
        L.DomEvent.stopPropagation(event);
        marker.onClick?.();
      });
    }
    const group=markers.map(m=>m.id).sort().join(",")+":"+recenter;
    if (fitMarkers && fitted.current!==group && bounds.isValid()) {
      instance.current.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
      fitted.current = group;
    }
  }, [markers, ready, fitMarkers,recenter]);
  useEffect(() => {
    if (!ready || !focus || !instance.current) return;
    const key = focus.latitude + "," + focus.longitude;
    if (key === lastFocus.current) return;
    lastFocus.current = key;
    instance.current.setView([focus.latitude, focus.longitude], Math.max(instance.current.getZoom(), 15));
  }, [focus, ready]);
  return <div className="relative isolate overflow-hidden rounded-xl bg-slate-100">
    <div ref={element} aria-label="Interactive map" className={className} data-testid="map-container"/>
    {fitMarkers&&<button type="button" className="absolute z-[500] top-2 right-2 bg-white px-3 rounded border text-sm min-h-11" onClick={()=>setRecenter(n=>n+1)}>Fit all points</button>}
    {tileError && <p role="status" className="absolute bottom-8 left-2 right-2 z-[500] rounded-lg bg-white/95 p-2 text-xs text-slate-700 shadow">Some map tiles are unavailable. Location markers still show the reported coordinates.</p>}
  </div>;
}
