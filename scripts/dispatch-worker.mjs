// Run on an operator-controlled always-on worker, not in the browser.
const raw=process.env.KAVACH_DISPATCH_ORIGIN, secret=process.env.CRON_SECRET;
if(!raw||!secret||secret.length<32)throw Error("Set a trusted KAVACH_DISPATCH_ORIGIN and 32+ character CRON_SECRET.");
const origin=new URL(raw);
if(origin.username||origin.password||origin.search||origin.hash||origin.pathname!=="/"||!(origin.protocol==="https:"||origin.protocol==="http:"&&["127.0.0.1","localhost","[::1]"].includes(origin.hostname)))throw Error("Use only a trusted HTTPS origin (HTTP allowed on loopback).");
const tick=Math.min(60000,Math.max(5000,Number(process.env.DISPATCH_INTERVAL_MS)||10000));
let stopping=false;process.on("SIGTERM",()=>{stopping=true;});process.on("SIGINT",()=>{stopping=true;});
do{
 const outputs=await Promise.all(["dispatch","booking-dispatch"].map(async task=>{try{
 const r=await fetch(new URL("/api/internal/"+task,origin),{headers:{Authorization:"Bearer "+secret},redirect:"error",signal:AbortSignal.timeout(45000)});return task+":"+r.status;
 }catch{return task+":unreachable";}}));
 console.log(new Date().toISOString(),outputs.join(" "));
 if(process.env.DISPATCH_ONCE==="true"||stopping)break;await new Promise(resolve=>setTimeout(resolve,tick));
}while(!stopping);
