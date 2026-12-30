import type {Express,Request,RequestHandler} from 'express';
import {createHash} from 'node:crypto';
import {pool} from './db';
import {digestPhone} from './providers';
import {twilioConfig,twilioReceipt,twilioSend,verifyTestBin,TEST_TWIML,type TwilioConfig} from './twilio-provider';
const key=(c:TwilioConfig)=>createHash('sha256').update('twilio-test-v1:'+c.account).digest('hex');
const loopback=(req:Request)=>{
 const local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress||'');
 return local&&/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.get('Host')||'')&&!req.get('X-Forwarded-For')&&!req.get('Forwarded')&&!process.env.VERCEL;
};
const mask=(p:string)=>p.slice(0,3)+'••••••'+p.slice(-4);
const summary=(c:TwilioConfig,row:any)=>({configured:true,recipient:row&&row.recipient_digest!==digestPhone(c.recipients[0])?'Previously configured recipient':mask(c.recipients[0]),mode:'test',instructionMode:c.testUrlKind==='bin'?'verified TwiML Bin (URL)':c.testUrlKind==='public'?'controlled public test XML':'approved inline TwiML',status:row?.status||'not-started',detail:row?.detail||'No test call attempted.',attemptedAt:row?.created_at||null});
export async function registerTwilioTest(app:Express,auth:RequestHandler,admin:RequestHandler){
 const staticSpeech:RequestHandler=(_req,res)=>{if(process.env.TWILIO_STATIC_TEST_TWIML!=='true'){res.sendStatus(404);return;}res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex'}).type('application/xml').send(TEST_TWIML);};
 app.get('/api/providers/twilio/trial-message',staticSpeech);
 app.post('/api/providers/twilio/trial-message',staticSpeech);
 await pool.query("CREATE TABLE IF NOT EXISTS twilio_demo_calls(account_key text PRIMARY KEY,recipient_digest text NOT NULL,status text NOT NULL,detail text NOT NULL,call_sid text,created_at timestamptz NOT NULL DEFAULT now(),checked_at timestamptz)");
 app.get('/api/operations/twilio-test',auth,admin,async(req,res)=>{
  if(!loopback(req)){res.json({configured:false});return;}
  const c=twilioConfig('test');if(!c){res.json({configured:false});return;}
  try{
   await pool.query("UPDATE twilio_demo_calls SET status='unknown',detail='Test call submission could not be confirmed. Not resent.' WHERE account_key=$1 AND status='processing' AND created_at<now()-interval '1 minute'",[key(c)]);
   const row=(await pool.query("SELECT * FROM twilio_demo_calls WHERE account_key=$1",[key(c)])).rows[0];
   if(row?.call_sid&&['queued','unknown'].includes(row.status)){
    const picked=await pool.query("UPDATE twilio_demo_calls SET checked_at=now() WHERE account_key=$1 AND (checked_at IS NULL OR checked_at<now()-interval '5 seconds') RETURNING account_key",[key(c)]);
    if(picked.rowCount){
     const r=await twilioReceipt(c,row.call_sid,row.recipient_digest);
     if(r&&r.status!=='unknown'){await pool.query("UPDATE twilio_demo_calls SET status=$2,detail=$3 WHERE account_key=$1 AND status IN ('queued','unknown')",[key(c),r.status,r.detail]);row.status=r.status;row.detail=r.detail;}
    }
   }
   res.json(summary(c,row));
  }catch{res.status(503).json({message:'Test call status is unavailable.'});}
 });
 app.post('/api/operations/twilio-test',auth,admin,async(req,res)=>{
  const c=twilioConfig('test');if(!c||!loopback(req)){res.status(403).json({message:'The one-call Twilio test requires an explicitly configured loopback demo.'});return;}
  if(!req.is('application/json')||req.body?.confirmation!=='KAVACH TEST CALL'||req.body?.consent!==true||Object.keys(req.body).some(k=>!['confirmation','consent'].includes(k))){res.status(400).json({message:'Explicit confirmation and consent from the verified test recipient are required.'});return;}
  try{
   const already=(await pool.query("SELECT * FROM twilio_demo_calls WHERE account_key=$1",[key(c)])).rows[0];
   if(already){res.status(409).json(summary(c,already));return;}
   // Check the static, owner-controlled test speech BEFORE reserving the one call.
   if(c.testUrl&&!await verifyTestBin(c)){res.status(422).json({message:'The configured TwiML URL does not match the exact synthetic test speech. No call attempted.'});return;}
   const reserved=await pool.query("INSERT INTO twilio_demo_calls(account_key,recipient_digest,status,detail) VALUES($1,$2,'processing','Reserved the one test call; outcome not yet confirmed.') ON CONFLICT(account_key) DO NOTHING RETURNING account_key",[key(c),digestPhone(c.recipients[0])]);
   if(!reserved.rowCount){const current=(await pool.query("SELECT * FROM twilio_demo_calls WHERE account_key=$1",[key(c)])).rows[0];res.status(409).json(summary(c,current));return;}
   const result=await twilioSend(c,c.recipients[0]);
   const row=(await pool.query("UPDATE twilio_demo_calls SET status=$2,detail=$3,call_sid=$4,checked_at=now() WHERE account_key=$1 RETURNING *",[key(c),result.status,result.detail,result.sid||null])).rows[0];
   res.status(202).json(summary(c,row));
  }catch{res.status(503).json({message:'Test request outcome could not be confirmed. Review status; do not repeat the call.'});}
 });
}
