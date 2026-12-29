import { useSyncExternalStore } from "react";

export type Coordinates = { latitude: number; longitude: number };
export type LocatedPoint = Coordinates & {
  accuracy: number;
  capturedAt: string;
  source: "gps";
};
type Permission = PermissionState | "unknown";
type LocationState = {
  point: LocatedPoint | null;
  status: "idle" | "locating" | "ready" | "error";
  error: string | null;
  permission: Permission;
};

let state: LocationState = { point: null, status: "idle", error: null, permission: "unknown" };
const listeners = new Set<() => void>();
let pending: Promise<LocatedPoint> | null = null;
let watch: number | null = null;
let watchUsers = 0;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
const positionTimeout = 12000;

function publish(update: Partial<LocationState>) {
  state = { ...state, ...update };
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useDeviceLocation() {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

async function permissionState(): Promise<Permission> {
  try {
    if (!navigator.permissions) return "unknown";
    return (await navigator.permissions.query({ name: "geolocation" })).state;
  } catch {
    return "unknown";
  }
}
function capture(position: GeolocationPosition): LocatedPoint {
  const point: LocatedPoint = {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracy: position.coords.accuracy,
    capturedAt: new Date(position.timestamp).toISOString(),
    source: "gps",
  };
  // Keep the newest fix when a concurrent browser callback returns an older one.
  if (!state.point || Date.parse(point.capturedAt) >= Date.parse(state.point.capturedAt)) {
    publish({ point, status: "ready", error: null, permission: "granted" });
  }
  return state.point!;
}

export function locationError(error: Pick<GeolocationPositionError, "code" | "message">, permission: Permission) {
  if (error.code === 1 && permission === "denied")
    return "Location is blocked for this site. Open the address-bar site settings, allow Location, and retry.";
  if (error.code === 1)
    return permission === "granted"
      ? "This site has permission, but your device or browser location provider refused the request. Check Windows Location services and desktop app access, then retry."
      : "The browser refused the location request. Check this site's location access and your device location services.";
  if (error.code === 2) return "Your device could not obtain a position. Check location services and network connectivity, then retry.";
  return "This device did not return a location in time. Try again, use your phone for live sharing, or select your current point on the request map.";
}

function getPosition(enableHighAccuracy: boolean): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject({ code: 3, message: "Location request timed out" }), positionTimeout);
    try {
      navigator.geolocation.getCurrentPosition(
        position => { clearTimeout(timer); resolve(position); },
        error => { clearTimeout(timer); reject(error); },
        { enableHighAccuracy, timeout: enableHighAccuracy ? 11000 : 7000, maximumAge: 15000 },
      );
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

export async function currentLocation(force = false): Promise<LocatedPoint> {
  if (!window.isSecureContext || !navigator.geolocation) {
    const error = window.isSecureContext ? "Geolocation is unavailable in this browser." : "Location requires a secure HTTPS page or localhost.";
    publish({ status: "error", error });
    throw new Error(error);
  }
  const permission = await permissionState();
  publish({ permission });
  if (permission === "denied") {
    const error = locationError({ code: 1, message: "" }, permission);
    publish({ status: "error", error, point: null });
    throw new Error(error);
  }
  if (!force && state.status === "ready" && state.point && Date.now() - Date.parse(state.point.capturedAt) < 60000) return state.point;
  if (pending) return pending;
  publish({ status: "locating", error: null });
  pending = (async () => {
    try {
      // Network-assisted location works well on laptops; request high accuracy when it fails.
      try {
        return capture(await getPosition(false));
      } catch (first) {
        const error = first as GeolocationPositionError;
        if (error.code === 1 && await permissionState() === "denied") throw first;
        return capture(await getPosition(true));
      }
    } catch (reason) {
      const permission = await permissionState();
      const error = locationError(reason as GeolocationPositionError, permission);
      publish({ status: "error", error, permission, ...(permission === "denied" ? { point: null } : {}) });
      throw new Error(error);
    }
  })();
  try { return await pending; } finally { pending = null; }
}

// One GPS watch services the whole signed-in app. GPS access only begins after a user action.
export function retainLocationWatch() {
  watchUsers++;
  if (watchUsers === 1 && navigator.geolocation && window.isSecureContext) {
    watch = navigator.geolocation.watchPosition(capture, async reason => {
      const permission = await permissionState();
      publish({ status: "error", error: locationError(reason, permission), permission,
        ...(permission === "denied" ? { point: null } : {}) });
    }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
    refreshTimer = setInterval(() => {
      if (state.permission !== "denied" && (!state.point || Date.now() - Date.parse(state.point.capturedAt) > 25000))
        void currentLocation(true).catch(() => {});
    }, 15000);
  }
  return () => {
    watchUsers--;
    if (watchUsers === 0) {
      if (watch !== null) navigator.geolocation.clearWatch(watch);
      if (refreshTimer) clearInterval(refreshTimer);
      watch = null;
      refreshTimer = null;
    }
  };
}
