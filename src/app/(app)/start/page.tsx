import type { Metadata } from "next";
import { OnboardingScreen } from "@/components/screens/onboarding";

export const metadata: Metadata = { title: "Start My Finances" };

export default function Page() {
  return <OnboardingScreen />;
}
