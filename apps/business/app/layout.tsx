import type { Metadata } from "next";
import { connection } from "next/server";
import "../styles/global";

export const metadata: Metadata = { title: "Tappix — бизнес-панель", description: "Управление клиентами и программой лояльности" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Per-request CSP nonces must also be applied to Next's inline bootstrap scripts.
  await connection();
  return <html lang="ru"><body>{children}</body></html>;
}
