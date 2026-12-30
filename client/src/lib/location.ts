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
  status: "idle" | "locating" | "ready" | "error" | "stale";
  error: string | null;
  permission: Permission;
};

let state: LocationState = { point: null, status: "idle", error: null, permission: "unknown" };
const listeners = new Set<() => void>();
let pending: { promise: Promise<LocatedPoint>; force: boolean; precise: boolean } | null = null;
let successfulFix = 0, denialEpoch = 0;
let watch: number | null = null, watchUsers = 0, watchGeneration = 0;
let watchHigh = true, watchStartedAt = 0, watchPaused=false;
let retryDelay = 2000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let staleTimer: ReturnType<typeof setTimeout> | null = null;
const positionTimeout = 12000;

export function recentLocation(point: LocatedPoint | null, maxAge = 60000, now = Date.now()) {
  const age = now - Date.parse(point?.capturedAt || "");
  return !!point && Number.isFinite(age) && age >= -10000 && age <= maxAge;
}
export function preciseLocation(point: LocatedPoint | null, maxAge = 45000, now = Date.now()) {
  return !!point && recentLocation(point, maxAge, now) && point.accuracy <= 250;
}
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
function markStale() {
  if (staleTimer) clearTimeout(staleTimer);
  staleTimer = null;
  const point = state.point;
  if (!point) return;
  const expire = () => {
    staleTimer = null;
    if (state.point === point && state.status === "ready" && !recentLocation(point))
      publish({ status: "stale", error: "The last device fix has expired. A fresh location is needed." });
  };
  staleTimer = setTimeout(expire, Math.max(1, Date.parse(point.capturedAt) + 60001 - Date.now()));
  (staleTimer as any).unref?.();
}
function asPoint(position: GeolocationPosition, notBefore = -Infinity): LocatedPoint {
  const {latitude,longitude,accuracy}=position.coords;
  const timestamp=position.timestamp;
  if(!Number.isFinite(latitude)||Math.abs(latitude)>90||!Number.isFinite(longitude)||Math.abs(longitude)>180||!Number.isFinite(accuracy)||accuracy<0||!Number.isFinite(timestamp)||timestamp<notBefore||timestamp<Date.now()-60000||timestamp>Date.now()+10000)
    throw {code:2,message:"Device returned an invalid or stale position"};
  return {latitude,longitude,accuracy,capturedAt:new Date(timestamp).toISOString(),source:"gps"};
}
function capture(point: LocatedPoint) {
  // A late response must not turn an older fix into an apparently current position.
  if (!state.point || Date.parse(point.capturedAt) >= Date.parse(state.point.capturedAt)) {
    successfulFix++;
    publish({ point, status: "ready", error: null, permission: "granted" });
    markStale();
    return true;
  }
  return false;
}
export function locationError(error: Pick<GeolocationPositionError, "code" | "message">, permission: Permission) {
  if (permission === "denied")
    return "Location is blocked for this site. Open the address-bar site settings, allow Location, and retry.";
  if (error.code === 1)
    return permission === "granted"
      ? "This site has permission, but your device or browser location provider refused the request. Check device location services and your browser’s location access, then retry."
      : "The browser refused the location request. Check this site's location access and your device location services.";
  if (error.code === 2) return "Your device could not obtain a position. Check location services and network connectivity, then retry.";
  return "This device did not return a location in time. Try again, use your phone for live sharing, or select your current point on the request map.";
}
function unavailable() {
  return !window.isSecureContext ? "Location requires a secure HTTPS page or localhost." :
    !navigator.geolocation ? "Geolocation is unavailable in this browser." : null;
}
function cancelRetry() {
  if(retryTimer)clearTimeout(retryTimer);
  retryTimer=null;
}
function clearNativeWatch() {
  watchGeneration++;
  if(watch!==null)navigator.geolocation.clearWatch(watch);
  watch=null;
}
function denySite(error:string) {
  denialEpoch++;
  watchPaused=true;
  cancelRetry();
  clearNativeWatch();
  if(staleTimer)clearTimeout(staleTimer);
  staleTimer=null;
  publish({status:"error",error,permission:"denied",point:null});
}
function getPosition(enableHighAccuracy: boolean,force=false): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject({ code: 3, message: "Location request timed out" }), positionTimeout);
    try {
      navigator.geolocation.getCurrentPosition(
        position => { clearTimeout(timer); resolve(position); },
        error => { clearTimeout(timer); reject(error); },
        { enableHighAccuracy, timeout: enableHighAccuracy ? 11000 : 7000, maximumAge: force ? 0 : 15000 },
      );
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}
async function requestLocation(force:boolean,precise:boolean):Promise<LocatedPoint>{
  const unsupported=unavailable();
  if(unsupported){publish({status:"error",error:unsupported});throw Error(unsupported);}
  const permission=await permissionState();
  if(permission==="denied"){const error=locationError({code:1,message:""},permission);denySite(error);throw Error(error);}
  const since=force?Date.now()-1500:-Infinity, started=successfulFix,epoch=denialEpoch;
  if(!force&&state.status==="ready"&&recentLocation(state.point)&&(!precise||preciseLocation(state.point)))return state.point!;
  publish({status:"locating",error:null,permission});
  try{
    let point:LocatedPoint;
    try{
      point=asPoint(await getPosition(false,force),since);
      if(precise&&!preciseLocation(point))throw {code:2,message:"A more accurate fix is required"};
    }catch(first){
      if((first as GeolocationPositionError).code===1&&await permissionState()==="denied")throw first;
      point=asPoint(await getPosition(true,force),since);
    }
    if(epoch!==denialEpoch)throw {code:1,message:"Location permission changed"};
    if(precise&&!preciseLocation(point)){
      capture(point);
      throw Error("The device fix is too approximate for moving GPS. Try again in a clearer area or choose a fixed meeting point.");
    }
    if(!capture(point)){
      // Do not substitute an older cached point for an explicitly fresh acquisition.
      if(state.status!=="ready"||!state.point||Date.parse(state.point.capturedAt)<since||!recentLocation(state.point)||(precise&&!preciseLocation(state.point)))throw {code:2,message:"A fresh position is required"};
      point=state.point;
    }
    if(watchUsers&&watch===null){watchPaused=false;retryDelay=2000;startWatch(false);}
    return point;
  }catch(reason){
    const permission=await permissionState(),error=reason instanceof Error&&reason.message.includes("too approximate")?reason.message:locationError(reason as GeolocationPositionError,permission);
    if(permission==="denied")denySite(error);
    else if(epoch===denialEpoch&&started===successfulFix)publish({status:"error",error,permission});
    throw Error(error);
  }
}
export async function currentLocation(force=false,precise=false):Promise<LocatedPoint>{
  if(pending){
    const inProgress=pending;
    if((!force||inProgress.force)&&(!precise||inProgress.precise))return inProgress.promise;
    await inProgress.promise.catch(()=>{});
    return currentLocation(force,precise);
  }
  const promise=requestLocation(force,precise);
  pending={promise,force,precise};
  try{return await promise;}finally{if(pending?.promise===promise)pending=null;}
}
export const currentLiveLocation=()=>currentLocation(true,true);

