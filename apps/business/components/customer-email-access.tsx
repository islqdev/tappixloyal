"use client";

import { FormEvent, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { csrfHeaders } from "@/lib/csrf";
import styles from "./customer-email-access.module.css";

export function CustomerEmailAccess({ login=false, company="", onAuthenticated }: { login?:boolean; company?:string; onAuthenticated?:()=>void }) {
 const [email,setEmail]=useState("");
 const [verified,setVerified]=useState("");
 const [code,setCode]=useState("");
 const [step,setStep]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [delivery,setDelivery]=useState("");
 async function request(path:string,body?:unknown) {
  let response: Response;
  try {
   response=await fetch(`${API_URL}/customer/email${path}`,{credentials:"include",method:body?"POST":"GET",headers:{...csrfHeaders("guest"),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
  } catch {
   throw new Error("Нет связи с сервером. Повторите попытку.");
  }
  const result=await response.json().catch(()=>{throw new Error("Сервер вернул неожиданный ответ. Повторите попытку.");});
  if(!response.ok || !result.success)throw new Error(result.error?.message || "Email временно недоступен");
  return result.data;
 }
 useEffect(()=>{if(login)return;let active=true;void request("").then(data=>{if(active){setVerified(data.email);setDelivery(data.delivery);}}).catch(()=>{if(active)setMessage("Не удалось проверить подключение email");});return()=>{active=false;};},[login]);
 async function submit(event:FormEvent<HTMLFormElement>) {
  event.preventDefault();setBusy(true);setMessage("");
  const form=new FormData(event.currentTarget);
  try {
   const data=await request(login?(step?"/login/verify":"/login/request"):(step?"/confirm":"/request"),{email,code,company:company || String(form.get("company") || "")});
   if(step){if(login)onAuthenticated?.();else{setVerified(email);setStep(false);setMessage("Email подтверждён");}}
   else {setDelivery(data.delivery);setStep(true);}
  }catch(error){setMessage(error instanceof Error?error.message:"Нет связи с сервером");}
  finally{setBusy(false);}
 }
 return <section className={styles.root} aria-label="Доступ по email"><h2>{login?"Войти по email":"Email для входа"}</h2>
  {!login && <p>{verified?`Подтверждён: ${verified}`:"Необязательно. Подтвердите адрес, чтобы открывать карту без Telegram."}</p>}
  {delivery==="test" && <p role="status">Тестовая почта Mailpit: письмо не доставляется во внешний почтовый ящик.</p>}
  {step && <p>{login?"Если этот email подтверждён для карты выбранного заведения, код будет отправлен на него.":"Введите код подтверждения из письма."} Код действует 5 минут.</p>}
  {message && <p role="status">{message}</p>}
  <form onSubmit={submit}>
   {login && !company && <label>Заведение<input name="company" required autoCapitalize="none" /></label>}
   <label>Email<input type="email" value={email} onChange={event=>setEmail(event.target.value)} required readOnly={step} autoComplete="email" /></label>
   {step && <label>Код из письма<input value={code} onChange={event=>setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}
   <button disabled={busy}>{busy?"Подождите…":step?(login?"Открыть карту":"Подтвердить email"):"Получить код на email"}</button>
   {step && <button type="button" disabled={busy} onClick={()=>{setStep(false);setCode("");}}>Изменить адрес или запросить код снова</button>}
  </form>
 </section>;
}
