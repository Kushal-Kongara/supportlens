import { Playground } from "@/components/playground/playground";
import { PolicyViewer } from "@/components/policy-viewer";
import { loadConversations } from "@/lib/conversations";
import { loadPolicies } from "@/lib/policies";
import { loadDemoResults } from "@/lib/demo-results";

/**
 * Server component: loads the synthetic conversations and policies (validated)
 * and hands them to the interactive playground. No evaluation runs on load.
 */
export default function Home() {
  const conversations = loadConversations();
  const policies = loadPolicies();

  return (
    <>
      <header className="border-b border-rule bg-surface">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4">
          <p className="text-base font-semibold">SupportLens</p>
          <p className="text-sm text-ink-muted">Evaluation playground</p>
          <a
            href="#policies"
            className="ml-auto text-sm font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            Company policies
          </a>
        </div>
      </header>

      <main className="mx-auto flex max-w-7xl flex-col gap-12 px-5 py-8">
        <div className="max-w-prose">
          <h1 className="text-2xl font-semibold tracking-tight">Evaluate a support conversation</h1>
          <p className="mt-2 text-ink-muted">
            An AI model reviews the agent&apos;s replies against company policy and the scoring rubric. Severity, the overall
            score and the verdict are calculated from its findings, not chosen by the AI.
          </p>
        </div>
        <Playground conversations={conversations} policies={policies} demoResults={loadDemoResults().byConversation} />
        <PolicyViewer policies={policies} />
      </main>
    </>
  );
}
