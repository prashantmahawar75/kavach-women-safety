export type Zone={id:string;name:string;latitude:string|number;longitude:string|number;radius?:number;riskLevel:string};
type Position={latitude:number;longitude:number;accuracy:number;capturedAt:string;source:string};
export type ZoneMonitorState=Record<string,{inside:boolean;level:string;lastAlert:number}>;
export const ENTRY_COOLDOWN_MS=120000;
export function zoneDistance(lat:number,lng:number,a:number,b:number){
 const r=Math.PI/180,h=Math.sin((a-lat)*r/2)**2+Math.cos(lat*r)*Math.cos(a*r)*Math.sin((b-lng)*r/2)**2;return 6371000*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))));
}
export function advanceZoneState(prev:ZoneMonitorState,zones:readonly Zone[],p:Position|null,now=Date.now()){
 const active:Zone[]=[],entered:Zone[]=[],soundEntered:Zone[]=[];const state:ZoneMonitorState={};
 const ts=Date.parse(p?.capturedAt||''),age=now-ts;
 if(!p||p.source!=='gps'||!Number.isFinite(ts)||age>60000||age< -10000)return {state:prev,active,entered,soundEntered,status:'stale' as const};
 if(!Number.isFinite(p.latitude)||Math.abs(p.latitude)>90||!Number.isFinite(p.longitude)||Math.abs(p.longitude)>180||!Number.isFinite(p.accuracy)||p.accuracy<0||p.accuracy>250)return {state:prev,active,entered,soundEntered,status:'uncertain' as const};
 let borderline=false;
 for(const z of zones){if(z.riskLevel!=='medium'&&z.riskLevel!=='high')continue;const a=Number(z.latitude),b=Number(z.longitude),radius=Number(z.radius);if(!Number.isFinite(a)||Math.abs(a)>90||!Number.isFinite(b)||Math.abs(b)>180||!Number.isFinite(radius)||radius<=0)continue;
 const d=zoneDistance(p.latitude,p.longitude,a,b),old=prev[z.id],hysteresis=Math.max(40,p.accuracy);
 const confident=d+p.accuracy<=radius,possible=d-p.accuracy<=radius;
 if(!confident&&possible)borderline=true;
 const inside=confident||!!old?.inside&&d-p.accuracy<=radius+hysteresis;
 const escalate=inside&&old?.inside&&old.level==='medium'&&z.riskLevel==='high';
 const enteredNow=inside&&(!old?.inside||escalate);
 const soundAlert=enteredNow&&(!old||now-old.lastAlert>=ENTRY_COOLDOWN_MS||escalate);
 state[z.id]={inside,level:z.riskLevel,lastAlert:soundAlert?now:old?.lastAlert??0};
 if(inside)active.push(z);if(enteredNow)entered.push(z);if(soundAlert)soundEntered.push(z);
 }
 const rank=(a:Zone,b:Zone)=>Number(b.riskLevel==='high')-Number(a.riskLevel==='high');active.sort(rank);entered.sort(rank);soundEntered.sort(rank);
 return {state,active,entered,soundEntered,status:borderline&&!active.length?'uncertain' as const:'ready' as const};
}
