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
 const ranked = await Promise.all(nearby.map(async helper => ({...helper, route: await routeEstimate(helper,target)})));
 return ranked.sort((a,b)=>(a.route.etaMinutes??Infinity)-(b.route.etaMinutes??Infinity)||a.distance-b.distance);
}

export async function routeEstimate(from:{latitude:number;longitude:number},to:{latitude:number;longitude:number}) {
 const distance=Math.round(distanceMeters(from.latitude,from.longitude,to.latitude,to.longitude));
 const result={distanceMeters:distance,etaMinutes:null as number|null,etaSource:'unavailable'};
 if(!process.env.ROUTING_BASE_URL)return result;
 try {
  const base=new URL(process.env.ROUTING_BASE_URL);if(!['https:','http:'].includes(base.protocol))return result;
  const url=new URL(`/route/v1/driving/${from.longitude},${from.latitude};${to.longitude},${to.latitude}?overview=false`,base);
  const r=await fetch(url,{signal:AbortSignal.timeout(2500)});if(!r.ok)return result;
  const data=await r.json();const route=data.routes?.[0];
  if(data.code==='Ok'&&Number.isFinite(route?.duration)&&route.duration>=0)return {...result,etaMinutes:Math.max(1,Math.ceil(route.duration/60)),etaSource:'road routing (no live traffic)'};
 }catch{}return result;
}
