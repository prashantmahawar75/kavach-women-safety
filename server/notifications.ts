import { exotelSend } from './exotel';
let authFailed=false;
export function notificationMode(){return process.env.NOTIFICATION_MODE==='live'?'live':process.env.NODE_ENV==='production'?'disabled':'mock';}
export async function notify(channel:'sms'|'call',phone:string,message:string){
 const mode=notificationMode();
 if(mode==='mock')return {status:'simulated',detail:'Development mock. No SMS or call was sent.'};
 if(mode==='disabled')return {status:'unavailable',detail:'Live notifications are not enabled'};
 if(authFailed)return {status:'failed',detail:'Provider authentication failed. Automatic retries are stopped.'};
 const result=await exotelSend(channel,phone,message);
 if(result.detail?.includes('401')){authFailed=true;console.error('Exotel notification failed: authentication rejected (HTTP 401). No credentials logged.');}
 return result;
}
