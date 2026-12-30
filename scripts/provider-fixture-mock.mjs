// Synthetic only. Explicit fixture path is required. This intercepts *all* non-loopback fetch.
import fs from 'node:fs';import {randomUUID} from 'node:crypto';
const capture=process.env.KAVACH_PROVIDER_CAPTURE;if(!capture||!capture.includes('kavach-provider-test-'))throw Error('Synthetic provider fixture capture path required');
const real=globalThis.fetch,records=new Map();const log=x=>fs.appendFileSync(capture,JSON.stringify(x)+'\n');const reply=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{'Content-Type':'application/json'}});
globalThis.fetch=async(input,init={})=>{
 const u=new URL(String(input));if(u.hostname==='127.0.0.1'||u.hostname==='localhost')return real(input,init);const body=init.body?JSON.parse(String(init.body)):null;
 const mode=fs.readFileSync(capture+'.mode','utf8').trim();
 if(u.origin==='https://www.fast2sms.com'&&u.pathname==='/dev/bulkV2'){const id='S'+randomUUID().replaceAll('-','');records.set(id,body);log({channel:'sms',sid:id,body});if(mode==='unknown')return reply({},503);return reply({return:true,request_id:id});}
 if(u.origin==='https://www.fast2sms.com'&&u.pathname.startsWith('/dev/dlr/')){const id=u.pathname.split('/').pop(),rec=records.get(id);return rec?reply({success:true,data:[{request_id:id,route:'dlt',delivery_status:[{mobile:Number(rec.numbers),status:mode==='fail'?'Failed':'Delivered'}]}]}):reply({},404);}
 if(u.origin==='https://api.plivo.com'&&u.pathname.endsWith('/Call/')){const id=randomUUID();log({channel:'call',sid:id,body});return mode==='unknown'?reply({},503):reply({request_uuid:id},202);}
 if(u.origin==='https://api.plivo.com'){return reply({},404);}
 if(u.origin==='https://api.brevo.com'&&u.pathname==='/v3/smtp/email'){log({channel:'email',body});return reply({messageId:'synthetic-email-'+randomUUID()},201);}
 throw Error('Synthetic fixture blocked all other network requests: '+u.origin);
};
