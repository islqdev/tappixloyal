"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Archive, Award, Check, ChevronRight, Gift, LoaderCircle, PackageOpen, Plus, Sparkles, Target, X } from "lucide-react";
import { api, apiPage, type Pagination } from "@/lib/api";

import { ResultNotice } from "./ui-system";
type Definition={id:string;name:string;description:string;rewardType:string;value:number;validityDays?:number;repeatable:boolean;cooldownDays:number;inventoryTotal?:number;inventoryIssued:number;inventoryRemaining?:number;confirmationMethod:string;active:boolean;activeRules:number};
type RuleScope="global"|"selected";
type RuleList={data:Rule[];definitionId?:string;pagination?:Pagination;loading:boolean;error:string};
type Rule={id:string;definitionId:string;rewardName:string;eventType:string;threshold:number;progressMode:string;priority:number;active:boolean};
const typeLabels:Record<string,string>={gift:"Подарок",discount:"Скидка",points:"Бонусы",service:"Услуга",custom:"Другое"};
const eventLabels:Record<string,string>={customer_registered:"После регистрации",visit_created:"Количество посещений",visit_milestone:"Серия посещений",points_balance:"Баланс бонусов",birthday:"День рождения",manual:"Только вручную"};
const modeLabels:Record<string,string>={lifetime:"Один раз",repeat:"Повторять",calendar_month:"Каждый месяц",calendar_year:"Каждый год"};

