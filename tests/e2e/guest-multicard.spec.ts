import { expect,test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("two cards keep QR, balance, history and connection settings separate",async({page,baseURL},testInfo)=>{
 if (!process.env.CI) expect(new URL(baseURL!).port).not.toBe("8088");
 const a="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",b="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
 let listFails=true;const settings:string[]=[];
 await page.route("**/api/v1/**",async route=>{
  const path=new URL(route.request().url()).pathname.split("/").pop()!;
  const selected=route.request().headers()["x-tappix-card"];
  if(path==="cards"){
   expect(selected).toBeUndefined();
   if(listFails)return route.fulfill({status:503,json:{success:false}});
   return route.fulfill({json:{success:true,data:{verified:true,cards:[{id:a,company:"Кофейня Лист",slug:"list",points:100,visits:4},{id:b,company:"Пекарня Тесто",slug:"testo",points:250,visits:2}]}}});
  }
  expect([undefined,a,b]).toContain(selected);const second=selected===b;
  if(path==="email"||path==="telegram")settings.push(selected||a);
  const data:Record<string,unknown>={
   me:{id:second?b:a,firstName:"Мадина",company:second?"Пекарня Тесто":"Кофейня Лист",companySlug:second?"testo":"list",points:second?250:100,portal:{primaryColor:"#6352ee"}},
   wallet:{customerCode:second?"654321":"123456",bonusValue:second?250:100,loyalty:{mode:"points",progress:0,target:0,remaining:0,eligible:false,rewardTitle:""},level:{current:"Гость",next:"",remaining:0,progress:0,nextMin:0},nextReward:{title:"",target:0,remaining:0}},
   history:[{operation:"credit",amount:second?250:100,balanceAfter:second?250:100,description:second?"Покупка в пекарне":"Покупка в кофейне",createdAt:"2026-10-01T09:00:00Z"}],
   rewards:[],email:{email:second?"b@example.test":"a@example.test",delivery:"test"},telegram:{configured:true,linked:false,subscribed:false},
  };
  expect(Object.hasOwn(data,path)).toBe(true);await route.fulfill({json:{success:true,data:data[path]}});
 });
 await page.goto("/customer");
 await page.getByRole("button",{name:"Мои карты",exact:true}).click();
 const dialog=page.getByRole("dialog",{name:"Мои карты"});
 await expect(dialog).toContainText("Не удалось загрузить карты");
 listFails=false;await dialog.getByRole("button",{name:"Повторить"}).click();
 await expect(dialog.getByRole("link")).toHaveCount(2);
 expect(await new AxeBuilder({page}).include('[role="dialog"]').withTags(["wcag2a","wcag2aa"]).analyze().then(r=>r.violations)).toEqual([]);
 await page.screenshot({path:testInfo.outputPath("cards-light.png")});
 await dialog.getByRole("link",{name:/Пекарня Тесто/}).click();
 await expect(page.getByRole("heading",{level:1})).toHaveText("250 ₸");
 await page.getByRole("button",{name:"Показать QR",exact:true}).click();await expect(page.getByRole("dialog")).toContainText("654 321");await page.keyboard.press("Escape");
 await page.getByRole("button",{name:"История",exact:true}).click();await expect(page.getByText("Покупка в пекарне")).toBeVisible();await expect(page.getByText("Покупка в кофейне")).toHaveCount(0);
 await page.getByRole("button",{name:"Настройки карты"}).click();await expect(page.getByRole("region",{name:"Доступ по email"})).toContainText("b@example.test");expect(settings.every(id=>id===b)).toBe(true);
 await page.getByRole("button",{name:"Включить тёмную тему"}).click();await page.getByRole("button",{name:"Мои карты",exact:true}).click();await expect(dialog.getByRole("link")).toHaveCount(2);
 await page.locator(".customer-app").evaluate(async el=>{await Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})));});
 expect(await new AxeBuilder({page}).include('[role="dialog"]').withTags(["wcag2a","wcag2aa"]).analyze().then(r=>r.violations)).toEqual([]);
 await page.screenshot({path:testInfo.outputPath("cards-dark.png")});
 await dialog.getByRole("link",{name:/Кофейня Лист/}).click();await expect(page.getByRole("heading",{level:1})).toHaveText("100 ₸");
 await page.getByRole("button",{name:"Показать QR",exact:true}).click();await expect(page.getByRole("dialog")).toContainText("123 456");
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});
