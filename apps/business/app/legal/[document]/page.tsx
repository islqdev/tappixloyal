import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { legalDocuments } from "@/lib/legal-documents";
import { LegalDocument } from "@/components/legal-document";

export function generateStaticParams() {
  return Object.keys(legalDocuments).map(document => ({ document }));
}
export async function generateMetadata({ params }: { params: Promise<{ document: string }> }): Promise<Metadata> {
  const { document } = await params;
  return { title: Object.hasOwn(legalDocuments, document) ? `${legalDocuments[document].title} | Tappix` : "Документы Tappix", robots: { index: false, follow: true } };
}
export default async function Page({ params }: { params: Promise<{ document: string }> }) {
  const { document } = await params;
  if (!Object.hasOwn(legalDocuments, document)) notFound();
  return <LegalDocument document={document} />;
}
