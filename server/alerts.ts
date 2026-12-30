import type {Delivery} from './providers';
export function emailReady(){return process.env.NOTIFICATION_MODE==='live'&&process.env.BREVO_ENABLED==='true'&&!!process.env.BREVO_API_KEY&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.ALERT_EMAIL_FROM||'');}
export async function sendEmail(to:string,subject:string,message:string):Promise<Delivery>{
 if(!emailReady())return {status:'unavailable',detail:'Verified email fallback is not configured.',provider:'brevo'};
 try{const response=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'Content-Type':'application/json','api-key':process.env.BREVO_API_KEY!,Accept:'application/json'},body:JSON.stringify({sender:{email:process.env.ALERT_EMAIL_FROM},to:[{email:to}],subject,textContent:message}),redirect:'error',signal:AbortSignal.timeout(10000)});const d=await response.json().catch(()=>null);
 if(response.ok&&typeof d?.messageId==='string')return {status:'queued',detail:'Email service accepted the message; inbox delivery not confirmed.',sid:d.messageId.slice(0,200),provider:'brevo'};
 if(response.status>=400&&response.status<500&&response.status!==408&&response.status!==429)return {status:'failed',detail:'Email submission rejected.',provider:'brevo'};
 return {status:'unknown',detail:'Email submission outcome unknown; not resent.',provider:'brevo'};}catch{return {status:'unknown',detail:'Email submission outcome unknown; not resent.',provider:'brevo'};}
}
