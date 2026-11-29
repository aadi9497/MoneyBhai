import type { Metadata } from "next";
import { RulebookScreen } from "@/components/screens/rulebook";

export const metadata: Metadata = { title: "Rulebook" };

export default function Page() {
  return <RulebookScreen />;
}
