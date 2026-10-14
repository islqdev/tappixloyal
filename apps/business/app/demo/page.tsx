import type { Metadata } from "next";
import { LoyaltyDemo } from "@/components/loyalty-demo";

export const metadata: Metadata = {
  title: "Демо программы лояльности | Tappix",
  description: "Попробуйте карту гостя и выдачу награды Tappix без регистрации и персональных данных.",
};

export default function DemoPage() {
  return <LoyaltyDemo />;
}
