import assert from "node:assert/strict";
const now = Date.now();
let permission: PermissionState = "granted";
let calls = 0;
let fail = false;
let silent = false;
const position = { coords: { latitude: 28.61, longitude: 77.20, accuracy: 15 }, timestamp: now };
Object.defineProperty(globalThis, "window", { value: { isSecureContext: true } });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
  permissions: { query: async () => ({ state: permission }) },
  geolocation: {
    getCurrentPosition(success: Function, error: Function) {
      calls++;
      if (silent) return;
      if (fail || calls === 1) error({ code: 1, message: "provider denied" });
      else success(position);
    },
  },
}});
const { currentLocation, locationError } = await import("../client/src/lib/location");
const result = await currentLocation(true);
assert.equal(result.latitude, position.coords.latitude);
assert.equal(result.accuracy, 15);
assert.equal(calls, 2, "Retry when permission is granted but the first provider fails");
await currentLocation();
assert.equal(calls, 2, "Share recent real fixes across features");
fail = true;
await assert.rejects(currentLocation(true), /provider refused/);
permission = "denied";
await assert.rejects(currentLocation(true), /blocked for this site/);
assert.match(locationError({ code: 2, message: "" }, "granted"), /could not obtain/);
permission = "granted";
silent = true;
const originalTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((callback: () => void) => originalTimeout(callback, 5)) as typeof setTimeout;
try {
  await assert.rejects(currentLocation(true), /did not return a location in time/);
} finally {
  globalThis.setTimeout = originalTimeout;
}
silent = false;
fail = false;
assert.equal((await currentLocation(true)).latitude, position.coords.latitude);
console.log("PASS: permission-aware GPS retry, recent fix reuse and accurate device error messages.");
