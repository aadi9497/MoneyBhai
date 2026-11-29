import type { Metadata } from "next";
import { TransactionsScreen } from "@/components/screens/transactions";

export const metadata: Metadata = { title: "All Transactions" };

export default function Page() {
  return <TransactionsScreen />;
}
