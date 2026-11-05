import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const mocks=vi.hoisted(()=>({api:vi.fn(),page:vi.fn(),rules:vi.fn()}));
vi.mock("@/lib/api",()=>({api:mocks.api,apiPage:(path:string,init?:RequestInit)=>path.split("?")[0]==="/reward-rules"?mocks.rules(path,init):mocks.page(path,init)}));
import { RewardBuilder } from "./reward-builder";
beforeEach(()=>{
 mocks.api.mockReset();mocks.page.mockReset();mocks.rules.mockReset();
 mocks.rules.mockImplementation(async(path:string)=>{if(path==="/reward-rules"||path==="/reward-rules?definitionId=r1")return {data:[]};throw new Error(`Unmocked ${path}`)});
 mocks.api.mockImplementation(async(path:string)=>{throw new Error(`Unmocked ${path}`)});
});
afterEach(()=>vi.restoreAllMocks());
const definition=(n:number)=>({id:`r${n}`,name:`Награда ${n}`,active:true,inventoryIssued:n,activeRules:0,rewardType:"gift"});
test("catalog appends on request, labels subset counts and keeps rows for retry",async()=>{
 let fail=true;
 let release!:()=>void;
 mocks.page.mockImplementation(async(path:string)=>{
  const url=new URL(path,"https://test");
  if(url.pathname!=="/reward-definitions")throw new Error(`Unmocked ${path}`);
  const next=url.searchParams.has("cursor");
  if(next && fail){await new Promise<void>(resolve=>{release=resolve});throw new Error("Ошибка каталога")}
  return {data:[definition(next?2:1)],meta:{pagination:{limit:25,hasMore:!next,nextCursor:next?undefined:"next/catalog"}}};
 });
 render(<RewardBuilder/>);
 await screen.findByText("Награда 1");
 expect(screen.getByText("Активные среди загруженных")).toBeVisible();
 expect(screen.getByText("Выдано по загруженным наградам")).toBeVisible();
 expect(screen.getByText("Загружено: 1")).toBeVisible();
 expect(mocks.page).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё награды"}));
 expect(screen.getByRole("button",{name:"Загрузка…"})).toBeDisabled();
 release();
 await screen.findByText("Ошибка каталога");
 expect(screen.getByText("Награда 1")).toBeVisible();
 fail=false;
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку каталога"}));
 await screen.findByText("Награда 2");
 expect(screen.getByText("Награда 1")).toBeVisible();
 expect(screen.getByText("Загружено: 2")).toBeVisible();
 expect(mocks.page).toHaveBeenLastCalledWith("/reward-definitions?cursor=next%2Fcatalog",expect.objectContaining({signal:expect.any(AbortSignal)}));
 expect(screen.queryByRole("button",{name:"Показать ещё награды"})).toBeNull();
});
test("legacy array payload without metadata renders as a terminal page",async()=>{
 mocks.page.mockResolvedValue({data:[definition(1)]});
 render(<RewardBuilder/>);
 await screen.findByText("Награда 1");
 expect(screen.queryByRole("button",{name:"Показать ещё награды"})).toBeNull();
});
test("initial catalog failure exposes retry",async()=>{
 mocks.page.mockRejectedValueOnce(new Error("Каталог недоступен")).mockResolvedValue({data:[definition(1)]});
 render(<RewardBuilder/>);
 await screen.findByText("Каталог недоступен");
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку каталога"}));
 await screen.findByText("Награда 1");
});

test("inactive first page with continuation does not claim the catalog is empty",async()=>{
 mocks.page.mockResolvedValue({data:[{...definition(1),active:false}],meta:{pagination:{limit:25,hasMore:true,nextCursor:"next"}}});
 render(<RewardBuilder/>);
 expect(await screen.findByRole("button",{name:"Показать ещё награды"})).toBeVisible();
 expect(screen.queryByText("Создайте первую награду")).toBeNull();
 expect(screen.getByText("В загруженной части нет активных наград.")).toBeVisible();
});

