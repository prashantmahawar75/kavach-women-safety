import {twilioConfig} from './twilio-provider';
import {startTwilioVoice,twilioVoiceReceipt} from './twilio-callbacks';
import {whatsappConfig} from './whatsapp-provider';
import {fast2smsSend,fast2smsReceipt,smsReady,voiceReady,type Channel,type Delivery,publicOrigin} from './providers';
import {startVoice,voiceReceipt} from './voice-callbacks';
import {scopeActive,type Scope} from './notification-scope';
import {emailReady} from './alerts';
const chosenVoice=()=>process.env.VOICE_PROVIDER||'plivo';
const selectedVoiceReady=()=>chosenVoice()==='twilio'?!!twilioConfig('production'):chosenVoice()==='plivo'&&voiceReady();
const pause:Record<Channel,number>={sms:0,call:0};
export function channelReadiness(purpose='guardian'){const live=process.env.NOTIFICATION_MODE==='live';return {sms:live&&smsReady(purpose)&&Date.now()>=pause.sms,call:live&&selectedVoiceReady()&&Date.now()>=pause.call,email:live&&emailReady()&&!!publicOrigin(),whatsapp:!!whatsappConfig()};}
export function notificationMode(){if(process.env.NOTIFICATION_MODE==='live'){const r=channelReadiness();return r.sms||r.call||r.email||r.whatsapp?'live':'disabled';}return process.env.NODE_ENV==='production'?'disabled':'mock';}
export async function notify(channel:Channel,phone:string,message:string,purpose='booking',scope?:Scope,ref='',token=''):Promise<Delivery>{
 if(notificationMode()==='mock')return {status:'simulated',detail:'Development mock; no notification sent.'};
 if(!channelReadiness(purpose)[channel])return {status:'unavailable',detail:'This notification channel is not configured or temporarily unavailable.'};
 if(!scope||!await scopeActive(scope))return {status:'unavailable',detail:'Request no longer active.'};
 const r=channel==='call'?(chosenVoice()==='twilio'?await startTwilioVoice(scope,phone):await startVoice(scope,phone)):await fast2smsSend(phone,purpose,token,ref);if(r.detail.includes('(401)'))pause[channel]=Date.now()+60000;return r;
}
export async function reconcile(channel:Channel,delivery:Partial<Delivery>){if(delivery.provider==='fast2sms'&&channel==='sms'&&delivery.sid&&delivery.recipientDigest)return fast2smsReceipt(delivery.sid,delivery.recipientDigest);if(delivery.provider==='plivo'&&channel==='call'&&delivery.reference)return voiceReceipt(delivery.reference);if(delivery.provider==='twilio'&&channel==='call'&&delivery.reference)return twilioVoiceReceipt(delivery.reference);return null;}
