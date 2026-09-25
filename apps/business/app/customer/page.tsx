import { PremiumGuestWallet } from "@/components/premium-guest-wallet";
export const metadata = {
  title: "Моя карта — Tappix",
  manifest: "/customer/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Tappix", statusBarStyle: "default" as const },
};
export default function Page(){return <PremiumGuestWallet/>}