test("archive reload invalidates a pending append without restoring duplicate rows, rules or cursors",async()=>{
 vi.spyOn(window,"confirm").mockReturnValue(true);
 let finish!:(value:unknown)=>void;
 let appendSignal:AbortSignal|undefined;
 let reload=false;
 const staleRule={id:"rule",definitionId:"r1",active:true,eventType:"visit_created"};
 mocks.rules.mockImplementation(async(path:string)=>{if(path==="/reward-rules"||path==="/reward-rules?definitionId=r1")return {data:reload?[]:[staleRule]};throw new Error(`Unmocked ${path}`)});
 mocks.api.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/reward-definitions/r1"&&init?.method==="DELETE"){reload=true;return {}}
  throw new Error(`Unmocked ${path}`);
 });
 mocks.page.mockImplementation(async(path:string,init?:RequestInit)=>{
  const url=new URL(path,"https://test");
  if(url.pathname!=="/reward-definitions")throw new Error(`Unmocked ${path}`);
  if(url.searchParams.get("cursor")==="old"){
   appendSignal=init?.signal??undefined;
   return new Promise(resolve=>{finish=resolve});
  }
  if(url.searchParams.get("cursor")==="fresh")return {data:[definition(4)]};
  if(url.searchParams.has("cursor"))throw new Error(`Unmocked ${path}`);
  return {data:[definition(reload?3:1)],meta:{pagination:{limit:25,hasMore:true,nextCursor:reload?"fresh":"old"}}};
 });
 render(<RewardBuilder/>);
 fireEvent.click(await screen.findByRole("button",{name:/Награда 1/}));
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё награды"}));
 fireEvent.click(screen.getByRole("button",{name:"Архивировать"}));
 await screen.findByText("Награда 3");
 await act(async()=>finish({data:[definition(3)],meta:{pagination:{limit:25,hasMore:true,nextCursor:"stale"}}}));
 expect(screen.getByText("Загружено: 1")).toBeVisible();
 expect(screen.getAllByText("Награда 3")).toHaveLength(1);
 expect(within(screen.getByText("Автоматические среди загруженных правил").parentElement!).getByText("0")).toBeVisible();
 expect(within(screen.getByText("Выдано по загруженным наградам").parentElement!).getByText("3")).toBeVisible();
 expect(appendSignal?.aborted).toBe(true);
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё награды"}));
 await screen.findByText("Награда 4");
 expect(mocks.page).toHaveBeenLastCalledWith("/reward-definitions?cursor=fresh",expect.objectContaining({signal:expect.any(AbortSignal)}));
});
test("synchronous double click starts one append and unmount aborts it",async()=>{
 let finish!:(value:unknown)=>void;
 let signal:AbortSignal|undefined;
 mocks.page.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/reward-definitions")return {data:[definition(1)],meta:{pagination:{limit:25,hasMore:true,nextCursor:"next"}}};
  if(path==="/reward-definitions?cursor=next"){
   signal=init?.signal??undefined;
   return new Promise(resolve=>{finish=resolve});
  }
  throw new Error(`Unmocked ${path}`);
 });
 const view=render(<RewardBuilder/>);
 const more=await screen.findByRole("button",{name:"Показать ещё награды"});
 act(()=>{
  more.dispatchEvent(new MouseEvent("click",{bubbles:true}));
  more.dispatchEvent(new MouseEvent("click",{bubbles:true}));
 });
 expect(mocks.page).toHaveBeenCalledTimes(2);
 view.unmount();
 expect(signal?.aborted).toBe(true);
 await act(async()=>finish({data:[definition(2)]}));
});

