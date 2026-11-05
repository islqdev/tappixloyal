import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { test, expect, vi, beforeEach, afterEach } from "vitest";

const api = vi.fn();
const page = vi.fn();
beforeEach(() => { api.mockReset(); page.mockReset(); });
afterEach(() => vi.unstubAllGlobals());
vi.mock("@/lib/api", () => ({ api: (path: string, init?:RequestInit) => api(path,init), apiPage: (path: string, init?:RequestInit) => page(path,init) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("./section-shell", () => ({ SectionShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("./use-confirm", () => ({ useConfirm: () => ({ ask: vi.fn(), dialog: null }) }));

import { CustomerDetailPage } from "./customer-detail-page";

test("shows one set of customer actions", async () => {
  api.mockImplementation((path: string) => {
    if (path === "/customers/customer-1") return Promise.resolve({
      id: "customer-1", firstName: "Мадина", lastName: "Тест", phone: "+77003333333",
      totalVisits: 2, totalPoints: 100, level: "basic", createdAt: "2026-09-24T00:00:00Z",
    });
    if (path === "/customers/customer-1/history") return Promise.resolve({ bonuses: [], visits: [] });
    return Promise.resolve([]);
  });

  page.mockResolvedValue({ data: [] });
  render(<CustomerDetailPage id="customer-1" />);

  expect(await screen.findByRole("button", { name: "Начислить бонусы" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Начислить бонусы" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Списать бонусы" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Архивировать" })).toHaveLength(1);
});

const customer = {id:"customer-1",firstName:"Мадина",lastName:"Тест",phone:"+77003333333",totalVisits:2,totalPoints:100,level:"basic",createdAt:"2026-09-24T00:00:00Z"};

test.each(["bonuses", "visits"])("pages %s independently and keeps full-history statistics through retry", async kind => {
 let fail = true;
 const next = {limit:25,hasMore:true,nextCursor:"next/history"};
 const history = {
  bonuses:[{id:"b1",operation:"credit",amount:1,balanceAfter:1,description:"Операция первая",createdAt:customer.createdAt}],
  visits:[{id:"v1",pointsAdded:1,branch:"Филиал первый",employee:"Сотрудник",createdAt:customer.createdAt}],
  pagination:{bonuses:next,visits:next},
  summary:{visitCount:105,lastVisitAt:customer.createdAt,averageIntervalDays:2},
 };
 api.mockImplementation(async(path:string)=>{
  const url=new URL(path,"https://test");
  if(url.pathname==="/customers/customer-1")return customer;
  if(url.pathname.endsWith("/history")){
   if(!url.searchParams.has("cursor"))return history;
   if(fail)throw new Error("История недоступна");
   return {bonuses:kind==="bonuses"?[{...history.bonuses[0],id:"b2",description:"Операция вторая"}]:[],visits:kind==="visits"?[{...history.visits[0],id:"v2",branch:"Филиал второй",createdAt:"2020-01-01T00:00:00Z"}]:[],pagination:{[kind]:{limit:25,hasMore:false}}};
  }
  if(path==="/branches"||path.endsWith("/risk"))return [];
  throw new Error(`Unmocked ${path}`);
 });
 page.mockResolvedValue({data:[]});
 render(<CustomerDetailPage id="customer-1"/>);
 await screen.findByText("Операция первая");
 expect(screen.getByText("раз в 2 дн.")).toBeVisible();
 expect(screen.getByText("По всем 105 посещениям")).toBeVisible();
 const label=kind==="visits"?"посещения":"операции";
 fireEvent.click(screen.getByRole("button",{name:`Показать ещё ${label}`}));
 await screen.findByText("История недоступна");
 expect(screen.getByText("Операция первая")).toBeVisible();
 expect(screen.getByText("Филиал первый")).toBeVisible();
 fail=false;
 fireEvent.click(screen.getByRole("button",{name:`Повторить загрузку ${kind==="visits"?"посещений":"операций"}`}));
 await screen.findByText(kind==="visits"?"Филиал второй":"Операция вторая");
 expect(screen.getByText("раз в 2 дн.")).toBeVisible();
 expect(screen.getByText("Операция первая")).toBeVisible();
 expect(screen.queryByRole("button",{name:`Показать ещё ${label}`})).toBeNull();
 expect(api.mock.calls.filter(([path])=>String(path).includes("cursor=")).map(([path])=>path)).toEqual([`/customers/customer-1/history?section=${kind}&cursor=next%2Fhistory`,`/customers/customer-1/history?section=${kind}&cursor=next%2Fhistory`]);
});

test("history failure preserves the customer profile and retries independently",async()=>{
 let fail=true;
 api.mockImplementation(async(path:string)=>{
  if(path==="/customers/customer-1")return customer;
  if(path.endsWith("/history")){if(fail)throw new Error("История недоступна");return{bonuses:[],visits:[],summary:{visitCount:2,lastVisitAt:customer.createdAt,averageIntervalDays:0}}}
  return [];
 });
 page.mockResolvedValue({data:[]});
 render(<CustomerDetailPage id="customer-1"/>);
 expect(await screen.findByDisplayValue(customer.firstName)).toBeVisible();
 expect(screen.getAllByText("История недоступна")).toHaveLength(2);
 expect(screen.queryByText("Ещё не посещал")).toBeNull();
 expect(screen.queryByText("Недостаточно данных")).toBeNull();
 fail=false;
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку посещений"}));
 expect(await screen.findByText("Интервал меньше дня")).toBeVisible();
 expect(screen.queryByText("История недоступна")).toBeNull();
});

test("retry after failed full history refresh replaces pages and summary instead of appending an obsolete cursor",async()=>{
 let attempts=0;
 api.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/customers/customer-1")return init?.method==="PATCH"?{updated:true}:customer;
  if(path.includes("/history")){
   attempts++;
   if(attempts===2)throw new Error("Не обновилось");
   return {bonuses:[{id:"b1",operation:"credit",amount:1,balanceAfter:1,description:attempts===1?"Старая запись":"Новая запись",createdAt:customer.createdAt}],visits:[],pagination:{bonuses:{limit:25,hasMore:true,nextCursor:"old-cursor"}},summary:{visitCount:attempts===1?105:106,lastVisitAt:customer.createdAt,averageIntervalDays:attempts===1?2:3}};
  }
  return [];
 });
 page.mockResolvedValue({data:[]});
 render(<CustomerDetailPage id="customer-1"/>);
 await screen.findByText("Старая запись");
 fireEvent.click(screen.getByRole("button",{name:"Сохранить"}));
 await screen.findAllByText("Не обновилось");
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку операций"}));
 await screen.findByText("Новая запись");
 expect(screen.queryByText("Старая запись")).toBeNull();
 expect(screen.getByText("По всем 106 посещениям")).toBeVisible();
 expect(screen.getByText("раз в 3 дн.")).toBeVisible();
 expect(api.mock.calls.filter(([path])=>String(path).includes("/history")).map(([path])=>path)).toEqual(Array(3).fill("/customers/customer-1/history"));
});

test.each(["bonuses","visits"])("switching customers cancels an old %s history page",async kind=>{
 let finish!:(data:unknown)=>void;
 let signal:AbortSignal|undefined;
 api.mockImplementation(async(path:string,init?:RequestInit)=>{
  const url=new URL(path,"https://test");
  const second=url.pathname.includes("customer-2");
  if(/\/customers\/customer-[12]$/.test(url.pathname))return {...customer,firstName:second?"Новый клиент":"Прежний клиент"};
  if(url.pathname.endsWith("/history")){
   if(url.searchParams.has("cursor")){signal=init?.signal??undefined;return new Promise(resolve=>{finish=resolve})}
   return {bonuses:[],visits:[],pagination:{[kind]:{limit:25,hasMore:true,nextCursor:second?"new":"old"}}};
  }
  return [];
 });
 page.mockResolvedValue({data:[]});
 const view=render(<CustomerDetailPage id="customer-1"/>);
 await screen.findByDisplayValue("Прежний клиент");
 fireEvent.click(screen.getByRole("button",{name:kind==="visits"?"Показать ещё посещения":"Показать ещё операции"}));
 view.rerender(<CustomerDetailPage id="customer-2"/>);
 await screen.findByDisplayValue("Новый клиент");
 expect(signal?.aborted).toBe(true);
 finish({bonuses:kind==="bonuses"?[{id:"stale",operation:"credit",amount:1,description:"Чужая история",createdAt:customer.createdAt}]:[],visits:kind==="visits"?[{id:"stale",branch:"Чужая история",createdAt:customer.createdAt}]:[]});
 await waitFor(()=>expect(screen.getByDisplayValue("Новый клиент")).toBeVisible());
 expect(screen.queryByText("Чужая история")).toBeNull();
});
test("appends rewards and timeline only on request, keeps rows on failure and retries the cursor", async () => {
 api.mockImplementation((path:string)=>{
  if(path==="/customers/customer-1")return Promise.resolve(customer);
  if(path.endsWith("/history"))return Promise.resolve({bonuses:[],visits:[]});
  if(path==="/branches"||path.endsWith("/risk"))return Promise.resolve([]);
  throw new Error(`Unmocked ${path}`);
 });
 let failed=true;
 page.mockImplementation(async(path:string)=>{
  const url=new URL(path,"https://test");
  const reward=url.pathname.endsWith("/rewards");
  if(!reward&&!url.pathname.endsWith("/timeline"))throw new Error(`Unmocked ${path}`);
  if(url.searchParams.has("cursor")&&failed)throw new Error("Страница недоступна");
  const n=url.searchParams.has("cursor")?2:1;
  return {data:[reward?{id:`r${n}`,name:`Подарок ${n}`,status:"available"}:{id:`e${n}`,type:`Событие ${n}`,occurredAt:customer.createdAt,properties:{}}],meta:{pagination:{limit:25,hasMore:n===1,nextCursor:n===1?"next/one":undefined}}};
 });
 render(<CustomerDetailPage id="customer-1"/>);
 await screen.findByText("Подарок 1");
 expect(page).toHaveBeenCalledTimes(2);
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё подарки"}));
 expect(await screen.findByText("Страница недоступна")).toBeVisible();
 expect(screen.getByText("Подарок 1")).toBeVisible();
 failed=false;
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку подарков"}));
 await screen.findByText("Подарок 2");
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё события"}));
 await screen.findByText("Событие 2");
 expect(screen.getByText("Событие 1")).toBeVisible();
 expect(page).toHaveBeenCalledWith("/customers/customer-1/rewards?cursor=next%2Fone",expect.objectContaining({signal:expect.any(AbortSignal)}));
 expect(screen.queryByRole("button",{name:"Показать ещё подарки"})).toBeNull();
});

test("apiPage preserves metadata and shares legacy/error/session behavior with api", async()=>{
 const {api:request,apiPage}=await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
 const meta={pagination:{limit:25,hasMore:true,nextCursor:"next"}};
 const response=(data:unknown)=>new Response(JSON.stringify(data));
 const fetch=vi.fn().mockResolvedValue(response({success:true,data:[1],meta}));
 vi.stubGlobal("fetch",fetch);
 await expect(apiPage("/rewards")).resolves.toEqual({data:[1],meta});
 fetch.mockResolvedValue(response({success:true,data:[1],meta}));
 await expect(request("/rewards")).resolves.toEqual([1]);
 fetch.mockResolvedValue(response({success:true,data:[]}));
 await expect(apiPage("/rewards")).resolves.toEqual({data:[]});
 fetch.mockRejectedValueOnce(new TypeError("offline"));
 await expect(apiPage("/rewards")).rejects.toThrow(/Нет связи/);
 fetch.mockResolvedValue(response({success:false,error:{message:"Ошибка страницы"}}));
 await expect(apiPage("/rewards")).rejects.toThrow("Ошибка страницы");
 fetch.mockResolvedValueOnce(new Response("{}",{status:401})).mockResolvedValueOnce(response({success:true})).mockResolvedValueOnce(response({success:true,data:[2],meta}));
 await expect(apiPage("/rewards")).resolves.toEqual({data:[2],meta});
 await waitFor(()=>expect(fetch.mock.calls.some(([url])=>String(url).includes("/auth/refresh"))).toBe(true));
});

test.each(["rewards","timeline"])("customer switch cancels stale %s continuation and clears the previous customer's rows",async(kind)=>{
 let finish!:(value:unknown)=>void;
 let oldSignal:AbortSignal|undefined;
 api.mockImplementation(async(path:string)=>{
  if(path==="/customers/customer-1"||path==="/customers/customer-2")return {...customer,id:path.split("/").pop(),firstName:path.endsWith("2")?"Новый клиент":"Прежний клиент"};
  if(path.endsWith("/history"))return {bonuses:[],visits:[]};
  if(path==="/branches"||path.endsWith("/risk"))return [];
  throw new Error(`Unmocked ${path}`);
 });
 page.mockImplementation(async(path:string,init?:RequestInit)=>{
  const url=new URL(path,"https://test");
  const reward=url.pathname.endsWith("/rewards");
  const label=url.pathname.includes("customer-2")?"Новая запись":"Прежняя запись";
  if(url.searchParams.has("cursor")){
   oldSignal=init?.signal??undefined;
   return new Promise(resolve=>{finish=resolve});
  }
  return {data:[reward?{id:label,name:label,status:"available"}:{id:label,type:label,occurredAt:customer.createdAt,properties:{}}],meta:{pagination:{limit:25,hasMore:true,nextCursor:"next"}}};
 });
 const view=render(<CustomerDetailPage id="customer-1"/>);
 await screen.findByDisplayValue("Прежний клиент");
 fireEvent.click(screen.getByRole("button",{name:kind==="rewards"?"Показать ещё подарки":"Показать ещё события"}));
 expect(screen.getByRole("button",{name:"Загрузка…"})).toBeDisabled();
 view.rerender(<CustomerDetailPage id="customer-2"/>);
 await screen.findByDisplayValue("Новый клиент");
 expect(oldSignal?.aborted).toBe(true);
 finish({data:[kind==="rewards"?{id:"stale",name:"Чужая запись",status:"available"}:{id:"stale",type:"Чужая запись",occurredAt:customer.createdAt,properties:{}}]});
 await waitFor(()=>expect(screen.getAllByText("Новая запись")).toHaveLength(2));
 expect(screen.queryByText("Прежняя запись")).toBeNull();
 expect(screen.queryByText("Чужая запись")).toBeNull();
});
