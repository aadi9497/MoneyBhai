import type { Metadata } from "next";
import { MigrationScreen } from "@/components/screens/migration";

export const metadata: Metadata = { title: "Import existing finances" };

export default function Page() {
  return <MigrationScreen />;
}
