import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MarketingHome } from "@/components/marketing-home";

const pages = {
  features: { title: "Возможности Tappix", description: "Программа лояльности, карта гостя, работа сотрудника и результаты для владельца." },
  pricing: { title: "Стоимость и запуск Tappix", description: "От 9 900 ₸ в месяц. Условия пилота и расчёт бюджета программы лояльности." },
  guests: { title: "Карта гостя Tappix", description: "Визиты, бонусы и награды в телефоне. Доступ к карте и восстановление." },
  help: { title: "Помощь Tappix", description: "Ответы на вопросы и памятки для запуска программы лояльности." },
};
type Section = keyof typeof pages;
function isSection(value: string): value is Section { return Object.hasOwn(pages, value); }
export function generateStaticParams() { return Object.keys(pages).map(section => ({ section })); }
export async function generateMetadata({ params }: { params: Promise<{ section: string }> }): Promise<Metadata> {
  const { section } = await params;
  return isSection(section) ? pages[section] : {};
}
export default async function PublicSection({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!isSection(section)) notFound();
  return <MarketingHome section={section} />;
}