const ruleItem=(n:number,definitionId="r2")=>({id:`rule-${n}`,definitionId,rewardName:"Награда",eventType:"visit_created",threshold:n,progressMode:"repeat",priority:100,active:true});
test("global and selected rules paginate independently, retry and never infer manual issuance from a partial global list",async()=>{
 mocks.page.mockResolvedValue({data:[{...definition(1),activeRules:1},{...definition(2),activeRules:2}]});
 let fail=true;
 mocks.rules.mockImplementation(async(path:string)=>{
  const url=new URL(path,"https://test");const selected=url.searchParams.get("definitionId");const next=url.searchParams.get("cursor");
  if(!selected){
   if(next&&next!=="global/next")throw new Error(`Unmocked ${path}`);
   return {data:[ruleItem(next?3:1,"r1")],meta:{pagination:{limit:25,hasMore:!next,nextCursor:next?undefined:"global/next"}}};
  }
  if(selected!=="r2"||(next&&next!=="selected/next"))throw new Error(`Unmocked ${path}`);
  if(next&&fail)throw new Error("Ошибка условий");
  return {data:[ruleItem(next?7:6)],meta:{pagination:{limit:25,hasMore:!next,nextCursor:next?undefined:"selected/next"}}};
 });
 render(<RewardBuilder/>);
 await screen.findByText("Награда 2");
 expect(mocks.rules).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole("button",{name:/Награда 2/}));
 expect(screen.queryByText("Сотрудник выдаёт награду вручную.")).toBeNull();
 expect(await screen.findByText(/Цель: 6/)).toBeVisible();
 expect(within(screen.getByText("Автоматические среди загруженных правил").parentElement!).getByText("1")).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё условия"}));
 expect(await screen.findByText("Ошибка условий")).toBeVisible();
 expect(screen.getByText(/Цель: 6/)).toBeVisible();
 fail=false;
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку условий"}));
 await screen.findByText(/Цель: 7/);
 expect(screen.getByText(/Цель: 6/)).toBeVisible();
 expect(screen.queryByRole("button",{name:"Показать ещё условия"})).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:"Показать ещё правила"}));
 await waitFor(()=>expect(within(screen.getByText("Автоматические среди загруженных правил").parentElement!).getByText("2")).toBeVisible());
 expect(screen.getByText(/Цель: 7/)).toBeVisible();
 expect(mocks.rules).toHaveBeenCalledWith("/reward-rules?definitionId=r2&cursor=selected%2Fnext",expect.anything());
 expect(mocks.rules).toHaveBeenCalledWith("/reward-rules?cursor=global%2Fnext",expect.anything());
});
test.each(["success","failure"])("late selected rule %s cannot overwrite another definition",async(outcome)=>{
 mocks.page.mockResolvedValue({data:[definition(1),definition(2)]});
 let finish!:(value:unknown)=>void;let reject!:(reason:Error)=>void;let oldSignal:AbortSignal|undefined;
 mocks.rules.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/reward-rules")return {data:[]};
  if(path==="/reward-rules?definitionId=r1"){
   oldSignal=init?.signal??undefined;return new Promise((resolve,fail)=>{finish=resolve;reject=fail});
  }
  if(path==="/reward-rules?definitionId=r2")return {data:[ruleItem(9)]};
  throw new Error(`Unmocked ${path}`);
 });
 render(<RewardBuilder/>);
 fireEvent.click(await screen.findByRole("button",{name:/Награда 1/}));
 expect(screen.queryByText("Сотрудник выдаёт награду вручную.")).toBeNull();
 fireEvent.click(screen.getByRole("button",{name:/Награда 2/}));
 await screen.findByText(/Цель: 9/);
 await act(async()=>{if(outcome==="success")finish({data:[ruleItem(8,"r1")]});else reject(new Error("Прежняя ошибка"))});
 expect(screen.getByText(/Цель: 9/)).toBeVisible();
 expect(screen.queryByText(/Цель: 8/)).toBeNull();
 expect(screen.queryByText("Прежняя ошибка")).toBeNull();
 expect(oldSignal?.aborted).toBe(true);
});
test("selected rule failure retries and only a confirmed terminal empty page implies manual issuance",async()=>{
 mocks.page.mockResolvedValue({data:[definition(1)]});
 let fail=true;
 mocks.rules.mockImplementation(async(path:string)=>{
  if(path==="/reward-rules")return {data:[]};
  if(path!=="/reward-rules?definitionId=r1")throw new Error(`Unmocked ${path}`);
  if(fail)throw new Error("Условия недоступны");
  return {data:[],meta:{pagination:{limit:25,hasMore:false}}};
 });
 render(<RewardBuilder/>);
 fireEvent.click(await screen.findByRole("button",{name:/Награда 1/}));
 await screen.findByText("Условия недоступны");
 expect(screen.queryByText("Сотрудник выдаёт награду вручную.")).toBeNull();
 fail=false;
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку условий"}));
 expect(await screen.findByText("Сотрудник выдаёт награду вручную.")).toBeVisible();
});

