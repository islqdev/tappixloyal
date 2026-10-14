"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { marketingKazakh } from "./marketing-translations";

export type MarketingLocale = "ru" | "kk";
const LocaleContext = createContext<{ locale: MarketingLocale; setLocale: (locale: MarketingLocale) => void }>({ locale: "ru", setLocale: () => {} });

export function MarketingLocaleProvider({ children }: { children: ReactNode }) {
  const [locale, updateLocale] = useState<MarketingLocale>("ru");
  useEffect(() => {
    try { if (localStorage.getItem("tappix-marketing-locale") === "kk") updateLocale("kk"); } catch { /* Local preferences are optional. */ }
  }, []);
  function setLocale(value: MarketingLocale) {
    updateLocale(value);
    try { localStorage.setItem("tappix-marketing-locale", value); } catch { /* Keep the current choice in memory. */ }
  }
  return <LocaleContext.Provider value={{ locale, setLocale }}>{children}</LocaleContext.Provider>;
}

export function useMarketingLocale() {
  const context = useContext(LocaleContext);
  const t = (text: string) => context.locale === "kk" ? marketingKazakh[text] ?? text : text;
  return { ...context, t };
}
