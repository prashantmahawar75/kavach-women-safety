import {useCallback,useEffect,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {AlertTriangle,Radio,Bell,VolumeX} from 'lucide-react';
import {Button} from './ui/button';
import {currentLocation,retainLocationWatch,useDeviceLocation} from '@/lib/location';
import {advanceZoneState,type Zone,type ZoneMonitorState} from '@/lib/zone-entry';
import type {MapZone} from '@/types';

function playBeep(ctx:AudioContext|null){
 if(!ctx||ctx.state!=='running')return false;
 try{const tone=ctx.createOscillator(),gain=ctx.createGain(),t=ctx.currentTime;tone.type='sine';tone.frequency.value=720;gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.12,t+.03);gain.gain.exponentialRampToValueAtTime(.001,t+.42);tone.connect(gain);gain.connect(ctx.destination);tone.start(t);tone.stop(t+.45);return true;}catch{return false;}
}
export default function ZoneMonitor(){
 const location=useDeviceLocation(),state=useRef<ZoneMonitorState>({}),context=useRef<AudioContext|null>(null),started=useRef(0),lastAudio=useRef({time:0,high:false});
 const [enabled,setEnabled]=useState(false),[sound,setSound]=useState(false),[clock,setClock]=useState(Date.now()),[active,setActive]=useState<Zone[]>([]),[notice,setNotice]=useState<{title:string;at:number;key:string}|null>(null),[status,setStatus]=useState('off'),[opened,setOpened]=useState(false),[audioMessage,setAudioMessage]=useState('');
 const q=useQuery<MapZone[]>({queryKey:['/api/zones'],enabled,refetchInterval:30000,refetchOnReconnect:true,staleTime:30000});
 const stopAudio=useCallback(()=>{const a=context.current;context.current=null;if(a)void a.close().catch(()=>{});},[]);
 useEffect(()=>()=>stopAudio(),[stopAudio]);
 async function toggleSound(){
  if(sound){setSound(false);stopAudio();setAudioMessage('Sound off. Visual warnings stay on.');return;}
  try{const C:any=window.AudioContext||(window as any).webkitAudioContext;if(!C)throw Error();const c:AudioContext=new C();context.current=c;await c.resume();if(c.state!=='running')throw Error();setSound(true);setAudioMessage('Sound on. Visual warnings remain available.');}
  catch{stopAudio();setSound(false);setAudioMessage('Sound is unavailable on this device. Visual warnings remain available.');}
 }
 function start(){
  if(enabled){setEnabled(false);setNotice(null);setActive([]);state.current={};setStatus('off');return;}
  setEnabled(true);setOpened(true);started.current=Date.now();setStatus('waiting');state.current={};
 }
 useEffect(()=>{if(!enabled)return;const release=retainLocationWatch();const timer=setInterval(()=>setClock(Date.now()),3000);return()=>{release();clearInterval(timer);};},[enabled]);
 useEffect(()=>{
   if(!enabled)return;
   if(location.permission==='denied'){setStatus('permission');setActive([]);return;}
   if(location.status==='error'){setStatus('unavailable');setActive([]);return;}
   if(location.status==='stale'){setStatus('stale');setActive([]);return;}
   if(!q.data||q.isError||(!navigator.onLine)||clock-q.dataUpdatedAt>90000){setStatus('data');setActive([]);return;}
   if(location.status!=='ready'||!location.point||Date.parse(location.point.capturedAt)<started.current-1500){setStatus('waiting');setActive([]);return;}
   const evaluation=advanceZoneState(state.current,q.data,location.point,Date.now());state.current=evaluation.state;
   setStatus(evaluation.status);setActive(evaluation.active);
   if(evaluation.entered.length){const high=evaluation.entered.some(z=>z.riskLevel==='high'),title=high?'Near a reported higher-risk (red) area':'Near a reported elevated-risk (orange) area';const at=Date.now(),key=evaluation.entered.map(z=>z.id+z.riskLevel).join(':')+at;setNotice({title,at,key});setOpened(true);const audioHigh=evaluation.soundEntered.some(z=>z.riskLevel==="high");if(sound&&evaluation.soundEntered.length&&(at-lastAudio.current.time>15000||audioHigh&&!lastAudio.current.high)){lastAudio.current={time:at,high:audioHigh};if(!playBeep(context.current))setAudioMessage('Sound could not play. Visual warning is still active.');}}
 },[enabled,location.point,location.permission,location.status,q.dataUpdatedAt,q.data,q.isError,clock,sound]);
 const top=active[0],high=top?.riskLevel==='high',warning=!!top;
 return <section className="zone-monitor" aria-label="Area risk warnings">
  <div className="zone-monitor-bar">
   <div className="flex min-w-0 items-center gap-2"><Radio className="shrink-0 text-teal-800" size={20} aria-hidden="true"/><div className="min-w-0"><strong>Area warnings</strong><p className="text-xs text-slate-600">{enabled?'On · device only':'Off · opt in to monitor'}</p></div></div>
   <div className="flex flex-wrap gap-2"><Button type="button" variant={enabled?'outline':'default'} onClick={start} data-testid="zone-monitor-toggle">{enabled?'Stop monitoring':'Monitor areas'}</Button><Button type="button" variant="outline" aria-label={opened?'Hide area warning details':'Show area warning details'} aria-controls="zone-monitor-details" aria-expanded={opened} onClick={()=>setOpened(v=>!v)}><Bell size={17}/><span className="sr-only sm:not-sr-only">{opened?'Hide':'Warnings'}</span></Button></div>
  </div>
  {warning&&<div role="status" className={high?'zone-warning zone-warning-red':'zone-warning zone-warning-orange'}><AlertTriangle aria-hidden="true" size={20}/><div><strong>{high?'Near a reported higher-risk (red) area':'Near a reported elevated-risk (orange) area'}</strong><p className="text-sm">{active.length} reported {active.length===1?'area':'areas'} near your recent position. Stay aware; boundaries are approximate.</p></div><a href="tel:112" className="emergency-dial">112</a></div>}
  {notice&&warning&&<aside key={notice.key} className={high?'zone-float zone-warning-red':'zone-float zone-warning-orange'} role="alert"><div className="flex items-start gap-2"><AlertTriangle size={20} className="shrink-0 mt-1" aria-hidden="true"/><div className="min-w-0 flex-1"><strong>{high?"Near a reported higher-risk (red) area":"Near a reported elevated-risk (orange) area"}</strong><p className="text-sm">Approximate reported area. Check your surroundings.</p></div></div><div className="flex items-center justify-between gap-2"><a href="tel:112" className="emergency-dial">Call 112</a><Button variant="outline" type="button" onClick={()=>setNotice(null)}>Dismiss alert</Button></div></aside>}
  {opened&&<div id="zone-monitor-details" className="zone-monitor-details">
   <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">Sound alerts: {sound?'on':'off'}</p><Button type="button" variant="outline" data-testid="zone-sound-toggle" onClick={()=>void toggleSound()}>{sound?<VolumeX size={18}/>:<Bell size={18}/>} {sound?'Mute':'Enable sound'}</Button></div>
   {audioMessage&&<p role="status" className="text-xs text-slate-700">{audioMessage}</p>}
   <p className="text-sm text-slate-700">Uses your browser's device location and the same approximate public orange/red areas on the map. Monitoring does not share your position with Kavach, helpers or contacts. No warnings for green or no-data areas. Kavach retries temporary provider failures while monitoring is on. Keep Kavach open; background/lock-screen monitoring is not guaranteed.</p>
   {enabled&&!warning&&<p data-testid="zone-monitor-status" role="status" className="text-sm font-medium">{status==='ready'?'No orange or red area detected in this recent fix. This is not a safety guarantee.':status==='stale'?'Location is stale. Waiting for a fresh fix; risk is unknown.':status==='uncertain'?'Location is too approximate or near a boundary. Entry is uncertain.':status==='permission'?'Location blocked for this site. Allow it in the browser and retry; risk is unknown.':status==='unavailable'?'Device location temporarily unavailable. Risk is unknown. Check the message below or retry.':status==='data'?'Recent area data is unavailable. Risk is unknown.':'Waiting for a recent device location…'}</p>}
   {enabled&&['permission','unavailable','stale','uncertain'].includes(status)&&<Button variant="outline" onClick={()=>void currentLocation(true).catch(()=>{})}>Retry GPS</Button>}
   {enabled&&location.error&&['permission','unavailable','stale'].includes(status)&&<p className="text-sm text-amber-900" role="status">{location.error}</p>}
   {enabled&&location.point&&<p className="text-xs text-slate-600">Last device fix · {new Date(location.point.capturedAt).toLocaleTimeString()} · ±{Math.round(location.point.accuracy)} m{location.status!=='ready'?' · Last known only; not live.':''}</p>}
   {warning&&<ul className="space-y-1">{active.map(z=><li key={z.id} className="text-sm"><strong>{z.riskLevel==='high'?'Red ·':'Orange ·'}</strong> {z.name}</li>)}</ul>}
   {notice&&<div className="text-sm border-t pt-2 text-slate-600">Last warning · {new Date(notice.at).toLocaleTimeString()} · {notice.title}<Button className="ml-2" type="button" variant="ghost" onClick={()=>setNotice(null)}>Dismiss history</Button></div>}
  </div>}
 </section>;
}