test.each(["success","failure"])("selected continuation %s is discarded after switching definitions",async(outcome)=>{
 mocks.page.mockResolvedValue({data:[definition(1),definition(2)]});
 let finish!:(value:unknown)=>void;let reject!:(reason:Error)=>void;let oldSignal:AbortSignal|undefined;
 mocks.rules.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/reward-rules")return {data:[]};
  if(path==="/reward-rules?definitionId=r1")return {data:[ruleItem(5,"r1")],meta:{pagination:{limit:25,hasMore:true,nextCursor:"selected/old"}}};
  if(path==="/reward-rules?definitionId=r1&cursor=selected%2Fold"){
   oldSignal=init?.signal??undefined;return new Promise((resolve,fail)=>{finish=resolve;reject=fail});
  }
  if(path==="/reward-rules?definitionId=r2")return {data:[ruleItem(9)]};
  throw new Error(`Unmocked ${path}`);
 });
 render(<RewardBuilder/>);
 fireEvent.click(await screen.findByRole("button",{name:/Награда 1/}));
 const more=await screen.findByRole("button",{name:"Показать ещё условия"});
 act(()=>{
  more.dispatchEvent(new MouseEvent("click",{bubbles:true}));
  more.dispatchEvent(new MouseEvent("click",{bubbles:true}));
 });
 expect(mocks.rules.mock.calls.filter(([path])=>String(path).includes("cursor="))).toHaveLength(1);
 fireEvent.click(screen.getByRole("button",{name:/Награда 2/}));
 await screen.findByText(/Цель: 9/);
 await act(async()=>{if(outcome==="success")finish({data:[ruleItem(8,"r1")]});else reject(new Error("Прежняя ошибка"))});
 expect(screen.getByText(/Цель: 9/)).toBeVisible();
 expect(screen.queryByText(/Цель: 5|Цель: 8|Прежняя ошибка/)).toBeNull();
 expect(oldSignal?.aborted).toBe(true);
});
test("global rule failure retries independently from the catalog",async()=>{
 mocks.page.mockResolvedValue({data:[definition(1)]});
 mocks.rules.mockRejectedValueOnce(new Error("Правила недоступны")).mockResolvedValue({data:[ruleItem(1,"r1")]});
 render(<RewardBuilder/>);
 expect(await screen.findByText("Награда 1")).toBeVisible();
 await screen.findByText("Правила недоступны");
 fireEvent.click(screen.getByRole("button",{name:"Повторить загрузку правил"}));
 await waitFor(()=>expect(screen.getByText("Загружено правил: 1")).toBeVisible());
 expect(mocks.page).toHaveBeenCalledTimes(1);
});
test("unmount cancels global and selected rule requests even if the server ignores abort",async()=>{
 mocks.page.mockResolvedValue({data:[definition(1)]});
 const requests:{signal?:AbortSignal|null;finish:(value:unknown)=>void}[]=[];
 mocks.rules.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path!=="/reward-rules"&&path!=="/reward-rules?definitionId=r1")throw new Error(`Unmocked ${path}`);
  return new Promise(resolve=>requests.push({signal:init?.signal,finish:resolve}));
 });
 const view=render(<RewardBuilder/>);
 fireEvent.click(await screen.findByRole("button",{name:/Награда 1/}));
 expect(requests).toHaveLength(2);
 view.unmount();
 expect(requests.every(request=>request.signal?.aborted)).toBe(true);
 await act(async()=>requests.forEach(request=>request.finish({data:[ruleItem(1,"r1")]})));
});
