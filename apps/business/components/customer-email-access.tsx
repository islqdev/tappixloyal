"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { csrfHeaders } from "@/lib/csrf";
import { guestCardHeaders } from "@/lib/guest-card";
import styles from "./customer-email-access.module.css";

export function CustomerEmailAccess({ login=false, company="", onAuthenticated }: { login?:boolean; company?:string; onAuthenticated?:()=>void }) {
 const [email,setEmail]=useState("");
 const [verified,setVerified]=useState("");
 const [code,setCode]=useState("");
 const [step,setStep]=useState(false);
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 const [delivery,setDelivery]=useState("");
 const [statusError,setStatusError]=useState(false);
 const [checking,setChecking]=useState(false);
 async function request(path:string,body?:unknown,signal?:AbortSignal) {
  let response: Response;
  try {
   response=await fetch(`${API_URL}/customer/email${path}`,{signal,credentials:"include",method:body?"POST":"GET",headers:{...csrfHeaders("guest"),...(!login?guestCardHeaders():{}),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
  } catch {
   throw new Error("Нет связи с сервером. Повторите попытку.");
  }
  const result=await response.json().catch(()=>{throw new Error("Сервер вернул неожиданный ответ. Повторите попытку.");});
  if(!response.ok || result?.success!==true) {
   const messages:Record<string,string>={EMAIL_LIMIT:"Подождите минуту перед повторным запросом",CODE_INVALID:"Неверный или истёкший код. Проверьте код или запросите новый.",VALIDATION_ERROR:"Укажите корректный email и заведение",EMAIL_NOT_SAVED:"Email не подключён. Запросите новый код или используйте другой адрес."};
   throw new Error(messages[result?.error?.code] || "Email временно недоступен");
  }
  return result.data;
 }
 const refresh=useCallback(async(signal?:AbortSignal)=>{
  setChecking(true);
  try {
   const data=await request("",undefined,signal);
   if(typeof data?.email!=="string")throw new Error("Invalid email status");
   if(!signal?.aborted){setVerified(data.email);setDelivery(data.delivery);setStatusError(false);}
  }catch{if(!signal?.aborted)setStatusError(true);}
  finally{if(!signal?.aborted)setChecking(false);}
 },[]);
 useEffect(()=>{if(login)return;const controller=new AbortController();void refresh(controller.signal);return()=>controller.abort();},[login,refresh]);
 async function submit(event:FormEvent<HTMLFormElement>) {
  event.preventDefault();if(busy || checking)return;setBusy(true);setMessage("");
  const form=new FormData(event.currentTarget);
  try {
   const data=await request(login?(step?"/login/verify":"/login/request"):(step?"/confirm":"/request"),{email,code,company:company || String(form.get("company") || "")});
   if(step){
    if(data?.verified!==true)throw new Error("Не удалось подтвердить email. Повторите попытку.");
    if(login)onAuthenticated?.();else{setVerified(email);setStep(false);setCode("");setMessage("Email подтверждён");}
   }
   else {
    if(data?.delivery!=="test" && data?.delivery!=="external")throw new Error("Не удалось проверить отправку кода. Повторите попытку.");
    setDelivery(data.delivery);setStep(true);
   }
  }catch(error){setMessage(error instanceof Error?error.message:"Нет связи с сервером");}
  finally{setBusy(false);}
 }
 return <section className={styles.root} aria-label="Доступ по email"><h2>{login?"Войти по email":"Email для входа"}</h2>
  {!login && <p>{verified?`Подтверждён: ${verified}`:"Необязательно. Подтвердите адрес, чтобы открывать карту без Telegram."}</p>}
  {statusError && <><p role="status">Не удалось проверить подключение email. Повторите проверку.</p><button type="button" disabled={checking || busy} onClick={()=>void refresh()}>Повторить проверку email</button></>}
  {delivery==="test" && <p role="status">Тестовая почта Mailpit: письмо не доставляется во внешний почтовый ящик.</p>}
  {step && delivery!=="test" && <p>{login?"Запрос принят. Если письмо придёт, введите код. Вход доступен только по email, ранее подтверждённому для карты выбранного заведения.":"Введите код подтверждения из письма."} Код действует 5 минут.</p>}
  {message && <p role="status">{message}</p>}
  {(statusError || message || delivery==="test" || step) && <p>{login?"Нет письма? Повторите запрос через минуту, выберите другой способ входа или откройте карту на прежнем устройстве. Если доступа нет, обратитесь в заведение.":"Карта продолжит работать в браузере. Подключение email необязательно; повторите попытку позже."}</p>}
  <form onSubmit={submit}>
   {login && !company && <label>Заведение<input name="company" required readOnly={step || busy} autoCapitalize="none" /></label>}
   <label>Email<input type="email" value={email} onChange={event=>setEmail(event.target.value)} required readOnly={step || busy} autoComplete="email" /></label>
   {step && <label>Код из письма<input value={code} onChange={event=>setCode(event.target.value)} readOnly={busy} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}
   <button disabled={busy || checking}>{busy?"Подождите…":step?(login?"Открыть карту":"Подтвердить email"):"Получить код на email"}</button>
   {step && <button type="button" disabled={busy} onClick={()=>{setStep(false);setCode("");setMessage("");}}>Изменить адрес или запросить код снова</button>}
  </form>
 </section>;
}
