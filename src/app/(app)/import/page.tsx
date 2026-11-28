import type { Metadata } from "next";
import { ImportScreen } from "@/components/screens/import";

export const metadata: Metadata = { title: "Import Statements" };

export default function Page() {
  return <ImportScreen />;
}
