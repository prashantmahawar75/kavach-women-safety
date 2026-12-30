import assert from 'node:assert/strict';import fs from 'node:fs';import {createHmac} from 'node:crypto';import pg from 'pg';
const base=process.env.KAVACH_TEST_BASE,cap=process.env.KAVACH_TWILIO_CAPTURE,dbUrl=new URL(process.env.DATABASE_URL||'');
if(new URL(base).hostname!=='127.0.0.1'||dbUrl.hostname!=='127.0.0.1'||!/^\/kavach_twilio_fixture_\d+_\d+$/.test(dbUrl.pathname)||!cap?.includes('kavach-twilio-fixture-'))throw Error('Isolated fixture only');
const db=new pg.Client({connectionString:dbUrl.href});await db.connect();
const read=()=>fs.readFileSync(cap,'utf8').split('\n').filter(Boolean).map(JSON.parse),calls=()=>read().filter(x=>x.kind==='call'),setMode=x=>fs.writeFileSync(cap+'.mode',x);
const poll=async(f)=>{for(let i=0;i<70;i++){const x=await f();if(x)return x;await new Promise(r=>setTimeout(r,120));}throw Error('Expected fixture state did not appear');};
async function api(path,t,body,method=body===undefined?'GET':'POST'){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(t?{Authorization:'Bearer '+t}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json().catch(()=>null)};}
const callPath='/api/operations/twilio-test',confirmed={confirmation:'KAVACH TEST CALL',consent:true},account=process.env.TWILIO_ACCOUNT_SID,to=process.env.TWILIO_TEST_RECIPIENTS,from=process.env.TWILIO_CALLER_ID;
const run=()=>fetch(base+'/api/internal/dispatch',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}});
const pt=()=>({latitude:28.61,longitude:77.21,accuracy:20,capturedAt:new Date().toISOString(),source:'gps'});
const sexpr=(x)=>JSON.stringify(x);
try{
 const admin=(await api('/api/auth/login',null,{username:'admin',password:process.env.KAVACH_TEST_ADMIN_PASSWORD})).data.token;assert.ok(admin);
 const signup=await api('/api/auth/signup',null,{username:'twilio_'+Date.now(),password:'Fixture-123456!',fullName:'Synthetic TWILIO',phone:'+919876543211',emergencyContact:to});assert.equal(signup.status,201);const t=signup.data.token;
 const create=()=>api('/api/emergencies',t,{...pt(),locationConsent:true,contactConsent:true,liveConsent:false});
 const close=id=>api('/api/emergencies/'+id+'/close',t,{});
 assert.equal((await api(callPath,null,confirmed)).status,401);assert.equal((await api(callPath,t,confirmed)).status,403);
 const staticPath='/api/providers/twilio/trial-message',staticGet=await fetch(base+staticPath),staticPost=await fetch(base+staticPath,{method:'POST',body:new URLSearchParams({ignored:'synthetic'})});
 if(process.env.TWILIO_MODE==='test'){
  assert.equal(staticGet.status,200);assert.equal(staticPost.status,200);const xml=await staticGet.text();assert.match(xml,/Kavach test call/);assert.match(xml,/<Hangup\/>/);assert.equal(await staticPost.text(),xml);assert.equal(calls().length,0,'Static preview contains no send operation');

  const ready=await api(callPath,admin);assert.equal(ready.data.configured,true);assert.equal(ready.data.status,'not-started');assert.ok(!sexpr(ready).includes(to));assert.equal((await api(callPath,admin,{...confirmed,consent:false})).status,400);
  setMode('bad-bin');assert.equal((await api(callPath,admin,confirmed)).status,422);assert.equal(calls().length,0);assert.equal((await api(callPath,admin)).data.status,'not-started');
  const e=await create();assert.equal(e.status,200);await run();assert.equal(calls().length,0,'Test mode cannot dial normal SOS');await close(e.data.event.id);
  setMode('normal');const results=await Promise.all([api(callPath,admin,confirmed),api(callPath,admin,confirmed)]);
  assert.deepEqual(results.map(x=>x.status).sort(),[202,409]);assert.equal(calls().length,1,'Exactly one trial call submitted');assert.equal(calls()[0].body.Url,process.env.TWILIO_TEST_TWIML_URL);assert.equal(calls()[0].body.Twiml,undefined);
  assert.equal((await api(callPath,admin,confirmed)).status,409);assert.equal(calls().length,1);
  await db.query("UPDATE twilio_demo_calls SET checked_at=NULL");const final=await api(callPath,admin);assert.equal(final.data.status,'completed');assert.match(final.data.detail,/human acknowledgement is not confirmed/);assert.ok(!sexpr(final).includes(to));assert.equal(Number((await db.query("SELECT count(*) FROM twilio_demo_calls")).rows[0].count),1);
  console.log('PASS: actual local test route auth/loopback/config, mismatched Bin rejected, normal SOS no call, concurrent one-call reservation, provider receipt and no redial.');
 }else{
  assert.equal(staticGet.status,404);assert.equal(staticPost.status,404);assert.equal((await api(callPath,admin)).data.configured,false);assert.equal((await api(callPath,admin,confirmed)).status,403);
  const hook=async(url,params,valid=true)=>{const flat=Object.keys(params).sort().map(k=>k+params[k]).join(''),sig=createHmac('sha1',process.env.TWILIO_AUTH_TOKEN).update(url+flat).digest('base64');return fetch(base+new URL(url).pathname,{method:'POST',body:new URLSearchParams(params),headers:{'Content-Type':'application/x-www-form-urlencoded','X-Twilio-Signature':valid?sig:'invalid'}})};
  let e=await create();assert.equal(e.status,200);let id=e.data.event.id;await poll(()=>calls()[0]);let m=calls()[0];assert.match(m.body.Url,/\/answer$/);assert.equal(m.body.Twiml,undefined);assert.deepEqual(m.events,['initiated','ringing','answered','completed']);
  const params={AccountSid:account,CallSid:m.sid,To:to,From:from,CallStatus:'in-progress',Direction:'outbound-api'};
  assert.equal((await hook(m.body.Url,params,false)).status,403);assert.equal((await hook(m.body.Url,{...params,To:'+919876543212'})).status,403);assert.equal((await hook(m.body.Url,{...params,AccountSid:'AC'+'d'.repeat(32)})).status,403);
  const answered=await hook(m.body.Url,params);assert.equal(answered.status,200);const xml=await answered.text();assert.match(xml,/<Gather input="dtmf"/);const sayTag=process.env.TWILIO_ALERT_PAID_TTS_APPROVED==='true'?'<Say voice="Polly.Aditi" language="en-IN">':'<Say voice="woman" language="en-US">';assert.equal(xml.split(sayTag).length-1,2,'Production alert and acknowledgement prompt use the permitted voice');assert.equal((xml.match(/<Say/g)||[]).length,2);assert.doesNotMatch(xml,/Synthetic TWILIO|28\.61|77\.21|SMS delivered/);
  const ack=m.body.Url.replace('/answer','/ack');assert.match(await (await hook(ack,{...params,Digits:'2'})).text(),/No acknowledgement/);assert.match(await (await hook(ack,{...params,Digits:'1',SpeechResult:'one'})).text(),/No acknowledgement/);
  const confirmedXml=await (await hook(ack,{...params,Digits:'1'})).text();assert.ok(confirmedXml.includes(sayTag+'Thank you'),'Acknowledgement uses same permitted voice');assert.equal((await hook(m.body.StatusCallback,{...params,CallStatus:'completed'})).status,204);await run();
  await poll(async()=>(await db.query("SELECT status FROM emergency_messages WHERE event_id=$1 AND channel='call'",[id])).rows[0]?.status==='acknowledged');
  await close(id);assert.ok((await (await hook(m.body.Url,params)).text()).includes(sayTag+'This Kavach alert is no longer active'),'Closure uses same permitted voice');await run();assert.equal(calls().length,1);
  e=await create();id=e.data.event.id;await poll(()=>calls().length===2);m=calls()[1];await hook(m.body.StatusCallback,{...params,CallSid:m.sid,CallStatus:'no-answer'});await run();await poll(async()=>(await db.query("SELECT status FROM emergency_messages WHERE event_id=$1 AND channel='call'",[id])).rows[0]?.status==='failed');await close(id);
  setMode('unknown');e=await create();id=e.data.event.id;await poll(()=>calls().length===3);await poll(async()=>(await db.query("SELECT status FROM emergency_messages WHERE event_id=$1 AND channel='call'",[id])).rows[0]?.status==='unknown');await run();assert.equal(calls().length,3,'Ambiguous failed response never resent');await close(id);
  console.log('PASS: actual production-only Twilio dispatch, '+sayTag+', signed caller/recipient/account/call binding, private TwiML, DTMF-only acknowledgement, closed callback, failure and unknown no repeat.');
 }
 assert.equal(read().filter(x=>x.kind==='unexpected').length,0,'No external/provider substitution attempted');
}finally{await db.end();}
