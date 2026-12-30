import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const base='http://127.0.0.1:5000';
async function api(path,token,body,method='POST'){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(method==='GET'?{}:{body:JSON.stringify(body||{})})});return {status:r.status,data:await r.json()};}
const suffix=Date.now();const accounts=[];
for(let i=0;i<3;i++){const a=await api('/api/auth/signup',null,{username:`sos${suffix}_${i}`,password:'Local-emergency-123!',fullName:`Local SOS Test ${i}`,phone:'+919000000001',emergencyContact:'+919000000002'});assert.equal(a.status,201);accounts.push(a.data);}
const [requester,h1,h2]=accounts;const admin=await api('/api/auth/login',null,{username:'admin',password:(process.env.KAVACH_TEST_ADMIN_PASSWORD||fs.readFileSync('.local/admin.txt','utf8').split('Password: ')[1].trim())});
const gps=()=>({latitude:28.6,longitude:77.2,accuracy:12,capturedAt:new Date().toISOString(),source:'gps'});
for(const h of [h1,h2]){await api('/api/help/apply',h.token,{email:'test@example.test'});await api(`/api/help/admin/${h.user.id}/approve`,admin.data.token);assert.equal((await api('/api/emergencies/helper-location',h.token,{...gps(),available:true,shareConsent:true})).status,200);}
assert.equal((await api('/api/emergencies',requester.token,{...gps(),contactConsent:false,locationConsent:false})).status,400);
assert.equal((await api('/api/emergencies',requester.token,{...gps(),capturedAt:'2020-01-01T00:00:00.000Z',contactConsent:false,locationConsent:true})).status,400);
let created=await api('/api/emergencies',requester.token,{...gps(),contactConsent:false,locationConsent:true});assert.equal(created.status,200);assert.equal(created.data.helperCount,2);const id=created.data.event.id;
assert.equal((await api('/api/emergencies',requester.token,{...gps(),contactConsent:false,locationConsent:true})).data.event.id,id);
let state=(await api('/api/emergencies',requester.token,null,'GET')).data;assert.equal(state.events[0].accuracy,12);assert.equal(state.messages.length,0);assert.equal(state.events[0].helperLocation,null);
const raced=await Promise.all([api(`/api/emergencies/${id}/accept`,h1.token,{shareConsent:true}),api(`/api/emergencies/${id}/accept`,h2.token,{shareConsent:true})]);assert.equal(raced.filter(r=>r.status===200).length,1);
const winner=raced[0].status===200?h1:h2,loser=winner===h1?h2:h1;
state=(await api('/api/emergencies',requester.token,null,'GET')).data;assert.equal(state.events[0].status,'accepted');assert.equal(state.events[0].helperLocation.latitude,28.6);assert.equal(state.events[0].route.etaMinutes,null);
assert.equal((await api('/api/emergencies',loser.token,null,'GET')).data.events.length,0);
await api('/api/emergencies/helper-location',winner.token,{...gps(),available:false,shareConsent:false});state=(await api('/api/emergencies',requester.token,null,'GET')).data;assert.equal(state.events[0].helperLocation,null);
assert.equal((await api(`/api/emergencies/${id}/close`,loser.token)).status,404);
await new Promise(resolve=>setTimeout(resolve,2500));state=(await api('/api/emergencies',winner.token,null,'GET')).data;assert.ok(state.messages.length>=2);assert.ok(state.messages.every(m=>['simulated','cancelled'].includes(m.status)),'Only mock or legitimately cancelled jobs');assert.ok(state.messages.some(m=>m.purpose==='assignment'),'Accepted helper had a distinct assignment notification');const rematched=(await api('/api/emergencies',loser.token,null,'GET')).data.offers;assert.ok(rematched.some(o=>o.event_id===id),'Offline accepted helper rematches the remaining helper');
assert.equal((await api(`/api/emergencies/${id}/close`,requester.token)).status,200);
assert.equal((await api('/api/emergencies',null,null,'GET')).status,401);
console.log('PASS: persistent SOS, GPS metadata, stale location rejection, consent enforcement, matching, idempotent creation, concurrent exclusive acceptance, authorized location sharing/revocation, no fabricated ETA, mock notifications, owner-only close, anonymous access rejected.');
