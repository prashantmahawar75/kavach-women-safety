import assert from 'node:assert/strict';import fs from 'node:fs';import {createHmac,randomUUID} from 'node:crypto';import pg from 'pg';
const base=process.env.KAVACH_TEST_BASE,cap=process.env.KAVACH_WA_CAPTURE,dbUrl=new URL(process.env.DATABASE_URL||'');
if(new URL(base).hostname!=='127.0.0.1'||dbUrl.hostname!=='127.0.0.1'||!/^\/kavach_wa_fixture_\d+_\d+$/.test(dbUrl.pathname)||!cap?.includes('kavach-wa-fixture-'))throw Error('Isolated fixture only');
const db=new pg.Client({connectionString:dbUrl.href});await db.connect();
const read=()=>fs.readFileSync(cap,'utf8').split('\n').filter(Boolean).map(JSON.parse),msgs=()=>read().filter(x=>x.kind==='whatsapp'),emails=()=>read().filter(x=>x.kind==='email'),mode=x=>fs.writeFileSync(cap+'.mode',x);
const pause=(n)=>new Promise(r=>setTimeout(r,n)),poll=async(fn)=>{for(let i=0;i<85;i++){const r=await fn();if(r)return r;await pause(150);}throw Error('Expected fixture state did not appear');};
async function api(path,token,body,method=body===undefined?'GET':'POST'){const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});const text=await r.text();return {status:r.status,data:JSON.parse(text||'null'),headers:r.headers};}
const raw=async(path,method='GET',body,headers={})=>fetch(base+path,{method,headers,...(body?{body}: {})});
const phone='919876543210',other='919876543212',bs='IN.13491208655302741918',bsOther='IN.13491208655302741919',ts=()=>String(Math.floor(Date.now()/1000));
const messageId=()=> 'wamid.'+randomUUID().replaceAll('-','')+'=';
const event=(messages=[],statuses=[],waba=process.env.WHATSAPP_WABA_ID,pid=process.env.WHATSAPP_PHONE_NUMBER_ID)=>({object:'whatsapp_business_account',entry:[{id:waba,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:pid},messages,statuses}}]}]});
const hook=async(obj,valid=true)=>{const bytes=JSON.stringify(obj,null,2),sig='sha256='+createHmac('sha256',process.env.WHATSAPP_APP_SECRET).update(bytes).digest('hex');return raw('/api/providers/whatsapp/webhook','POST',bytes,{'Content-Type':'application/json','X-Hub-Signature-256':valid?sig:'sha256='+'0'.repeat(64)});};
const command=(body,from=phone,b=bs,id=messageId())=>({type:'text',id,timestamp:ts(),...(from?{from}:{}),...(b?{from_user_id:b}:{}),text:{body}});
const recipient=(m,state,b=bs,n=phone)=>({id:m.id,status:state,timestamp:ts(),...(n?{recipient_id:n}:{}),...(b?{recipient_user_id:b}:{}),biz_opaque_callback_data:m.body.biz_opaque_callback_data});
const run=()=>raw('/api/internal/dispatch','GET',undefined,{Authorization:'Bearer '+process.env.CRON_SECRET});
const pt=()=>({latitude:28.61,longitude:77.21,accuracy:20,capturedAt:new Date().toISOString(),source:'gps'});
try{
 const signup=await api('/api/auth/signup',null,{username:'wa_'+Date.now(),password:'Fixture-123456!',fullName:'Synthetic WhatsApp',phone:'+919876543211',emergencyContact:'+'+phone});
 assert.equal(signup.status,201);const t=signup.data.token,uid=signup.data.user.id;
 let verified=()=>api('/api/whatsapp-consent',t);
 assert.equal((await verified()).data.verified,false);
 const vurl='/api/providers/whatsapp/webhook?hub.mode=subscribe&hub.verify_token='+encodeURIComponent(process.env.WHATSAPP_VERIFY_TOKEN)+'&hub.challenge=1234';
 assert.equal(await (await raw(vurl)).text(),'1234');assert.equal((await raw(vurl.replace(encodeURIComponent(process.env.WHATSAPP_VERIFY_TOKEN),'wrong'))).status,403);
 const a=await api('/api/whatsapp-consent/invite',t,{});assert.equal(a.status,201);assert.equal(msgs().length,0,'Invitation should not send');
 const invite=new URL(a.data.url).pathname,code=invite.split('/').pop();
 assert.equal((await raw(invite)).status,200);assert.equal((await verified()).data.verified,false);
 const agree=command('KAVACH AGREE '+code);assert.equal((await hook(event([agree]),false)).status,403);
 await hook(event([command('KAVACH AGREE '+code,other)]));assert.equal((await verified()).data.verified,false,'Wrong sender cannot verify');
 await hook(event([command('KAVACH AGREE '+code)],[],'11111111'));assert.equal((await verified()).data.verified,false,'Wrong WABA ignored');
 assert.equal((await hook(event([agree]))).status,200);assert.equal((await verified()).data.verified,true);
 assert.equal((await raw(invite)).status,404);assert.equal(msgs().length,0,'No automatic welcome');
 const create=()=>api('/api/emergencies',t,{...pt(),contactConsent:false,whatsappConsent:true,locationConsent:true,liveConsent:false});
 const close=id=>api('/api/emergencies/'+id+'/close',t,{});
 const state=async(id)=>(await db.query("SELECT status,attempt_count,link_hash,provider_key FROM whatsapp_jobs WHERE event_id=$1",[id])).rows[0];
 let e=await create();assert.equal(e.status,200);let id=e.data.event.id;
 await poll(()=>msgs()[0]);const m=msgs()[0];assert.equal(m.body.type,'template');assert.equal(m.body.to,phone);assert.doesNotMatch(JSON.stringify(m.body),/28\.61|77\.21|Synthetic WhatsApp|@example/);
 assert.equal(Number((await db.query("SELECT count(*) FROM emergency_messages WHERE event_id=$1 AND purpose='guardian'",[id])).rows[0].count),0,'WhatsApp-only does not add voice or SMS');
 const link='/api/whatsapp-alert/'+m.body.template.components[0].parameters[0].text;
 assert.equal((await raw(link)).status,200);
 assert.equal((await raw(link)).headers.get('cache-control'),'private, no-store');
 await hook(event([], [recipient(m,'delivered',bsOther,other)]));assert.notEqual((await state(id)).status,'delivered');
 await hook(event([], [recipient(m,'delivered')]),false);assert.notEqual((await state(id)).status,'delivered');
 await hook(event([], [recipient(m,'sent')]));assert.equal((await state(id)).status,'sent');
 await hook(event([], [recipient(m,'read',bs,null)]));assert.equal((await state(id)).status,'read','Bound BSUID can correlate receipt without phone');
 await hook(event([], [recipient(m,'delivered'),recipient(m,'failed',null)]));assert.equal((await state(id)).status,'read');
 await run();assert.equal(msgs().length,1);assert.equal(emails().length,0);assert.match(JSON.stringify((await api('/api/emergencies',t)).data.messages),/WhatsApp|whatsapp/);
 assert.equal((await close(id)).status,200);assert.equal((await raw(link)).status,404);
 // Verified, explicitly opted-in email only: no duplicate after signed definite failure.
 let inv=await api('/api/email-contacts',t,{kind:'guardian',email:'guardian@example.test',permission:true});assert.equal(inv.status,202);
 const mail=emails()[0];const emailVerify=new URL(mail.body.textContent.match(/https:\/\/[^\s]+/)[0]).pathname;assert.equal((await raw(emailVerify,'POST')).status,200);
 mode('accepted');e=await create();id=e.data.event.id;await poll(()=>msgs().length>=2);const m2=msgs()[1];await hook(event([],[recipient(m2,'failed',null)]));await run();
 await poll(()=>emails().length>=2);assert.equal(emails().length,2);await run();assert.equal(emails().length,2,'One fallback, existing consent and dedupe');assert.doesNotMatch(emails()[1].body.textContent,/28\.61|77\.21/);
 await close(id);
 mode('unknown');e=await create();id=e.data.event.id;await poll(async()=>((await state(id))?.status==='unknown'));await run();assert.equal(msgs().length,3);assert.equal(emails().length,2,'Unknown is not a definitive failure');await close(id);
 // Explicit transient rate limit gets one bounded retry (simulate elapsed delay in fixture only).
 mode('rate');e=await create();id=e.data.event.id;await poll(async()=>((await state(id))?.status==='retry'));await db.query("UPDATE whatsapp_jobs SET next_at=now() WHERE event_id=$1",[id]);await run();
 await poll(async()=>((await state(id))?.attempt_count===2&&(await state(id))?.status==='failed'));await run();assert.equal(msgs().length,5);await poll(()=>emails().length===3);await close(id);
 mode('paused');e=await create();id=e.data.event.id;await poll(async()=>((await state(id))?.status==='unavailable'));assert.equal(msgs().length,5);assert.equal(emails().length,3,'Unapproved template is not carrier delivery failure');await close(id);
 mode('slow-template');const checks=read().filter(x=>x.kind==='template-check').length;e=await create();id=e.data.event.id;await poll(()=>read().filter(x=>x.kind==='template-check').length>checks);await close(id);await pause(1300);assert.equal(msgs().length,5,'Closure before final eligibility check prevents send');
 mode('accepted');e=await create();id=e.data.event.id;await poll(()=>msgs().length===6);const stop=command('STOP',null,bs);assert.equal((await hook(event([stop]))).status,200);assert.equal((await verified()).data.verified,false,'BSUID-only STOP revokes current consent');await hook(event([agree]));assert.equal((await verified()).data.verified,false,'Repeated AGREE cannot resurrect stopped consent');
 assert.equal((await raw('/api/whatsapp-alert/'+msgs()[5].body.template.components[0].parameters[0].text)).status,404);await close(id);
 // Save and restore the original number does not restore opt-in. No new raw consent/body/phone/link retained in queues.
 await api('/api/auth/profile',t,{fullName:'Synthetic WhatsApp',phone:'+919876543211',emergencyContact:'+'+other},'PUT');
 await api('/api/auth/profile',t,{fullName:'Synthetic WhatsApp',phone:'+919876543211',emergencyContact:'+'+phone},'PUT');assert.equal((await verified()).data.verified,false);
 // Native Meta identity-change event must revoke the old consent and every existing link.
 const nextInvite=async()=>{await db.query("UPDATE whatsapp_contacts SET requested_at=now()-interval '2 minutes' WHERE user_id=$1",[uid]);const x=await api('/api/whatsapp-consent/invite',t,{});assert.equal(x.status,201);return new URL(x.data.url).pathname.split('/').pop();};
 let code2=await nextInvite();await hook(event([{...command('KAVACH AGREE '+code2),group_id:'group-fixture'}]));assert.equal((await verified()).data.verified,false,'Group cannot opt in');
 await hook(event([command('KAVACH AGREE '+code2)]));assert.equal((await verified()).data.verified,true);
 e=await create();id=e.data.event.id;await poll(()=>msgs().length===7);const oldLink='/api/whatsapp-alert/'+msgs()[6].body.template.components[0].parameters[0].text;assert.equal((await raw(oldLink)).status,200);
 const changed={type:'system',id:messageId(),timestamp:ts(),system:{type:'user_changed_user_id',previous_user_id:bs,user_id:bsOther}};
 assert.equal((await hook(event([changed]),false)).status,403);assert.equal((await verified()).data.verified,true);
 await hook(event([changed]));assert.equal((await verified()).data.verified,false);assert.equal((await raw(oldLink)).status,404);await close(id);
 // A BSUID change neither migrates consent nor lets the new BSUID alone claim the next invite.
 code2=await nextInvite();await hook(event([command('KAVACH AGREE '+code2,null,bsOther)]));assert.equal((await verified()).data.verified,false);
 await hook(event([command('KAVACH AGREE '+code2,phone,bsOther)]));assert.equal((await verified()).data.verified,true);
 await hook(event([changed]));assert.equal((await verified()).data.verified,true,'Identical provider-event replay cannot affect later consent');
 const delayed={type:'system',id:messageId(),timestamp:String(Number(ts())-3600),from:phone,system:{type:'user_changed_number',wa_id:other,previous_user_id:bs,user_id:bsOther}};
 await hook(event([delayed]));assert.equal((await verified()).data.verified,true,'Previously unseen identity change earlier than new consent cannot revoke newer verification');
 e=await create();id=e.data.event.id;await poll(()=>msgs().length===8);
 const changedNumber={type:'system',id:messageId(),timestamp:ts(),from:phone,system:{type:'user_changed_number',wa_id:other,user_id:bs}};
 await hook(event([changedNumber]));assert.equal((await verified()).data.verified,false);assert.equal((await raw('/api/whatsapp-alert/'+msgs()[7].body.template.components[0].parameters[0].text)).status,404);await close(id);
 const jobs=(await db.query('SELECT * FROM whatsapp_jobs WHERE user_id=$1',[uid])).rows;for(const j of jobs){const json=JSON.stringify(j);assert.ok(!json.includes(phone));assert.ok(!json.includes('28.61'));assert.ok(!json.includes('KAVACH AGREE'));assert.ok(!json.includes('wamid.'));}
 console.log('PASS: isolated actual HTTP/PG + mock Cloud API, invite/no send/signature/number/WABA, consent/BSUID STOP/replay, native identity-change revoke/no silent migration, group opt-in rejection, WhatsApp-only dispatch, signed monotonic statuses, definite email fallback, unknown no resend, bounded 429 retry, template approval and closure, revoked links, phone changes, no raw outbox PII.');
}finally{await db.end();}
