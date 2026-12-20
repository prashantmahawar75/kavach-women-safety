import { distanceMeters } from './safety';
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
