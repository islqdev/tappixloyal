import { notFound } from "next/navigation";
import { IntegrationsPage } from "@/components/extensions-pages";
import { POS_INTEGRATIONS_ENABLED } from "@/lib/pos-integrations";

export default function Page() {
  if (!POS_INTEGRATIONS_ENABLED) notFound();
  return <IntegrationsPage />;
}
