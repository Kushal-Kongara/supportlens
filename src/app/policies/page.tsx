import type { Metadata } from "next";
import { PolicyViewer } from "@/components/policy-viewer";
import { loadPolicies } from "@/lib/policies";

export const metadata: Metadata = { title: "Policies" };

export default function PoliciesPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-10">
      <PolicyViewer policies={loadPolicies()} />
    </main>
  );
}
