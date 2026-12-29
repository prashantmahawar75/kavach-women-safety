import { exotelSend } from './exotel';
type Delivery = { status: 'queued' | 'unavailable' | 'failed' | 'unknown'; detail?: string; sid?: string };

const phone = /^\+[1-9]\d{7,14}$/;

async function twilioRequest(resource: 'Messages' | 'Calls', data: URLSearchParams): Promise<Delivery> {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_FROM_NUMBER) {
    return { status: 'unavailable', detail: 'Phone delivery is not configured' };
  }
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/${resource}.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: data,
    signal: AbortSignal.timeout(10000),
  });
  return response.ok ? { status: 'queued' } : { status: 'failed', detail: `Provider returned ${response.status}` };
}

export async function sendEmergencyAlerts(input: {
  name: string; contact?: string | null; latitude: number; longitude: number;
}): Promise<{ sms: Delivery; call: Delivery; email: Delivery }> {
  const maps = `https://maps.google.com/?q=${input.latitude},${input.longitude}`;
  const message = `Kavach SOS from ${input.name}. Location: ${maps}. Please contact them and local emergency services.`;
  if (process.env.EXOTEL_API_KEY) {
    const spoken = `Kavach alert. ${input.name} needs help at the location shared by SMS. Please check your SMS for the exact location and contact them immediately.`;
    const [sms, call] = await Promise.all([exotelSend('sms',input.contact||'',message),exotelSend('call',input.contact||'',spoken)]);
    return {sms,call,email:{status:'unavailable',detail:'Email was not requested for this provider'}};
  }
  const validContact = input.contact && phone.test(input.contact);
  const smsData = new URLSearchParams({ To: input.contact || '', From: process.env.TWILIO_FROM_NUMBER || '', Body: message });
  const callData = new URLSearchParams({
    To: input.contact || '', From: process.env.TWILIO_FROM_NUMBER || '',
    Twiml: `<Response><Say>Kavach emergency alert from ${input.name.replace(/[<>&"']/g, '')}. Check your text message for their location and contact local emergency services.</Say></Response>`,
  });
  const settle = async (action: () => Promise<Delivery>): Promise<Delivery> => {
    try { return await action(); } catch { return { status: 'failed', detail: 'Provider request failed' }; }
  };
  const sms = validContact ? await settle(() => twilioRequest('Messages', smsData)) : { status: 'unavailable' as const, detail: 'A valid contact number in international format is required' };
  const call = validContact ? await settle(() => twilioRequest('Calls', callData)) : { status: 'unavailable' as const, detail: 'A valid contact number in international format is required' };

  let email: Delivery = { status: 'unavailable', detail: 'Email delivery is not configured' };
  if (process.env.BREVO_API_KEY && process.env.ALERT_EMAIL_TO && process.env.ALERT_EMAIL_FROM) {
    email = await settle(async () => {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY!, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sender: { email: process.env.ALERT_EMAIL_FROM }, to: [{ email: process.env.ALERT_EMAIL_TO }], subject: 'Kavach SOS alert', textContent: message }),
        signal: AbortSignal.timeout(10000),
      });
      return response.ok ? { status: 'queued' } : { status: 'failed', detail: `Provider returned ${response.status}` };
    });
  }
  return { sms, call, email };
}
// Provider email worker. Messages stay pending until credentials are configured.
export async function sendHelperEmail(to: string, message: string) {
  if (!process.env.BREVO_API_KEY || !process.env.ALERT_EMAIL_FROM) return false;
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-key': process.env.BREVO_API_KEY },
    body: JSON.stringify({sender:{email:process.env.ALERT_EMAIL_FROM},to:[{email:to}],subject:'Kavach helper account update',textContent:message}),
    signal: AbortSignal.timeout(10000),
  });
  return response.ok;
}
