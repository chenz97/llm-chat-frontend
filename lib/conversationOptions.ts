import type {
  AssistantPreset,
  Conversation,
  ConversationOptions,
  ModelParameters,
  ReasoningEffort,
  RequestApi,
} from '../types/index.ts';

export const REASONING_EFFORT_OPTIONS: ReadonlyArray<{ value: ReasoningEffort; label: string }> = [
  { value: 'none', label: 'none' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' },
  { value: 'max', label: 'max' },
];

const REASONING_EFFORT_VALUES = new Set<unknown>(
  REASONING_EFFORT_OPTIONS.map((option) => option.value)
);

function parseParameterValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;

  const trimmed = value.trim();
  if (!trimmed) return value;

  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

export function normalizeReasoningEffort(value: unknown): ReasoningEffort | undefined {
  const parsed = parseParameterValue(typeof value === 'string' ? value.trim() : value);
  return REASONING_EFFORT_VALUES.has(parsed) ? parsed as ReasoningEffort : undefined;
}

function hasOwnParameter(parameters: ModelParameters | undefined, key: string): boolean {
  return !!parameters && Object.prototype.hasOwnProperty.call(parameters, key);
}

export function getPresetReasoningEffort(parameters?: ModelParameters): ReasoningEffort {
  if (hasOwnParameter(parameters, 'reasoning_effort')) {
    return normalizeReasoningEffort(parameters?.reasoning_effort) ?? 'none';
  }

  if (hasOwnParameter(parameters, 'verbosity')) {
    return normalizeReasoningEffort(parameters?.verbosity) ?? 'none';
  }

  return 'none';
}

export function resolveReasoningEffort(
  conversation: Pick<Conversation, 'reasoningEffort'> | null | undefined,
  preset?: AssistantPreset | null
): ReasoningEffort {
  return normalizeReasoningEffort(conversation?.reasoningEffort)
    ?? getPresetReasoningEffort(preset?.parameters);
}

export function getReasoningParameterKey(
  parameters?: ModelParameters
): 'reasoning_effort' | 'verbosity' {
  if (hasOwnParameter(parameters, 'reasoning_effort')) {
    return 'reasoning_effort';
  }
  if (hasOwnParameter(parameters, 'verbosity')) {
    return 'verbosity';
  }
  return 'reasoning_effort';
}

export function applyReasoningEffort(
  parameters: ModelParameters | undefined,
  effort?: ReasoningEffort
): ModelParameters {
  const next = { ...(parameters ?? {}) };
  const parameterKey = getReasoningParameterKey(parameters);
  const resolvedEffort = effort ?? normalizeReasoningEffort(next[parameterKey]);

  if (resolvedEffort === 'none') {
    delete next.reasoning_effort;
    delete next.verbosity;
  } else if (resolvedEffort !== undefined) {
    next[parameterKey] = resolvedEffort;
  }

  return next;
}

export function normalizeRequestParameters(
  requestApi: RequestApi,
  parameters?: ModelParameters,
  options: ConversationOptions = {}
): ModelParameters {
  const effortOverride = options.reasoningEffort;
  const normalized = Object.fromEntries(
    Object.entries(applyReasoningEffort(parameters, effortOverride))
      .map(([key, value]) => [key, parseParameterValue(value)])
  );

  if (effortOverride !== undefined) {
    const thinkingEnabled = effortOverride !== 'none';
    if (typeof normalized.enable_thinking === 'boolean') {
      normalized.enable_thinking = thinkingEnabled;
    }
    if (
      typeof normalized.reasoning === 'object'
      && normalized.reasoning !== null
      && !Array.isArray(normalized.reasoning)
    ) {
      const reasoning = { ...normalized.reasoning as Record<string, unknown> };
      if (typeof reasoning.enabled === 'boolean') reasoning.enabled = thinkingEnabled;
      if (!thinkingEnabled) delete reasoning.effort;
      if (Object.keys(reasoning).length === 0) {
        delete normalized.reasoning;
      } else {
        normalized.reasoning = reasoning;
      }
    }
  }

  if (requestApi !== 'responses') return normalized;

  if (options.webSearchEnabled === false && Array.isArray(normalized.tools)) {
    normalized.tools = normalized.tools.filter((tool) => {
      const type = tool?.type;
      return typeof type !== 'string' || !(
        type === 'openrouter:web_search'
        || /^web_search(?:_preview)?(?:_\d{4}_\d{2}_\d{2})?$/.test(type)
      );
    });
  }

  if (normalized.max_output_tokens === undefined && normalized.max_tokens !== undefined) {
    normalized.max_output_tokens = normalized.max_tokens;
  }

  const reasoningConfig = (
    typeof normalized.reasoning === 'object'
    && normalized.reasoning !== null
    && !Array.isArray(normalized.reasoning)
  ) ? { ...normalized.reasoning as Record<string, unknown> } : {};

  const responseEffort = effortOverride ?? normalizeReasoningEffort(parameters?.reasoning_effort);
  if (
    responseEffort !== undefined
    && (responseEffort === 'none' || getReasoningParameterKey(parameters) === 'reasoning_effort')
  ) {
    if (responseEffort === 'none') {
      delete reasoningConfig.effort;
    } else {
      reasoningConfig.effort = responseEffort;
    }
    delete normalized.reasoning;
  } else if (reasoningConfig.effort === undefined && normalized.reasoning_effort !== undefined) {
    reasoningConfig.effort = normalized.reasoning_effort;
  }

  if (Object.keys(reasoningConfig).length > 0) {
    normalized.reasoning = reasoningConfig;
  }
  delete normalized.max_tokens;
  delete normalized.reasoning_effort;
  delete normalized.stream_options;
  return normalized;
}

export function resolveWebSearchEnabled(
  conversation: Pick<Conversation, 'webSearchEnabled'> | null | undefined,
  preset?: AssistantPreset | null
): boolean {
  return conversation?.webSearchEnabled ?? preset?.enableWebSearch === true;
}

export function getConversationOptions(
  conversation: Conversation | null | undefined
): ConversationOptions {
  const webSearchEnabled = conversation?.webSearchEnabled;
  const reasoningEffort = normalizeReasoningEffort(conversation?.reasoningEffort);

  return {
    ...(typeof webSearchEnabled === 'boolean' ? { webSearchEnabled } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}
