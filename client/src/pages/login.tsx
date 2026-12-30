import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useMutation } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { setAuthToken } from "@/lib/auth-utils";
import { Shield } from "lucide-react";
import type { LoginResponse } from "@/types";

const loginSchema = z.object({
  username: z.string().min(1, "Username is required"),
  password: z.string().min(1, "Password is required"),
});

import { registration as signupSchema } from "@shared/validation";

type LoginForm = z.infer<typeof loginSchema>;
type SignupForm = z.infer<typeof signupSchema>;

interface LoginProps {
  onAuthSuccess: () => void;
}

export default function Login({ onAuthSuccess }: LoginProps) {
  const [isSignup, setIsSignup] = useState(false);
  const { toast } = useToast();

  const loginForm = useForm<LoginForm>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      username: "",
      password: "",
    },
  });

  const signupForm = useForm<SignupForm>({
    resolver: zodResolver(signupSchema),
    defaultValues: {
      username: "",
      password: "",
      fullName: "",
      phone: "",
      emergencyContact: "",
    },
  });

  const loginMutation = useMutation({
    mutationFn: async (data: LoginForm): Promise<LoginResponse> => {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json','X-Kavach-Browser':'1' },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Login failed');
      }

      return response.json();
    },
    onSuccess: (data) => {
      setAuthToken(data.token);
      toast({
        title: "Login successful",
        description: `Welcome${data.user.role === 'admin' ? ' Admin' : ''}!`,
      });
      onAuthSuccess();
    },
    onError: (error: Error) => {
      toast({
        title: "Login failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const signupMutation = useMutation({
    mutationFn: async (data: SignupForm): Promise<LoginResponse> => {
      const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json','X-Kavach-Browser':'1' },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.message || 'Signup failed');
      }

      return response.json();
    },
    onSuccess: (data) => {
      setAuthToken(data.token);
      toast({
        title: "Account created",
        description: "Welcome to Kavach!",
      });
      onAuthSuccess();
    },
    onError: (error: Error) => {
      toast({
        title: "Signup failed",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const onLoginSubmit = (data: LoginForm) => {
    loginMutation.mutate(data);
  };

  const onSignupSubmit = (data: SignupForm) => {
    signupMutation.mutate(data);
  };

  const fields=isSignup?["username","fullName","phone","emergencyContact","password"]:["username","password"];
  const labels:Record<string,string>={username:"Username",fullName:"Full name",phone:"Your mobile number",emergencyContact:"Trusted contact’s number",password:"Password"};
  const hints:Record<string,string>={username:"username",fullName:"name",phone:"tel",emergencyContact:"off",password:isSignup?"new-password":"current-password"};
  return <main className="entry"><header className="entry-bar"><span className="brand"><Shield size={25} aria-hidden="true"/>Kavach</span><a className="emergency-dial" href="tel:112">Call 112</a></header>
    <div className="entry-body"><section className="entry-intro"><h1>Community help, <br/>close to home.</h1><p>Ask nearby helpers, choose who sees your location, or report an incident in your area.</p><p className="entry-note">In immediate danger? Call <a href="tel:112">112</a> directly. Kavach does not contact emergency services for you.</p></section>
    <section className="entry-form" aria-labelledby="entry-heading"><h2 id="entry-heading">{isSignup?"Create an account":"Welcome back"}</h2><div className="entry-switch" role="group" aria-label="Account access">{[false,true].map(v=><button key={String(v)} data-testid={v?"button-switch-signup":"button-switch-login"} type="button" aria-pressed={isSignup===v} onClick={()=>setIsSignup(v)}>{v?"Sign up":"Sign in"}</button>)}</div>
    <form noValidate onSubmit={isSignup?signupForm.handleSubmit(onSignupSubmit):loginForm.handleSubmit(onLoginSubmit)} className="space-y-4">{fields.map(k=>{
     const id=(isSignup?"signup-":"")+k,err=(isSignup?signupForm.formState.errors:loginForm.formState.errors) as Record<string,{message?:string}>;
     return <div key={id}><Label htmlFor={id}>{labels[k]}</Label><Input id={id} type={k==="password"?"password":k==="phone"||k==="emergencyContact"?"tel":"text"} autoComplete={hints[k]} required aria-invalid={!!err[k]} aria-describedby={err[k]?id+"-error":isSignup&&["password","emergencyContact"].includes(k)?id+"-hint":undefined} data-testid={"input-"+(isSignup&&["username","password"].includes(k)?"signup-":"")+(k==="fullName"?"fullname":k==="emergencyContact"?"emergency-contact":k)} {...(isSignup?signupForm.register(k as keyof SignupForm):loginForm.register(k as keyof LoginForm))}/>
     {isSignup&&k==="password"&&<p className="field-help" id={id+"-hint"}>Use at least 10 characters.</p>}{k==="emergencyContact"&&<p className="field-help" id={id+"-hint"}>Use a number you have permission to contact. Numbers are not verified by Kavach.</p>}{err[k]&&<p id={id+"-error"} role="alert" className="field-error">{err[k].message}</p>}</div>})}
     <Button data-testid={isSignup?"button-signup":"button-login"} className="entry-submit" type="submit" disabled={loginMutation.isPending||signupMutation.isPending}>{loginMutation.isPending||signupMutation.isPending?"Please wait…":isSignup?"Create account":"Sign in"}</Button></form></section></div></main>;
}
