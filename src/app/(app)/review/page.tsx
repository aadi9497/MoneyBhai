import type { Metadata } from "next";
import { ReviewScreen } from "@/components/screens/review";

export const metadata: Metadata = { title: "Review Centre" };

export default function Page() {
  return <ReviewScreen />;
}
