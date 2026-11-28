import type { Metadata } from "next";
import { ApproveScreen } from "@/components/screens/approve";

export const metadata: Metadata = { title: "Monthly approval" };

export default function Page() {
  return <ApproveScreen />;
}
