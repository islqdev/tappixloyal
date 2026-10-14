"use client";

import { useEffect, useState } from "react";
import { API_URL } from "@/lib/api";
import { csrfHeaders } from "@/lib/csrf";

export default function OpenTelegramCard() {
 const [token,setToken]=useState("");
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState("");
 useEffect(()=>{
   setToken(window.location.hash.slice(1));
   window.history.replaceState(null,"",window.location.pathname);
 },[]);
 async function open() {
   setBusy(true);setMessage("");
   try {
     const response=await fetch(`${API_URL}/customer/telegram/exchange`,{method:"POST",credentials:"include",headers:{...csrfHeaders("guest"),"Content-Type":"application/json"},body:JSON.stringify({token})});
     const result=await response.json();
     if(!response.ok || !result.success) throw new Error(result.error?.message || "Не удалось открыть карту");
     window.location.replace("/customer");
   } catch(error) {setMessage(error instanceof Error?error.message:"Нет связи с сервером");setBusy(false);}
 }
 return <main className="premium-auth"><form onSubmit={event=>{event.preventDefault();void open();}}>
   <h1>Открыть карту из Telegram?</h1>
   <p>Продолжайте, только если вы сами запросили эту ссылку в боте Tappix. Она заменит текущую сессию карты в этом браузере.</p>
   {message && <p role="alert">{message}</p>}
   <button disabled={!token || busy}>{busy?"Открываем…":"Открыть мою карту"}</button>
   {!token && <p>Откройте свежую ссылку из бота. Ссылка действует две минуты и используется один раз.</p>}
 </form></main>;
}
