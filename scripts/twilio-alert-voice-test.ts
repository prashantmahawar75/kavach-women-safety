import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {TEST_TWIML} from '../server/twilio-provider';
import {twilioAlertSay,twilioAlertVoice,escapeTwiml} from '../server/twilio-alert-voice';

const live={VOICE_PROVIDER:'twilio',TWILIO_ENABLED:'true',TWILIO_MODE:'production',TWILIO_APPROVED_USE_CASE:'true',NOTIFICATION_MODE:'live'};
const india={TWILIO_ALERT_VOICE:'Polly.Aditi',TWILIO_ALERT_LANGUAGE:'en-IN',TWILIO_ALERT_PAID_TTS_APPROVED:'true'};
const basic={voice:'woman',language:'en-US'},aditi={voice:'Polly.Aditi',language:'en-IN'};
assert.deepEqual(twilioAlertVoice({}),basic,'Default cannot inherit a paid account mapping');
assert.deepEqual(twilioAlertVoice(live),basic);
assert.equal(twilioAlertSay('Please check on them directly.',live),'<Say voice="woman" language="en-US">Please check on them directly.</Say>');
assert.deepEqual(twilioAlertVoice({...live,...india}),aditi,'Indian accent requires exact approved voice and locale');
assert.equal(twilioAlertSay('Please check on them directly.',{...live,...india}),'<Say voice="Polly.Aditi" language="en-IN">Please check on them directly.</Say>');
for(const patch of [
 {TWILIO_ALERT_PAID_TTS_APPROVED:'false'},{TWILIO_ALERT_PAID_TTS_APPROVED:undefined},{TWILIO_ALERT_LANGUAGE:'hi-IN'},{TWILIO_ALERT_LANGUAGE:undefined},{TWILIO_ALERT_VOICE:'Polly.Kajal-Neural'},{TWILIO_ALERT_VOICE:'Polly.Aditi" foo="evil'},{TWILIO_ALERT_VOICE:undefined},{TWILIO_MODE:'test'},{VOICE_PROVIDER:'plivo'},{TWILIO_APPROVED_USE_CASE:'false'},{NOTIFICATION_MODE:'mock'},{TWILIO_ENABLED:'false'}
]){
 assert.deepEqual(twilioAlertVoice({...live,...india,...patch}),basic,'Unapproved or invalid combination falls back only to explicit Basic');
 assert.match(twilioAlertSay('Test',{...live,...india,...patch}),/^<Say voice="woman" language="en-US">/);
}
assert.equal(escapeTwiml(`A & B <Say> "x" 'y'\u0000`),'A &amp; B &lt;Say&gt; &quot;x&quot; &apos;y&apos;');
assert.equal(twilioAlertSay('<Dial>112</Dial> & "quoted"',{...live,...india}),'<Say voice="Polly.Aditi" language="en-IN">&lt;Dial&gt;112&lt;/Dial&gt; &amp; &quot;quoted&quot;</Say>');
assert.equal(createHash('sha256').update(TEST_TWIML).digest('hex'),'3b1eb0f4efa5a10e2f7777d39de830cc4c143fd970b3f7c821107f9e8f965755','Existing consumed trial speech must remain byte-for-byte unchanged');
console.log('PASS: explicitly free Basic fallback, gated Indian English Polly Aditi, invalid locale/voice rejection, XML escaping and unchanged trial speech.');