export function RewardBuilder(){
 const[definitions,setDefinitions]=useState<Definition[]>([]),[open,setOpen]=useState(false),[step,setStep]=useState<1|2>(1),[selected,setSelected]=useState(""),[notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false);
  const ok = (text: string) => setNotice({ text, ok: true });
  const fail = (cause: unknown, fallback: string) =>
    setNotice({ text: cause instanceof Error ? cause.message : fallback, ok: false });
 const[reward,setReward]=useState({name:"",description:"",rewardType:"gift",value:0,validityDays:30,repeatable:true,cooldownDays:0,inventoryLimited:false,inventoryTotal:100,confirmationMethod:"staff"});
 const[rule,setRule]=useState({eventType:"visit_created",threshold:5,progressMode:"repeat"});
 const[pagination,setPagination]=useState<Pagination>(),[pageError,setPageError]=useState(""),[loadingMore,setLoadingMore]=useState(false);
 const loadRequest=useRef<AbortController|null>(null);
 const loadGeneration=useRef(0);
 const[rulePages,setRulePages]=useState<Record<RuleScope,RuleList>>({global:{data:[],loading:false,error:""},selected:{data:[],loading:false,error:""}});
 const ruleRequests=useRef<Partial<Record<RuleScope,AbortController>>>({});
 const ruleGenerations=useRef({global:0,selected:0});
 function cancelRules(scope:RuleScope){
  ruleGenerations.current[scope]++;
  ruleRequests.current[scope]?.abort();
  delete ruleRequests.current[scope];
 }
 async function loadRules(scope:RuleScope,definitionId?:string,append=false){
  const cursor=append?rulePages[scope].pagination?.nextCursor:undefined;
  if(append&&(ruleRequests.current[scope]||!cursor))return;
  if(!append)cancelRules(scope);
  const generation=ruleGenerations.current[scope];
  const controller=new AbortController();
  ruleRequests.current[scope]=controller;
  setRulePages(current=>({...current,[scope]:{...current[scope],data:append?current[scope].data:[],definitionId,loading:true,error:"",pagination:append?current[scope].pagination:undefined}}));
  try{
   const params=new URLSearchParams();
   if(definitionId)params.set("definitionId",definitionId);
   if(cursor)params.set("cursor",cursor);
   const query=params.toString();
   const page=await apiPage<Rule[]>(`/reward-rules${query?`?${query}`:""}`,{signal:controller.signal});
   if(controller.signal.aborted||generation!==ruleGenerations.current[scope])return;
   // Older servers ignore definitionId and return the complete array.
   const data=definitionId?page.data.filter(item=>item.definitionId===definitionId):page.data;
   setRulePages(current=>({...current,[scope]:{data:append?[...current[scope].data,...data]:data,definitionId,pagination:page.meta?.pagination,loading:false,error:""}}));
  }catch(e){
   if(!controller.signal.aborted&&generation===ruleGenerations.current[scope])setRulePages(current=>({...current,[scope]:{...current[scope],loading:false,error:e instanceof Error?e.message:"Не удалось загрузить правила"}}));
  }finally{
   if(ruleRequests.current[scope]===controller)delete ruleRequests.current[scope];
  }
 }
 function ruleControls(scope:RuleScope){
  const page=rulePages[scope];
  const ready=scope==="global"||page.definitionId===selected;
  const loading=page.loading||!ready;
  const error=ready?page.error:"";
  return <>{error&&<p role="alert">{error}</p>}{(loading||error||(page.pagination?.hasMore&&page.pagination.nextCursor))&&<button type="button" disabled={loading} aria-busy={loading} onClick={()=>void loadRules(scope,scope==="selected"?selected:undefined,!!page.pagination?.nextCursor)}>{loading?(scope==="selected"?"Загружаем условия…":"Загружаем правила…"):error?(scope==="selected"?"Повторить загрузку условий":"Повторить загрузку правил"):(scope==="selected"?"Показать ещё условия":"Показать ещё правила")}</button>}</>;
 }
 async function load(append=false){
  if(append&&(loadRequest.current||!pagination?.nextCursor))return;
  if(!append){loadGeneration.current++;loadRequest.current?.abort();void loadRules("global")}
  const generation=loadGeneration.current;
  const controller=new AbortController();
  loadRequest.current=controller;
  if(append)setLoadingMore(true);else{setLoading(true);setLoadingMore(false)}
  setPageError("");
  try{
   const cursor=append?pagination?.nextCursor:undefined;
   const init={signal:controller.signal};
   const d=await apiPage<Definition[]>(`/reward-definitions${cursor?`?cursor=${encodeURIComponent(cursor)}`:""}`,init);
   if(controller.signal.aborted||generation!==loadGeneration.current)return;
   setDefinitions(current=>append?[...current,...d.data]:d.data);setPagination(d.meta?.pagination);
  }catch(e){
   if(!controller.signal.aborted&&generation===loadGeneration.current)setPageError(e instanceof Error?e.message:"Не удалось загрузить награды");
  }finally{
   if(loadRequest.current===controller){loadRequest.current=null;setLoading(false);setLoadingMore(false)}
  }
 }
 useEffect(()=>{
  void load();
  return()=>{loadGeneration.current++;loadRequest.current?.abort();loadRequest.current=null;cancelRules("global");cancelRules("selected")};
 },[]);
 useEffect(()=>{
  if(selected)void loadRules("selected",selected);
  return()=>cancelRules("selected");
 },[selected]);
 const rules=rulePages.global.data;
 const selectedRules=rulePages.selected;
 const selectedRulesReady=selectedRules.definitionId===selected;
 const active=definitions.filter(x=>x.active),issued=definitions.reduce((sum,x)=>sum+x.inventoryIssued,0),automated=rules.filter(x=>x.active&&x.eventType!=="manual").length;
 const selectedDefinition=useMemo(()=>definitions.find(x=>x.id===selected),[definitions,selected]);
 function reset(){setOpen(false);setStep(1);setSelected("");setReward({name:"",description:"",rewardType:"gift",value:0,validityDays:30,repeatable:true,cooldownDays:0,inventoryLimited:false,inventoryTotal:100,confirmationMethod:"staff"});setRule({eventType:"visit_created",threshold:5,progressMode:"repeat"})}
 async function create(e:FormEvent){e.preventDefault();setSaving(true);setNotice(null);try{const definition=await api<{id:string}>("/reward-definitions",{method:"POST",body:JSON.stringify({...reward,inventoryTotal:reward.inventoryLimited?reward.inventoryTotal:null,branchIds:[]})});if(rule.eventType!=="manual")await api("/reward-rules",{method:"POST",body:JSON.stringify({...rule,definitionId:definition.id,priority:100})});ok(`Награда «${reward.name}» создана`);reset();await load()}catch(e){fail(e, "Не удалось создать награду")}finally{setSaving(false)}}
 async function archive(item:Definition){if(!confirm(`Архивировать награду «${item.name}»? Уже выданные экземпляры останутся у клиентов.`))return;try{await api(`/reward-definitions/${item.id}`,{method:"DELETE"});ok("Награда перемещена в архив");setSelected("");await load()}catch(e){fail(e, "Не удалось архивировать")}}
 return <section className="reward-studio" aria-labelledby="reward-studio-title">
  <header className="reward-studio-head"><div><span className="eyebrow"><Sparkles/>REWARD ENGINE</span><h2 id="reward-studio-title">Награды, которые возвращают клиентов</h2><p>Создайте цель и выберите, когда клиент получит награду. Tappix сам считает прогресс.</p></div><button className="reward-create" onClick={()=>setOpen(true)}><Plus/>Создать награду</button></header>
  <ResultNotice notice={notice}/>
  <div className="reward-metrics"><article><Gift/><span><small>Активные среди загруженных</small><strong>{active.length}</strong></span></article><article><Target/><span><small>Автоматические среди загруженных правил</small><strong>{automated}</strong></span></article><article><Award/><span><small>Выдано по загруженным наградам</small><strong>{issued}</strong></span></article></div>
  <div className="reward-global-rules"><p>Загружено правил: {rules.length}</p>{ruleControls("global")}</div>
  <div className="reward-workspace"><div className="reward-catalog"><div className="reward-catalog-title"><div><h3>Каталог наград</h3><p>Нажмите на награду, чтобы увидеть механику</p></div><b>Загружено: {definitions.length}</b></div>{loading?<div className="reward-loading"><LoaderCircle/>Загружаем каталог…</div>:definitions.length===0&&!pagination?.hasMore&&!pageError?<div className="reward-empty"><PackageOpen/><h3>Создайте первую награду</h3><p>Например, подарок после пятого посещения.</p><button onClick={()=>setOpen(true)}><Plus/>Создать</button></div>:<div className="reward-list">{active.map(item=><button key={item.id} className={selected===item.id?"selected":""} onClick={()=>setSelected(item.id)}><span className={`reward-type type-${item.rewardType}`}><Gift/></span><div><strong>{item.name}</strong><small>{typeLabels[item.rewardType]||item.rewardType} · {item.activeRules?`${item.activeRules} правил`:"Ручная выдача"}</small></div><i>{item.inventoryTotal==null?"∞":item.inventoryRemaining}</i><ChevronRight/></button>)}</div>}
   {!loading&&!pageError&&active.length===0&&(definitions.length>0||pagination?.hasMore)&&<p>В загруженной части нет активных наград.</p>}
   {pageError&&<p role="alert">{pageError}</p>}
   {(loadingMore||pageError||(pagination?.hasMore&&pagination.nextCursor))&&<button type="button" disabled={loading||loadingMore} aria-busy={loadingMore} onClick={()=>void load(!!pagination?.nextCursor)}>{loadingMore?"Загрузка…":pageError?"Повторить загрузку каталога":"Показать ещё награды"}</button>}
   </div>
   <aside className="reward-inspector">{selectedDefinition?<><div className="reward-preview"><span><Gift/></span><small>{typeLabels[selectedDefinition.rewardType]}</small><h3>{selectedDefinition.name}</h3><p>{selectedDefinition.description||"Описание не указано"}</p></div><dl><div><dt>Срок действия</dt><dd>{selectedDefinition.validityDays?`${selectedDefinition.validityDays} дней`:"Без срока"}</dd></div><div><dt>Повторная выдача</dt><dd>{selectedDefinition.repeatable?`Да${selectedDefinition.cooldownDays?`, через ${selectedDefinition.cooldownDays} дн.`:""}`:"Нет"}</dd></div><div><dt>Остаток</dt><dd>{selectedDefinition.inventoryTotal==null?"Без ограничений":`${selectedDefinition.inventoryRemaining} из ${selectedDefinition.inventoryTotal}`}</dd></div><div><dt>Подтверждает</dt><dd>{selectedDefinition.confirmationMethod==="staff"?"Сотрудник":selectedDefinition.confirmationMethod}</dd></div></dl><div className="reward-rule-stack"><h4>Как получить</h4>{(selectedRulesReady?selectedRules.data:[]).map(x=><article key={x.id}><Target/><div><strong>{eventLabels[x.eventType]||x.eventType}</strong><small>{x.threshold>1?`Цель: ${x.threshold} · `:""}{modeLabels[x.progressMode]}</small></div><Check/></article>)}{ruleControls("selected")}{selectedRulesReady&&!selectedRules.loading&&!selectedRules.error&&!selectedRules.pagination?.hasMore&&selectedRules.data.length===0&&<p>Сотрудник выдаёт награду вручную.</p>}</div><button className="reward-archive" onClick={()=>archive(selectedDefinition)}><Archive/>Архивировать</button></>:<div className="reward-inspector-empty"><Award/><h3>Выберите награду</h3><p>Здесь появятся условия, срок действия и доступный остаток.</p></div>}</aside>
  </div>
  {open&&<div className="reward-modal-bg" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)reset()}}><form className="reward-modal" onSubmit={create} aria-labelledby="reward-modal-title"><header><div><small>ШАГ {step} ИЗ 2</small><h2 id="reward-modal-title">{step===1?"Что получит клиент?":"Когда выдать награду?"}</h2></div><button type="button" onClick={reset} aria-label="Закрыть"><X/></button></header><div className="reward-step-track"><i className={step>=1?"done":""}/><i className={step>=2?"done":""}/></div>{step===1?<div className="reward-form"><fieldset><legend>Тип награды</legend><div className="reward-type-grid">{Object.entries(typeLabels).map(([key,label])=><button type="button" className={reward.rewardType===key?"active":""} onClick={()=>setReward({...reward,rewardType:key})} key={key}><Gift/><span>{label}</span></button>)}</div></fieldset><label>Название награды<input value={reward.name} onChange={e=>setReward({...reward,name:e.target.value})} placeholder="Бесплатная консультация" required autoFocus/></label><label>Короткое описание<textarea value={reward.description} onChange={e=>setReward({...reward,description:e.target.value})} placeholder="Что входит и как воспользоваться" rows={3}/></label><div className="reward-form-row"><label>Действует, дней<input type="number" min="1" max="3650" value={reward.validityDays} onChange={e=>setReward({...reward,validityDays:Number(e.target.value)})}/></label><label>Подтверждение<select value={reward.confirmationMethod} onChange={e=>setReward({...reward,confirmationMethod:e.target.value})}><option value="staff">Сотрудником</option><option value="code">Одноразовым кодом</option><option value="qr">QR-кодом</option><option value="automatic">Автоматически</option></select></label></div><details><summary>Лимиты и повторная выдача <ChevronRight/></summary><div><label className="reward-toggle"><input type="checkbox" checked={reward.repeatable} onChange={e=>setReward({...reward,repeatable:e.target.checked})}/><span><strong>Можно получить повторно</strong><small>После завершения периода ожидания</small></span></label>{reward.repeatable&&<label>Пауза между выдачами, дней<input type="number" min="0" value={reward.cooldownDays} onChange={e=>setReward({...reward,cooldownDays:Number(e.target.value)})}/></label>}<label className="reward-toggle"><input type="checkbox" checked={reward.inventoryLimited} onChange={e=>setReward({...reward,inventoryLimited:e.target.checked})}/><span><strong>Ограничить количество</strong><small>Выдача остановится, когда награды закончатся</small></span></label>{reward.inventoryLimited&&<label>Доступно наград<input type="number" min="1" value={reward.inventoryTotal} onChange={e=>setReward({...reward,inventoryTotal:Number(e.target.value)})}/></label>}</div></details></div>:<div className="reward-form"><fieldset><legend>Событие</legend><div className="reward-event-list">{[["visit_created","Посещения","После заданного количества посещений"],["points_balance","Баланс бонусов","Когда клиент накопит нужную сумму"],["customer_registered","Регистрация","Сразу после вступления в программу"],["birthday","День рождения","Автоматически в день рождения"],["manual","Ручная выдача","Только по решению сотрудника"]].map(([key,title,help])=><button type="button" className={rule.eventType===key?"active":""} onClick={()=>setRule({...rule,eventType:key,threshold:["customer_registered","birthday","manual"].includes(key)?1:rule.threshold})} key={key}><span><Target/></span><div><strong>{title}</strong><small>{help}</small></div><Check/></button>)}</div></fieldset>{!["customer_registered","birthday","manual"].includes(rule.eventType)&&<label>Цель<input type="number" min="1" value={rule.threshold} onChange={e=>setRule({...rule,threshold:Number(e.target.value)})}/><small>{rule.eventType==="visit_created"?"Например: 5 посещений":"Минимальный баланс для получения"}</small></label>}{rule.eventType!=="manual"&&<label>Повторение<select value={rule.progressMode} onChange={e=>setRule({...rule,progressMode:e.target.value})}><option value="lifetime">Выдать один раз</option><option value="repeat">Повторять после каждой цели</option><option value="calendar_month">Сбрасывать каждый месяц</option><option value="calendar_year">Сбрасывать каждый год</option></select></label>}<div className="reward-summary"><Gift/><div><small>Сценарий</small><strong>{reward.name}</strong><p>{rule.eventType==="manual"?"Выдаётся сотрудником вручную":`${eventLabels[rule.eventType]}${rule.threshold>1?` · цель ${rule.threshold}`:""}`}</p></div></div></div>}<footer><button type="button" onClick={()=>step===1?reset():setStep(1)}>{step===1?"Отмена":"Назад"}</button>{step===1?<button type="button" className="primary" disabled={!reward.name.trim()} onClick={()=>setStep(2)}>Продолжить<ChevronRight/></button>:<button className="primary" disabled={saving}>{saving?<><LoaderCircle/>Создаём…</>:<><Check/>Создать награду</>}</button>}</footer></form></div>}
 </section>
}
