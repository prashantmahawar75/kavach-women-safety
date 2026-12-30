// Every non-loopback fetch is intercepted. Synthetic data only.
import fs from 'node:fs';import {createHmac} from 'node:crypto';import assert from 'node:assert/strict';
const actual=globalThis.fetch,cap=process.env.KAVACH_TWILIO_CAPTURE,account=process.env.TWILIO_ACCOUNT_SID,token=process.env.TWILIO_AUTH_TOKEN,bin=process.env.TWILIO_TEST_TWIML_URL;
if(!cap?.includes('kavach-twilio-fixture-')||!/^kavach_twilio_fixture_/.test(new URL(process.env.DATABASE_URL).pathname.slice(1)))throw Error('Isolated fixture only');
const xml='<Response><Say voice="woman" language="en-US">This is a Kavach test call. There is no emergency. Here is a synthetic example: Demo User requested a check-in. Example latitude 28.600, longitude 77.200. These are sample coordinates, not a real location being shared. No SMS or WhatsApp message was sent by this test. Thank you for testing Kavach. Goodbye.</Say><Hangup/></Response>';
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});
let seq=0;
globalThis.fetch=async(input,init={})=>{
 const u=new URL(String(input));if(u.hostname==='127.0.0.1'||u.hostname==='localhost')return actual(input,init);
 const mode=fs.readFileSync(cap+'.mode','utf8').trim(),b=new URLSearchParams(String(init.body||''));
 if(u.href===bin){assert.equal(new Headers(init.headers).get('x-twilio-signature'),createHmac('sha1',token).update(bin+'AccountSid'+account).digest('base64'));assert.equal(b.get('AccountSid'),account);return new Response(mode==='bad-bin'?'<Response><Say>Incorrect</Say></Response>':xml);}
 if(u.hostname==='api.twilio.com'){
  assert.equal(new Headers(init.headers).get('authorization'),'Basic '+Buffer.from(account+':'+token).toString('base64'));
  if(init.method==='POST'&&u.pathname.endsWith('/Calls.json')){
   const sid='CA'+(++seq).toString(16).padStart(32,'0'),to=b.get('To'),from=b.get('From');
   fs.appendFileSync(cap,JSON.stringify({kind:'call',sid,to,from,body:Object.fromEntries(b),events:b.getAll('StatusCallbackEvent')})+'\n');
   if(mode==='unknown')return new Response(null,{status:503});
   return json({sid,account_sid:account,to,from,status:'queued',direction:'outbound-api'},201);
  }
  const sid=u.pathname.split('/').pop().replace(/\.json$/,'');const old=fs.readFileSync(cap,'utf8').split('\n').filter(Boolean).map(JSON.parse).find(x=>x.sid===sid);
  return old?json({sid,account_sid:account,to:old.to,from:old.from,status:mode==='receipt-failed'?'no-answer':'completed',direction:'outbound-api'}):json({code:20404},404);
 }
 fs.appendFileSync(cap,JSON.stringify({kind:'unexpected',host:u.hostname,path:u.pathname,method:init.method})+'\n');throw Error('Fixture blocked unexpected provider network');
};