function scheduleWatchRetry(high:boolean) {
  if(!watchUsers||watchPaused||state.permission==="denied"||retryTimer)return;
  const delay=retryDelay;
  retryDelay=Math.min(30000,retryDelay*2);
  retryTimer=setTimeout(()=>{retryTimer=null;if(watchUsers&&!watchPaused&&state.permission!=="denied")startWatch(high);},delay);
}
function startWatch(high:boolean) {
  if(!watchUsers)return;
  const unsupported=unavailable();
  if(unsupported){publish({status:"error",error:unsupported});return;}
  cancelRetry();
  clearNativeWatch();
  const generation=watchGeneration,epoch=denialEpoch;
  watchHigh=high;watchStartedAt=Date.now();
  const isCurrent=()=>watchUsers>0&&generation===watchGeneration&&epoch===denialEpoch;
  const onError=async(reason:GeolocationPositionError)=>{
    const started=successfulFix,permission=await permissionState();
    if(!isCurrent())return;
    const error=locationError(reason,permission);
    if(permission==="denied"){denySite(error);return;}
    if(reason.code===1&&permission!=="granted"){watchPaused=true;cancelRetry();clearNativeWatch();if(started===successfulFix)publish({status:"error",error,permission});return;}
    // If a newer acquisition succeeded while permissions were queried, keep it.
    if(started===successfulFix)publish({status:"error",error,permission});
    scheduleWatchRetry(!high);
  };
  try{
    watch=navigator.geolocation.watchPosition(position=>{
      if(!isCurrent())return;
      try{
        const point=asPoint(position,watchStartedAt-1500);
        if(!capture(point))return;
        if(!high&&point.accuracy>250){scheduleWatchRetry(true);}else{cancelRetry();retryDelay=2000;}
      }catch(reason){void onError(reason as GeolocationPositionError);}
    },reason=>void onError(reason),{enableHighAccuracy:high,maximumAge:0,timeout:20000});
  }catch(reason){void onError(reason as GeolocationPositionError);}
}
// Keep a single native watch. A non-permission provider failure gets an alternate
// accuracy hint with bounded retry delay; no GPS access remains after final release.
export function retainLocationWatch() {
  watchUsers++;
  if(watchUsers===1){
    retryDelay=2000;
    watchPaused=state.permission==="denied";
    if(!watchPaused)startWatch(false);
    refreshTimer=setInterval(()=>{
      if(watchPaused||state.permission==="denied"||!watchUsers||unavailable())return;
      if(!recentLocation(state.point,25000)&&Date.now()-watchStartedAt>=25000)
        scheduleWatchRetry(!watchHigh);
    },10000);
  }
  let released=false;
  return ()=>{
    if(released)return;
    released=true;watchUsers--;
    if(watchUsers===0){
      cancelRetry();
      clearNativeWatch();
      if(refreshTimer)clearInterval(refreshTimer);
      refreshTimer=null;
    }
  };
}
