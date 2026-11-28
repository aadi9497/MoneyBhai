import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";
import { getModule } from "@/lib/navigation";

// Planned screen (see docs/BUILD_PLAN.md). Replace this file when the module is built.
const mod = getModule("notifications");

export const metadata: Metadata = { title: mod.title };

export default function Page() {
  return <ModulePlaceholder module={mod} />;
}
