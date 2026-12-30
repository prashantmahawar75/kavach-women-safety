import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {apiRequest} from '@/lib/queryClient';
type Test={configured:boolean;recipient?:string;mode?:string;instructionMode?:string;status?:string;detail?:string;attemptedAt?:string|null};
export default function TwilioTestCard(){
 const cache=useQueryClient(),q=useQuery<Test>({queryKey:['/api/operations/twilio-test'],retry:false,refetchInterval:5000});
 const [consent,setConsent]=useState(false),[confirm,setConfirm]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const d=q.data;
 if(!d?.configured)return null;
 async function dial(){if(!consent||confirm!=='KAVACH TEST CALL'||busy)return;setBusy(true);setError('');try{await apiRequest('POST','/api/operations/twilio-test',{confirmation:confirm,consent});}catch(e){setError((e as Error).message);}finally{setBusy(false);await cache.invalidateQueries({queryKey:['/api/operations/twilio-test']});}}
 return <section className="mb-6 rounded-xl border border-amber-300 bg-white p-4 space-y-3" aria-labelledby="twilio-test-title">
 <h2 id="twilio-test-title" className="font-bold text-lg">Twilio voice · one local test call</h2>
 <p className="text-sm">Test recipient {d.recipient} · {d.instructionMode}. A real call may use trial minutes. It speaks a labelled synthetic example, then hangs up. This is not an SOS, and sends no SMS or WhatsApp.</p>
 <p className="text-sm font-medium" role="status">Status: {d.status} · {d.detail}</p>
 {d.status==='not-started'&&<><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I confirm the verified recipient shown above expects and agrees to one test call.</label>
 <label className="block text-sm font-medium">Type KAVACH TEST CALL to confirm<input className="block w-full max-w-xs rounded border p-2 mt-1" value={confirm} onChange={e=>setConfirm(e.target.value)}/></label>
 <Button type="button" disabled={busy||!consent||confirm!=='KAVACH TEST CALL'} onClick={()=>void dial()}>{busy?'Requesting test call…':'Place one test call'}</Button></>}
 <Button type="button" variant="outline" onClick={()=>void q.refetch()}>Refresh status</Button>
 {error&&<p className="text-sm text-amber-900" role="alert">{error}</p>}
 <p className="text-xs text-slate-600">No automatic retry. A completed provider call does not prove a person heard the message. Normal SOS never uses test mode.</p>
 </section>;
}
