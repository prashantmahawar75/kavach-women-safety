import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
const suffix=Date.now();
const origin=process.env.KAVACH_TEST_BASE||'http://127.0.0.1:5000';
if(new URL(origin).hostname!=='127.0.0.1')throw Error('Synthetic checks run on loopback only');
async function api(path,token,body,method=body===undefined?'GET':'POST'){
 let r=await fetch(origin+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json().catch(()=>null)};
}
const mk=(n)=>({username:'audit_'+suffix+n,password:'Local-safety-123!',fullName:'Synthetic '+n,phone:'+919000000001',emergencyContact:'+919000000002'});
const admin=(await api('/api/auth/login',null,{username:'admin',password:(process.env.KAVACH_TEST_ADMIN_PASSWORD||fs.readFileSync('.local/admin.txt','utf8').split('Password: ')[1].trim())})).data.token;
const u=(await api('/api/auth/signup',null,mk('u'))).data,h=(await api('/api/auth/signup',null,mk('h'))).data;
const checks=[];function check(label,want,got){try{assert.deepEqual(got,want);console.log('PASS',label)}catch{checks.push(label);console.error('FAIL',label,'expected',want,'got',got)}}
check('bad phone rejected',400,(await api('/api/auth/signup',null,{...mk('bad'),phone:'abc'})).status);
check('nonexistent helper returns 404',404,(await api('/api/help/admin/'+randomUUID()+'/approve',admin,{})).status);
let rp=await api('/api/reports',u.token,{location:'Test marker',datetime:new Date().toISOString(),latitude:0,longitude:77.5,incidentType:'other',anonymous:true});check('report created',201,rp.status);
let reports=(await api('/api/reports',admin)).data;let report=reports.find(x=>x.id===rp.data.id);
check('anonymous report strips joined identity',null,report.user??null);check('anonymous report strips user ID',null,report.userId??null);check('zero latitude preserved',0,report.latitude===null?null:Number(report.latitude));
await api('/api/reports/'+rp.data.id+'/approve',admin,{},'PATCH');await api('/api/reports/'+rp.data.id,admin,undefined,'DELETE');
let zones=(await api('/api/zones')).data;check('zero-evidence zone unknown',true,zones.some(z=>z.riskLevel==='unknown'&&z.safetyRating===null));
const point=(time=Date.now())=>({latitude:28.61,longitude:77.21,accuracy:12,capturedAt:new Date(time).toISOString(),source:'gps'});
await api('/api/help/apply',h.token,{email:'synthetic@example.test'});await api('/api/help/admin/'+h.user.id+'/approve',admin,{});
let e=await api('/api/emergencies',u.token,{...point(),contactConsent:false,locationConsent:true,liveConsent:true});
check('poor GPS rejected',400,(await api('/api/help/availability',h.token,{...point(),accuracy:5000,available:true,shareConsent:true})).status);
await api('/api/help/availability',h.token,{...point(),available:true,shareConsent:true});
let offers=(await api('/api/emergencies',h.token)).data.offers;check('new helper receives existing request',true,offers.some(o=>o.event_id===e.data.event.id));
check('stale restart rejected',409,(await api('/api/tracking/sos/'+e.data.event.id,u.token,{action:'start',point:point(Date.now()-30000)})).status);
const path='/api/tracking/sos/'+e.data.event.id;
await api(path,u.token,{action:'stop'});
check('delayed pre-stop consent rejected',409,(await api(path,u.token,{action:'start',point:point()})).status);
let s=(await api('/api/tracking',u.token)).data.find(s=>s.id===e.data.event.id);
check('explicit restart with new epoch',200,(await api(path,u.token,{action:'start',point:point(),epoch:s.consentEpoch})).status);
await api('/api/help/availability',h.token,{available:false,shareConsent:false});
check('delayed availability cannot undo offline',409,(await api('/api/help/availability',h.token,{...point(),available:true,shareConsent:true})).status);
const epoch=(await api('/api/help',h.token)).data.helper.availability_epoch;
check('intentional return online with new epoch',200,(await api('/api/help/availability',h.token,{...point(),available:true,shareConsent:true,epoch})).status);
await api('/api/emergencies/'+e.data.event.id+'/close',u.token,{});
let d=(await api('/api/auth/signup',null,mk('d'))).data;await api('/api/help',d.token);check('delete user after viewing wallet',204,(await api('/api/users/'+d.user.id,admin,undefined,'DELETE')).status);
let login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','X-Kavach-Browser':'1'},body:JSON.stringify({username:mk('u').username,password:mk('u').password})});
let cookie=login.headers.get('set-cookie')||'',browser=await login.json();check('browser response has no JWT', 'cookie',browser.token);check('browser cookie is HttpOnly and strict',true,/httponly/i.test(cookie)&&/samesite=strict/i.test(cookie));
const headers={Cookie:cookie.split(';')[0],'X-Kavach-Browser':'1'};
check('same-origin browser session authenticates',200,(await fetch(origin+'/api/auth/me',{headers})).status);
check('cross-origin cookie mutation rejected',403,(await fetch(origin+'/api/auth/logout',{method:'POST',headers:{...headers,Origin:'https://other.example.test'}})).status);
check('browser sign-out revokes session',204,(await fetch(origin+'/api/auth/logout',{method:'POST',headers})).status);
check('revoked browser cookie no longer works',401,(await fetch(origin+'/api/auth/me',{headers})).status);
let a=await api('/api/emergencies',u.token,{...point(),accuracy:90000,locationConsent:true,contactConsent:false});
check('approximate fix does not dispatch misleading proximity offers',0,a.data.helperCount);
check('fixed-only SOS never starts live GPS',false,(await api('/api/tracking',u.token)).data.find(s=>s.id===a.data.event.id).sharing);
let correction=await api('/api/emergencies/'+a.data.event.id+'/meeting-point',u.token,{latitude:28.61,longitude:77.21,source:'manual'});check('confirmed pin rematches helpers',1,correction.data.helperCount);
await api('/api/emergencies/'+a.data.event.id+'/accept',h.token,{shareConsent:true});
check('active helper cannot lose assignment via email change',409,(await api('/api/help/apply',h.token,{email:'changed@example.test'})).status);
check('same helper identity is idempotent during assignment',200,(await api('/api/help/apply',h.token,{email:'synthetic@example.test'})).status);
await api('/api/emergencies/'+a.data.event.id+'/close',u.token,{});
// A closed-out fixture is required; never touch anything except a known disposable DB.
if(process.env.DATABASE_URL){const d=new URL(process.env.DATABASE_URL);if(d.hostname!=='127.0.0.1'||!/^\/(audit_\d+_safetyregression|kavach_fixture_safetyregression_[0-9_]+)$/.test(d.pathname))throw Error('Refusing non-fixture database');const {Client}=await import('pg');const c=new Client({connectionString:d.href});await c.connect();try{
 const helper2=(await api('/api/auth/signup',null,mk('h2'))).data;await api('/api/help/apply',helper2.token,{email:'second@example.test'});await api('/api/help/admin/'+helper2.user.id+'/approve',admin,{});await api('/api/help/availability',helper2.token,{...point(),available:true,shareConsent:true});
 const b=(await api('/api/emergencies',u.token,{...point(),locationConsent:true,contactConsent:false})).data.event;await api('/api/emergencies/'+b.id+'/accept',h.token,{shareConsent:false});
 await c.query("UPDATE helpers SET presence_at=now()-interval '5 minutes',location_captured_at=now()-interval '5 minutes' WHERE user_id=$1",[h.user.id]);await c.query("UPDATE emergency_events SET accepted_at=now()-interval '5 minutes',created_at=now()-interval '6 minutes' WHERE id=$1",[b.id]);
 let reopened=false;for(let i=0;i<20&&!reopened;i++){await new Promise(r=>setTimeout(r,300));reopened=(await api('/api/emergencies',helper2.token)).data.offers.some(o=>o.event_id===b.id);}
 check('lost helper presence releases and rematches without moving-GPS requirement',true,reopened);await api('/api/emergencies/'+b.id+'/close',u.token,{});
}finally{await c.end();}}
if(checks.length)throw Error(checks.length+' regressions: '+checks.join('; '));
