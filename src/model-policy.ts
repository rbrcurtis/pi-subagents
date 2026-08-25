/** Runtime policy hook for selecting a subagent model at the spawn boundary. */

import type { Api, Model } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveModel } from "./model-resolver.js";

export const SUBAGENT_MODEL_POLICY_CHANNEL = "subagents:model-policy";

export interface SubagentModelPolicyRequest {
  agentType: string;
  requestedModel?: string;
  parentProvider: string;
  parentModel: string;
  decision?: SubagentModelPolicyDecision;
}

export type SubagentModelPolicyDecision =
  | { model: string; source: string }
  | { error: string };

/** Why selectSpawnModel chose its effective model. */
export type SpawnModelSource = "explicit" | "policy" | "fallback" | "parent";

export interface SpawnModelSelection {
  model: Model<Api>;
  source: SpawnModelSource;
}

function isDecision(value: unknown): value is SubagentModelPolicyDecision {
  if (!value || typeof value !== "object") return false;
  const decision = value as Record<string, unknown>;
  const hasModel = typeof decision.model === "string" && decision.model.length > 0;
  const hasSource = typeof decision.source === "string" && decision.source.length > 0;
  const hasError = typeof decision.error === "string" && decision.error.length > 0;
  return (hasModel && hasSource && !hasError) || (hasError && !hasModel && !hasSource);
}

function assertParentProvider(model: Model<Api>, parent: Model<Api>): void {
  if (model.provider !== parent.provider) {
    throw new Error(
      `Subagent model provider "${model.provider}" does not match parent provider "${parent.provider}"`,
    );
  }
}

export function selectSpawnModel(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  agentType: string,
  requestedModel?: string,
  fallbackModel?: Model<Api>,
): SpawnModelSelection {
  const parent = ctx.model;
  if (!parent) throw new Error("Cannot select a subagent model without a parent model");

  // Hand the raw request to the policy channel first. An explicit model is
  // passed through unresolved so the policy (not built-in fuzzy resolution)
  // decides what an unqualified or foreign name means. An agent-type model
  // pin that crosses providers is likewise left to the policy — a host can
  // map the agent type to an allowed model instead of failing the spawn.
  const request: SubagentModelPolicyRequest = {
    agentType,
    parentProvider: parent.provider,
    parentModel: `${parent.provider}/${parent.id}`,
  };
  if (requestedModel) request.requestedModel = requestedModel;

  pi.events.emit(SUBAGENT_MODEL_POLICY_CHANNEL, request);

  if (request.decision) {
    if (!isDecision(request.decision)) throw new Error("Invalid subagent policy decision");
    if ("error" in request.decision) throw new Error(request.decision.error);

    const slash = request.decision.model.indexOf("/");
    if (slash <= 0) throw new Error(`Invalid subagent policy model: "${request.decision.model}"`);
    const provider = request.decision.model.slice(0, slash);
    const modelId = request.decision.model.slice(slash + 1);
    if (!modelId) throw new Error(`Invalid subagent policy model: "${request.decision.model}"`);
    const model = ctx.modelRegistry.find(provider, modelId);
    if (!model) throw new Error(`Subagent policy model not found: "${request.decision.model}"`);
    const selected = model as Model<Api>;
    assertParentProvider(selected, parent);
    return { model: selected, source: requestedModel ? "explicit" : "policy" };
  }

  // No policy decision: fall back to built-in resolution.
  let explicit: Model<Api> | undefined;
  if (requestedModel) {
    const slash = requestedModel.indexOf("/");
    if (slash > 0) {
      const provider = requestedModel.slice(0, slash);
      const modelId = requestedModel.slice(slash + 1);
      const model = ctx.modelRegistry.find(provider, modelId);
      if (!model) throw new Error(`Model not found: "${requestedModel}"`);
      explicit = model as Model<Api>;
    } else {
      const resolved = resolveModel(requestedModel, ctx.modelRegistry);
      if (typeof resolved === "string") throw new Error(resolved);
      explicit = resolved as Model<Api>;
    }
    assertParentProvider(explicit, parent);
  }

  if (!explicit && fallbackModel) assertParentProvider(fallbackModel, parent);
  const model = explicit ?? fallbackModel ?? parent;
  const source: SpawnModelSource = explicit ? "explicit" : fallbackModel ? "fallback" : "parent";
  return { model, source };
}
