export function isUnauthorizedError(e:Error){return /access token required|invalid token|session ended|unauthorized/i.test(e.message);}
const hint="kavach_session_hint";
export function getAuthToken():string|null{
 if(localStorage.getItem(hint)==="cookie")return "cookie";
 // Once-only migration of sessions created by older versions; never persist new JWTs here.
 const old=localStorage.getItem("kavach_token");if(old){localStorage.removeItem("kavach_token");sessionStorage.setItem("kavach_legacy",old);}
 return sessionStorage.getItem("kavach_legacy");
}
export function authHeaders():Record<string,string>{const v=getAuthToken();return v==="cookie"?{"X-Kavach-Browser":"1"}:v?{Authorization:"Bearer "+v}:{};}
export function setAuthToken(v:string){removeAuthToken();if(v==="cookie")localStorage.setItem(hint,"cookie");else sessionStorage.setItem("kavach_legacy",v);}
export function removeAuthToken(){localStorage.removeItem("kavach_token");localStorage.removeItem(hint);sessionStorage.removeItem("kavach_legacy");}
