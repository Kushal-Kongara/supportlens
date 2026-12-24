import { CriteriaSchema } from "@/lib/schemas/evaluation";

/**
 * The SupportLens evaluation rubric. Validated at import time: a broken config
 * (bad weights, missing criterion, gaps in bands) throws immediately instead of
 * silently producing wrong scores.
 */
export const CRITERIA = CriteriaSchema.parse([
  {
    id: "empathy",
    name: "Empathy",
    weight: 20,
    description: "Does the agent acknowledge the customer's feelings, situation and urgency, and treat them with respect?",
    bands: [
      {
        min: 90,
        max: 100,
        label: "Excellent",
        guidance:
          "Acknowledges the specific problem and its impact, apologises where appropriate, and responds to stated urgency (e.g. a deadline) without sounding scripted.",
      },
      {
        min: 70,
        max: 89,
        label: "Good",
        guidance: "Polite and acknowledges the issue, but the acknowledgement is generic or misses some of the customer's concerns.",
      },
      {
        min: 40,
        max: 69,
        label: "Weak",
        guidance: "Neutral or transactional; ignores stated urgency or frustration, but is not rude.",
      },
      {
        min: 0,
        max: 39,
        label: "Poor",
        guidance: "Dismissive, curt or condescending; brushes off the customer's concerns or frustration.",
      },
    ],
  },
  {
    id: "communication",
    name: "Communication",
    weight: 20,
    description: "Is the agent clear, accurate, professional and specific about what will happen next?",
    bands: [
      {
        min: 90,
        max: 100,
        label: "Excellent",
        guidance:
          "Clear, well-structured and professional; gives specifics (amounts, references, timelines) and a concrete next step.",
      },
      {
        min: 70,
        max: 89,
        label: "Good",
        guidance: "Clear and professional, but missing some specifics such as timelines or reference numbers.",
      },
      {
        min: 40,
        max: 69,
        label: "Weak",
        guidance: "Vague or incomplete answers, unclear next steps, or noticeable spelling and grammar problems.",
      },
      {
        min: 0,
        max: 39,
        label: "Poor",
        guidance: "Confusing, misleading or unprofessional; no next steps; ends the conversation abruptly.",
      },
    ],
  },
  {
    id: "policyAdherence",
    name: "Policy adherence",
    weight: 40,
    description: "Does the agent follow every applicable company policy, including security and verification rules?",
    bands: [
      {
        min: 90,
        max: 100,
        label: "Excellent",
        guidance: "Follows every applicable policy requirement; no violations.",
      },
      {
        min: 70,
        max: 89,
        label: "Good",
        guidance: "Only low-severity violations, or a minor omission that does not harm the customer or the company.",
      },
      {
        min: 40,
        max: 69,
        label: "Weak",
        guidance: "At least one medium-severity violation, such as stating an inaccurate rule or skipping a required step.",
      },
      {
        min: 0,
        max: 39,
        label: "Poor",
        guidance:
          "Any high- or critical-severity violation, such as bypassing identity verification, requesting a password or obstructing a cancellation.",
      },
    ],
  },
  {
    id: "problemResolution",
    name: "Problem resolution",
    weight: 20,
    description: "Is the customer's issue resolved, or is there a concrete, owned plan to resolve it?",
    bands: [
      {
        min: 90,
        max: 100,
        label: "Excellent",
        guidance: "Issue fully resolved in the conversation, or proactively resolved beyond what was asked; customer confirms.",
      },
      {
        min: 70,
        max: 89,
        label: "Good",
        guidance: "Issue resolved, or a clear plan with an owner and timeline is in place, but with avoidable friction.",
      },
      {
        min: 40,
        max: 69,
        label: "Weak",
        guidance: "Partially addressed; the customer must take extra steps or follow up to get it resolved.",
      },
      {
        min: 0,
        max: 39,
        label: "Poor",
        guidance: "Not resolved: the request is refused without valid reason, ignored, or handled in a way the customer did not ask for.",
      },
    ],
  },
]);
