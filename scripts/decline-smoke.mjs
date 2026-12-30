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
assert.equal((await api('/api/emergencies/'+id+'/decline',h1.token,{})).status,200);
assert.ok(!(await api('/api/emergencies',h1.token,null,'GET')).data.offers.some(o=>o.event_id===id),'declined offer disappears');
assert.equal((await api('/api/emergencies/'+id+'/accept',h2.token,{shareConsent:false})).status,200);
assert.equal((await api('/api/help/availability',h2.token,{available:false,shareConsent:false})).status,200);
const after=(await api('/api/emergencies',requester.token,null,'GET')).data.events.find(e=>e.id===id);
assert.equal(after.status,'searching');
assert.equal(after.nearby.find(o=>o.helper_id===h1.user.id)?.status,'declined','A different helper accepting and going offline must preserve this helper’s decline');
assert.ok(!(await api('/api/emergencies',h1.token,null,'GET')).data.offers.some(o=>o.event_id===id),'Declined helper must not be offered the same request again');
assert.equal((await api('/api/emergencies/'+id+'/close',requester.token,{})).status,200);
console.log('PASS: alternate acceptance/withdrawal preserved a prior explicit decline, and did not re-offer the same SOS.');

await api('/api/help/demo-credit',requester.token,{});
assert.equal((await api('/api/help/book',requester.token,{latitude:28.6,longitude:77.2})).status,200);
const offer=(await api('/api/help',h1.token,null,'GET')).data.offers[0];assert.ok(offer);
assert.equal((await api('/api/help/offers/'+offer.id+'/accept',h1.token,{shareConsent:false})).status,200);
await api('/api/help/availability',h1.token,{available:false,shareConsent:false});
const paid=(await api('/api/help',requester.token,null,'GET')).data,b=paid.bookings[0];
assert.equal(b.status,'accepted');assert.equal(b.helper_quiet,true,'Offline paid helper must be flagged without inventing a transfer or payout');
assert.equal(paid.balance,17800);
assert.equal((await api('/api/help/bookings/'+b.id+'/cancel',requester.token,{})).status,200);
assert.equal((await api('/api/help/bookings/'+b.id+'/cancel',requester.token,{})).status,409);
assert.equal((await api('/api/help',requester.token,null,'GET')).data.balance,26700);
console.log('PASS: offline paid helper warned; no automatic transfer; requester cancellation refunds exactly once.');
