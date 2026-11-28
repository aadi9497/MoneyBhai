import type { Metadata } from "next";
import { DashboardScreen } from "@/components/screens/dashboard";

export const metadata: Metadata = { title: "Dashboards" };

export default function Page() {
  return <DashboardScreen />;
}
