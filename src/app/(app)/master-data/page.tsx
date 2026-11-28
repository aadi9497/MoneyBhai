import type { Metadata } from "next";
import { MasterDataScreen } from "@/components/screens/master-data";

export const metadata: Metadata = { title: "Master Data" };

export default function Page() {
  return <MasterDataScreen />;
}
