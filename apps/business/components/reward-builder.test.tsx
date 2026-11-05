import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const mocks=vi.hoisted(()=>({api:vi.fn(),page:vi.fn()}));
vi.mock("@/lib/api",()=>({api:mocks.api,apiPage:mocks.page}));
import { RewardBuilder } from "./reward-builder";
beforeEach(()=>{
 mocks.api.mockReset();mocks.page.mockReset();
 mocks.api.mockImplementation(async(path:string)=>{if(path==="/reward-rules")return [];throw new Error(`Unmocked ${path}`)});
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
 mocks.api.mockImplementation(async(path:string,init?:RequestInit)=>{
  if(path==="/reward-rules")return reload?[]:[staleRule];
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
 expect(within(screen.getByText("Автоматические правила").parentElement!).getByText("0")).toBeVisible();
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
