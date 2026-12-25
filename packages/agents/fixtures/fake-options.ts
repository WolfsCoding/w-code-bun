// What Claude Code 2.1.355 answers about its models, its Fast mode and its Ultracode, and the
// model cache of Codex 0.179.0, cut down to what the app reads.
type Frame = { request_id: string; request: { subtype: string; settings?: Record<string, unknown> } };
const levels = ["low", "medium", "high", "xhigh", "max"];
const model = (value: string, id: string, name: string, more: object = {}) => ({
  value,
  resolvedModel: id,
  displayName: name,
  supportsEffort: true,
  supportedEffortLevels: levels,
  ...more,
});
export const claudeOptionModels = [
  model("default", "claude-opus-5-6", "Default (recommended)", { description: "Opus 5.6 · For all" }),
  model("opus", "claude-opus-5-6", "Opus 5.6"),
  model("fable", "claude-fable-5-2", "Fable 5.2", { supportsFastMode: true }),
  model("claude-opus-4-6", "claude-opus-4-6", "Opus 4.6", { supportedEffortLevels: ["low", "high"] }),
];

/**
 * Answers a control request as the real CLI does, and returns the settings it was given.
 * An account without Fast mode sets `FAKE_NO_FAST`, one without workflows `FAKE_NO_WORKFLOWS`.
 */
export function answerControl(frame: Frame, settings: Record<string, unknown>) {
  const { subtype } = frame.request;
  let response = {};
  if (subtype === "apply_flag_settings") Object.assign(settings, frame.request.settings);
  if (subtype === "get_settings")
    response = { applied: { ultracodeAvailable: !process.env.FAKE_NO_WORKFLOWS } };
  if (subtype === "initialize") {
    const reason = !settings.fastMode
      ? "sdk_opt_in_required"
      : process.env.FAKE_NO_FAST && "extra_usage_disabled";
    response = {
      models: claudeOptionModels,
      fast_mode_state: "off",
      ...(reason ? { fast_mode_disabled_reason: reason } : {}),
    };
  }
  console.log(
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: frame.request_id, response },
    }),
  );
}

const tier = { id: "priority", name: "Fast", description: "2x speed, increased usage" };
const codexModel = (slug: string, display_name: string, more: object) => ({
  slug,
  display_name,
  visibility: "list",
  default_reasoning_level: "medium",
  supported_reasoning_levels: ["low", "medium", "high"].map((effort) => ({ effort, description: "" })),
  ...more,
});
export const codexCache = {
  models: [
    codexModel("gpt-6.3-astra", "GPT-6.3-Astra", {
      additional_speed_tiers: ["fast"],
      service_tiers: [tier, { id: "ultrafast", name: "Ultrafast", description: "Even faster" }],
    }),
    codexModel("gpt-6-luna", "GPT-6-Luna", { additional_speed_tiers: [], service_tiers: [] }),
  ],
};
