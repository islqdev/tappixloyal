import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CustomerEmailAccess } from "./customer-email-access";

afterEach(()=>vi.unstubAllGlobals());
test("labels Mailpit honestly and confirms email only after a code",async()=>{
 const fetch=vi.fn().mockResolvedValue({ok:true,json:async()=>({success:true,data:{email:"",delivery:"test"}})});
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
