import type { Metadata } from "next";
import { ReconcileScreen } from "@/components/screens/reconcile";

export const metadata: Metadata = { title: "Monthly Reconciliation" };

export default function Page() {
  return <ReconcileScreen />;
}
