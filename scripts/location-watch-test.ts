import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
let permission: PermissionState='granted';
let time=Date.now(),next=1;
const originalNow=Date.now,originalTimeout=setTimeout,originalClearTimeout=clearTimeout,originalInterval=setInterval,originalClearInterval=clearInterval;
const timers=new Map<number,{at:number;fn:()=>void;interval:number}>();
Date.now=()=>time;
globalThis.setTimeout=((fn:()=>void,ms=0)=>{const id=next++;timers.set(id,{at:time+ms,fn,interval:0});return id;}) as any;
globalThis.clearTimeout=((id:number)=>timers.delete(id)) as any;
globalThis.setInterval=((fn:()=>void,ms=0)=>{const id=next++;timers.set(id,{at:time+ms,fn,interval:ms});return id;}) as any;
globalThis.clearInterval=((id:number)=>timers.delete(id)) as any;
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
async function advance(ms:number){const target=time+ms;while(true){const t=Array.from(timers.entries()).filter(([,x])=>x.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!t)break;const [id,x]=t;time=x.at;if(x.interval)timers.set(id,{...x,at:time+x.interval});else timers.delete(id);x.fn();await flush();}time=target;await flush();}
const watches=new Map<number,{ok:Function;bad:Function;options:PositionOptions}>(),cleared=new Set<number>();let watchCount=0,request:((ok:Function,bad:Function,opts:PositionOptions)=>void)|undefined;
const position=(accuracy=30,stamp=time)=>({coords:{latitude:28.6,longitude:77.2,accuracy},timestamp:stamp});
Object.defineProperty(globalThis,'window',{value:{isSecureContext:true}});
Object.defineProperty(globalThis,'navigator',{configurable:true,value:{permissions:{query:async()=>({state:permission})},geolocation:{
 watchPosition(ok:Function,bad:Function,options:PositionOptions){const id=++watchCount;watches.set(id,{ok,bad,options});return id;},
 clearWatch(id:number){cleared.add(id);},
 getCurrentPosition(ok:Function,bad:Function,opts:PositionOptions){request?.(ok,bad,opts);}
}}});
const loc=await import('../client/src/lib/location');
function snapshot(){let value:ReturnType<typeof loc.useDeviceLocation>|undefined;function Probe(){value=loc.useDeviceLocation();return null;}renderToString(createElement(Probe));return value!;}
const active=()=>Array.from(watches.entries()).filter(([id])=>!cleared.has(id));
try {
 const release=loc.retainLocationWatch();assert.equal(active().length,1,'Exactly one native watcher');const original=active()[0];const releaseShared=loc.retainLocationWatch();assert.equal(active().length,1,"Multiple opted-in consumers share one native watch");releaseShared();assert.equal(active().length,1);
 original[1].ok(position());assert.equal(snapshot().status,'ready');const good=snapshot().point;
 original[1].bad({code:2,message:'synthetic unavailable'});await flush();
 assert.equal(snapshot().status,'error');assert.deepEqual(snapshot().point,good,'Retain timestamped last-known only');
 assert.match(snapshot().error||'',/could not obtain/);
 await advance(4000);assert.equal(active().length,1,'Retry replaces one watch');assert.notEqual(active()[0][0],original[0],'Provider error retries promptly instead of waiting for a user');
 const retry=active()[0];assert.notEqual(retry[1].options.enableHighAccuracy,original[1].options.enableHighAccuracy,'Retry alternate accuracy hint');
 // Callbacks from a replaced watcher cannot revive state.
 original[1].ok(position(1));assert.equal(snapshot().status,'error');
 retry[1].ok(position(40));assert.equal(snapshot().status,'ready');assert.equal(snapshot().point?.accuracy,40);
 // Old acquisition callback must not be treated as current after newer successful watch.
 let rejectPoint:Function|undefined;request=(_ok,bad)=>{rejectPoint=bad;};
 const fetch=loc.currentLocation(true);await flush();await advance(10);retry[1].ok(position(35));
 rejectPoint?.({code:2,message:'first request failed'});await flush();rejectPoint?.({code:2,message:'fallback failed'});await assert.rejects(fetch);assert.equal(snapshot().status,'ready','Late one-shot failure cannot erase a newer fix');assert.equal(snapshot().point?.accuracy,35);
 const before=snapshot().point;release();assert.equal(active().length,0);retry[1].ok(position(1));assert.deepEqual(snapshot().point,before,'Late callback after Stop ignored');
 await advance(90000);assert.equal(active().length,0,'No automatic restart after last release');
 const release2=loc.retainLocationWatch();const watcher=active()[0];watcher[1].ok(position());permission='denied';watcher[1].bad({code:1,message:'denied'});await flush();assert.equal(snapshot().point,null,'Real site denial forgets location');await advance(90000);assert.equal(active().length,0,'Denied site must not repeatedly prompt');
 permission='granted';request=(ok)=>ok(position());await loc.currentLocation(true);assert.equal(active().length,1,'Explicit successful retry resumes still-opted-in watcher');
 const w=active()[0];const timestamp=snapshot().point?.capturedAt;w[1].ok(position(15,time-120000));assert.equal(snapshot().point?.capturedAt,timestamp,'Stale provider position cannot replace a fresh fix');
 await flush();
 // A coarse network fix may help choose a meeting point but must never be silently sent as moving GPS.
 request=(ok)=>ok(position(4000));
 await assert.rejects(loc.currentLiveLocation(),/too approximate/);assert.equal(loc.preciseLocation(snapshot().point),false);
 request=(ok,_bad,opts)=>ok(position(opts.enableHighAccuracy?20:4000));
 assert.equal((await loc.currentLiveLocation()).accuracy,20,'Request higher accuracy when coarse first result is insufficient for moving GPS');
 release2();assert.equal(active().length,0);
 console.log('PASS: managed watch retry/alternate provider, real denial, last-known-only, delayed callbacks and explicit resume.');
} finally {
 Date.now=originalNow;globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClearTimeout;globalThis.setInterval=originalInterval;globalThis.clearInterval=originalClearInterval;
}
