import { Playground } from "@/components/playground/playground";
import { loadConversations } from "@/lib/conversations";
import { loadDemoResults } from "@/lib/demo-results";
import { isLiveInferenceEnabled } from "@/lib/live-inference";
import { loadPolicies } from "@/lib/policies";

/**
 * Server component: loads the synthetic conversations, policies and saved
 * evaluations (all validated) for the interactive dashboard. No evaluation runs on load.
 */
export default function EvaluationsPage() {
  const demo = loadDemoResults();
  return (
    <Playground
      conversations={loadConversations()}
      policies={loadPolicies()}
      savedResults={demo.byConversation}
      savedAt={demo.generatedAt}
      liveEnabled={isLiveInferenceEnabled()}
    />
  );
}
