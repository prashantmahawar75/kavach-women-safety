// Explicit allowlist: never inherit account-level TTS language/voice mappings,
// which can select a billed voice. The previously consumed test XML is separate.
const basic=Object.freeze({voice:'woman',language:'en-US'} as const);
const india=Object.freeze({voice:'Polly.Aditi',language:'en-IN'} as const);
export function twilioAlertVoice(env:NodeJS.ProcessEnv=process.env){
 return env.VOICE_PROVIDER==='twilio'&&env.TWILIO_ENABLED==='true'&&
  env.TWILIO_MODE==='production'&&env.NOTIFICATION_MODE==='live'&&
  env.TWILIO_APPROVED_USE_CASE==='true'&&env.TWILIO_ALERT_PAID_TTS_APPROVED==='true'&&
  env.TWILIO_ALERT_VOICE===india.voice&&env.TWILIO_ALERT_LANGUAGE===india.language
  ?india:basic;
}
// XML 1.0-safe character data / quoted attributes. Do not pass user content
// or environment strings directly into markup.
export function escapeTwiml(text:string){
 return Array.from(text).filter(c=>{
  const n=c.codePointAt(0)!;
  return n===9||n===10||n===13||(n>=0x20&&n<=0xd7ff)||(n>=0xe000&&n<=0xfffd)||(n>=0x10000&&n<=0x10ffff);
 }).join('').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
}
export function twilioAlertSay(text:string,env:NodeJS.ProcessEnv=process.env){
 const {voice,language}=twilioAlertVoice(env);
 return '<Say voice="'+voice+'" language="'+language+'">'+escapeTwiml(text)+'</Say>';
}
