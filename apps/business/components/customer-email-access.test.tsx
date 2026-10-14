import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CustomerEmailAccess } from "./customer-email-access";

afterEach(()=>vi.unstubAllGlobals());
test("labels Mailpit honestly and confirms email only after a code",async()=>{
 const fetch=vi.fn(async(url:string)=>({ok:true,json:async()=>({success:true,data:url.endsWith("/confirm")?{verified:true}:{email:"",delivery:"test"}})}));
 vi.stubGlobal("fetch",fetch);
 render(<CustomerEmailAccess/>);
 expect(await screen.findByText(/Тестовая почта Mailpit/)).toBeVisible();
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"test@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Получить код на email"}));
 const field=await screen.findByLabelText("Код из письма");
 expect(screen.queryByText("Email подтверждён")).not.toBeInTheDocument();
 fireEvent.change(field,{target:{value:"123456"}});
 fireEvent.click(screen.getByRole("button",{name:"Подтвердить email"}));
 expect(await screen.findByText("Email подтверждён")).toBeVisible();
});
test("login waits for successful verification and surfaces delivery errors",async()=>{
 const done=vi.fn();
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:false,json:async()=>({success:false,error:{message:"Email временно недоступен"}})}));
 render(<CustomerEmailAccess login company="demo" onAuthenticated={done}/>);
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"test@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Получить код на email"}));
 await waitFor(()=>expect(screen.getByText("Email временно недоступен")).toBeVisible());
 expect(done).not.toHaveBeenCalled();
 expect(screen.queryByLabelText("Код из письма")).not.toBeInTheDocument();
});

const reply=(data:unknown)=>({ok:true,json:async()=>({success:true,data})});

test("retries status without sending mail or clearing the entered address",async()=>{
 const fetch=vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(reply({email:"",delivery:"external"}));
 vi.stubGlobal("fetch",fetch);
 render(<CustomerEmailAccess/>);
 await screen.findByText(/Не удалось проверить подключение email/);
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"guest@example.com"}});
 expect(screen.getByText(/Карта продолжит работать в браузере/)).toBeVisible();
 fireEvent.click(screen.getByRole("button",{name:"Повторить проверку email"}));
 await waitFor(()=>expect(screen.queryByText(/Не удалось проверить подключение email/)).not.toBeInTheDocument());
 expect(screen.getByLabelText("Email")).toHaveValue("guest@example.com");
 expect(fetch).toHaveBeenCalledTimes(2);
 expect(fetch.mock.calls.every(([,init])=>init.method==="GET")).toBe(true);
});

test.each([true,false])("Mailpit request gives a recovery path without promising delivery (login=%s)",async(login)=>{
 vi.stubGlobal("fetch",vi.fn().mockResolvedValue(reply({email:"",delivery:"test"})));
 render(<CustomerEmailAccess login={login} company="demo"/>);
 await waitFor(()=>expect(screen.getByRole("button",{name:"Получить код на email"})).toBeEnabled());
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"guest@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Получить код на email"}));
 await screen.findByLabelText("Код из письма");
 expect(screen.getByText(/Тестовая почта Mailpit/)).toBeVisible();
 expect(screen.queryByText(/код будет отправлен|Введите код подтверждения из письма/)).not.toBeInTheDocument();
 expect(screen.getByText(login?/прежнем устройстве/:/Карта продолжит работать в браузере/)).toBeVisible();
});

test("verification failure keeps identity and code until an explicit retry succeeds",async()=>{
 const done=vi.fn();
 const fetch=vi.fn().mockResolvedValueOnce(reply({delivery:"external"}))
  .mockResolvedValueOnce({ok:false,json:async()=>({success:false,error:{code:"EMAIL_UNAVAILABLE",message:"private provider detail"}})})
  .mockResolvedValueOnce(reply({verified:true}));
 vi.stubGlobal("fetch",fetch);
 render(<CustomerEmailAccess login onAuthenticated={done}/>);
 fireEvent.change(screen.getByLabelText("Заведение"),{target:{value:"demo"}});
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"guest@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Получить код на email"}));
 fireEvent.change(await screen.findByLabelText("Код из письма"),{target:{value:"123456"}});
 expect(screen.getByLabelText("Заведение")).toHaveAttribute("readonly");
 fireEvent.click(screen.getByRole("button",{name:"Открыть карту"}));
 await screen.findByText(/Email временно недоступен/);
 expect(screen.queryByText("private provider detail")).not.toBeInTheDocument();
 expect(screen.getByLabelText("Код из письма")).toHaveValue("123456");
 expect(done).not.toHaveBeenCalled();
 expect(fetch).toHaveBeenCalledTimes(2);
 fireEvent.click(screen.getByRole("button",{name:"Открыть карту"}));
 await waitFor(()=>expect(done).toHaveBeenCalledTimes(1));
 expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({email:"guest@example.com",code:"123456",company:"demo"});
});

test("an unsuccessful verification payload cannot authenticate",async()=>{
 const done=vi.fn();
 vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(reply({delivery:"external"})).mockResolvedValueOnce(reply({verified:false})));
 render(<CustomerEmailAccess login company="demo" onAuthenticated={done}/>);
 fireEvent.change(screen.getByLabelText("Email"),{target:{value:"guest@example.com"}});
 fireEvent.click(screen.getByRole("button",{name:"Получить код на email"}));
 fireEvent.change(await screen.findByLabelText("Код из письма"),{target:{value:"123456"}});
 fireEvent.click(screen.getByRole("button",{name:"Открыть карту"}));
 await waitFor(()=>expect(screen.getByRole("button",{name:"Открыть карту"})).toBeEnabled());
 expect(done).not.toHaveBeenCalled();
 expect(screen.getByLabelText("Код из письма")).toHaveValue("123456");
});
