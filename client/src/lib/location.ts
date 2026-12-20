export type LocatedPoint={latitude:number;longitude:number;accuracy:number;capturedAt:string;source:'gps'};
export function locationError(error:Pick<GeolocationPositionError,'code'>):string {
 if(error.code===1)return 'Location permission is blocked. Allow location in this site’s browser settings and your device settings, then retry.';
 if(error.code===2)return 'Your device cannot determine a position. Check location services or try a GPS-enabled phone.';
 return 'Location lookup timed out. Retry outdoors or with a better network connection.';
}
export function currentLocation():Promise<LocatedPoint>{return new Promise((resolve,reject)=>{
 if(!window.isSecureContext)return reject(new Error('Location requires HTTPS or localhost.'));
 if(!navigator.geolocation)return reject(new Error('This browser does not support geolocation.'));
 const success=(p:GeolocationPosition)=>resolve({latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy,capturedAt:new Date(p.timestamp).toISOString(),source:'gps'});
 navigator.geolocation.getCurrentPosition(success,error=>{
  if(error.code===1)return reject(new Error(locationError(error)));
  navigator.geolocation.getCurrentPosition(success,e=>reject(new Error(locationError(e))),{enableHighAccuracy:false,timeout:15000,maximumAge:30000});
 },{enableHighAccuracy:true,timeout:10000,maximumAge:15000});
});}
