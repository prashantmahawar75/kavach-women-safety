import { z } from "zod";
export const phoneNumber = z.string().trim().transform(v=>v.replace(/[() -]/g,"")).transform(v=>/^\d{10}$/.test(v)?"+91"+v:v).pipe(z.string().regex(/^\+[1-9]\d{7,14}$/,"Enter a valid mobile number, including country code."));
export const contactDetails = z.object({fullName:z.string().trim().min(1,"Enter your name").max(100),phone:phoneNumber,emergencyContact:phoneNumber});
export const registration = contactDetails.extend({username:z.string().trim().min(3).max(64).regex(/^[A-Za-z0-9_.-]+$/,"Use letters, numbers, dash, dot or underscore."),password:z.string().min(10,"Use at least 10 characters.").max(72).refine(v=>new TextEncoder().encode(v).length<=72,"Password exceeds 72 bytes.")});
