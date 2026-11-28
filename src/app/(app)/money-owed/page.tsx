import type { Metadata } from "next";
import { MoneyOwedScreen } from "@/components/screens/money-owed";

export const metadata: Metadata = { title: "Money Owed" };

export default function Page() {
  return <MoneyOwedScreen />;
}
