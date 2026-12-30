import { distanceMeters } from './safety';
export type Position = {latitude:number;longitude:number};
export const helperSearchRadius = 5000;

export function searchBounds(point: Position) {
 const latRange = helperSearchRadius / 111000;
 const lngRange = helperSearchRadius / (111000 * Math.max(.01, Math.cos(point.latitude * Math.PI / 180)));
 return [point.latitude-latRange, point.latitude+latRange, point.longitude-lngRange, point.longitude+lngRange];
}

export async function rankHelpers<T extends Position>(helpers: T[], target: Position) {
 const nearby = helpers.map(helper => ({
  ...helper, distance: distanceMeters(helper.latitude,helper.longitude,target.latitude,target.longitude),
 })).filter(helper => helper.distance <= helperSearchRadius).sort((a,b)=>a.distance-b.distance).slice(0,5);
 return nearby.map(helper=>({...helper,route:cached(helper,target)?.value||{distanceMeters:Math.round(helper.distance),etaMinutes:null,etaSource:'unavailable'}}));

}

async function fetchEstimate(from:{latitude:number;longitude:number},to:{latitude:number;longitude:number}) {
 const distance=Math.round(distanceMeters(from.latitude,from.longitude,to.latitude,to.longitude));
 const result={distanceMeters:distance,etaMinutes:null as number|null,etaSource:'unavailable'};
 if(!process.env.ROUTING_BASE_URL)return result;
 try {
  const base=new URL(process.env.ROUTING_BASE_URL);if(base.protocol!=='https:'&&!(base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname)))return result;
  const url=new URL(`/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=false`,base);
  const r=await fetch(url,{signal:AbortSignal.timeout(2500)});if(!r.ok)return result;
  const data=await r.json();const route=data.routes?.[0];
  if(data.code==='Ok'&&Number.isFinite(route?.duration)&&route.duration>=0)return {...result,etaMinutes:Math.max(1,Math.ceil(route.duration/60)),etaSource:'road routing (no live traffic)'};
 }catch{}return result;
}

type Estimate=Awaited<ReturnType<typeof fetchEstimate>>;
const cache=new Map<string,{value:Estimate,until:number}>(),pending=new Map<string,Promise<Estimate>>();
const key=(a:Position,b:Position)=>[process.env.ROUTING_BASE_URL,a.latitude.toFixed(3),a.longitude.toFixed(3),b.latitude.toFixed(3),b.longitude.toFixed(3)].join(':');
function cached(a:Position,b:Position){const r=cache.get(key(a,b));return r&&r.until>Date.now()?r:null;}
export async function routeEstimate(a:Position,b:Position){
 const hit=cached(a,b);if(hit)return hit.value;const k=key(a,b),running=pending.get(k);if(running)return running;
 const p=fetchEstimate(a,b).then(value=>{if(cache.size>=500)cache.delete(cache.keys().next().value!);cache.set(k,{value,until:Date.now()+30000});return value;}).finally(()=>pending.delete(k));pending.set(k,p);return p;
}
