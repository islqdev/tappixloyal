import type { Metadata } from "next";
import { MarketingHome } from "@/components/marketing-home";

export const metadata: Metadata = {
  title: "Tappix — цифровая карта лояльности для бизнеса",
  description: "Карта гостя, работа сотрудника и обзор повторных визитов в одном продукте. Начните с пилота в одном заведении.",
};

export default function WelcomePage(){return <MarketingHome/>}
