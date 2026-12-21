import type {
  ChatMessage,
  ResponsesHistory,
  ResponsesInputMessage,
  ResponsesOutputItem,
  ResponsesRequest,
} from '@/types';
import { getMessageImageUrls } from './imageUtils.ts';

const HOSTED_OUTPUT_TYPES = new Set([
  'web_search_call', 'file_search_call', 'code_interpreter_call',
  'mcp_list_tools', 'mcp_call', 'compaction',
]);

export function getResponsesProvider(baseUrl: string): 'openai' | 'openrouter' | null {
  try {
    const url = new URL(baseUrl.trim());
    const path = url.pathname.replace(/\/$/, '');
    if (url.username || url.password || url.search || url.hash) {
      return null;
    }

    if (url.origin === 'https://api.openai.com' && (path === '/v1' || path === '/v1/responses')) {
      return 'openai';
    }
    if (url.origin === 'https://openrouter.ai' && (path === '/api/v1' || path === '/api/v1/responses')) {
      return 'openrouter';
    }
  } catch {
    return null;
  }
  return null;
}

function toInputMessage(message: ChatMessage): ResponsesInputMessage {
  const imageUrls = message.role === 'user' ? getMessageImageUrls(message) : [];

  return {
    role: message.role,
    content: imageUrls.length > 0 ? [
      { type: 'input_text', text: message.content },
      ...imageUrls.map((imageUrl) => ({ type: 'input_image' as const, image_url: imageUrl })),
    ] : message.content,
  };
}

interface ResponsesRequestOptions {
  baseUrl: string;
  apiConfigId: string;
  conversationId: string;
  model: string;
  messages: ChatMessage[];
  systemPrompt?: string;
  parameters: Record<string, unknown>;
}

function historySource({ apiConfigId, baseUrl, model, parameters }: ResponsesRequestOptions) {
  const endpoint = baseUrl.trim().replace(/\/$/, '').replace(/\/responses$/, '');
  return { apiConfigId, endpoint, model: typeof parameters.model === 'string' ? parameters.model : model };
}

export function captureResponsesHistory(
  options: ResponsesRequestOptions,
  output: ResponsesOutputItem[]
): ResponsesHistory {
  return { ...historySource(options), output };
}

export function responsesOutputText(output: ResponsesOutputItem[]): string {
  return output.flatMap(item => item.type === 'message' && Array.isArray(item.content) ? item.content : [])
    .map(part => part?.type === 'output_text' ? part.text : part?.type === 'refusal' ? part.refusal : '')
    .join('');
}

function replayOutput(
  message: ChatMessage,
  source: Omit<ResponsesHistory, 'output'>
): ResponsesOutputItem[] | undefined {
  const history = message.responsesHistory;
  if (
    !history || message.streamState || history.apiConfigId !== source.apiConfigId
    || history.endpoint !== source.endpoint || history.model !== source.model
    || !history.output.length || responsesOutputText(history.output) !== message.content
  ) return;

  const items: ResponsesOutputItem[] = [];
  const pendingCalls = new Map<string, string>();
  for (const item of history.output) {
    // Avoid replaying partial tool sequences or client calls without a tool result.
    const failedSearch = item.type === 'web_search_call' && item.status === 'failed';
    if (item.status && item.status !== 'completed' && !failedSearch) return;
    if (item.type === 'message') {
      if (item.role !== 'assistant' || !Array.isArray(item.content)) return;
    } else if (item.type === 'reasoning') {
      // A summary or a server-side ID alone cannot resume stateless reasoning.
      if (!item.encrypted_content && !item.content) continue;
    } else if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      if (typeof item.call_id !== 'string') return;
      pendingCalls.set(item.call_id, `${item.type}_output`);
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      if (typeof item.call_id !== 'string' || pendingCalls.get(item.call_id) !== item.type) return;
      pendingCalls.delete(item.call_id);
    } else if (!HOSTED_OUTPUT_TYPES.has(item.type)) {
      return;
    }

    // Output provenance is not an input field. Keep IDs, phase and content intact.
    const replay = { ...item };
    delete replay.created_by;
    items.push(replay);
  }
  return pendingCalls.size ? undefined : items;
}

function buildStatelessInput(options: ResponsesRequestOptions): ResponsesRequest['input'] {
  const source = historySource(options);
  const input: ResponsesRequest['input'] = [];
  for (const message of options.messages) {
    if (message.role !== 'assistant') {
      input.push(toInputMessage(message));
      continue;
    }
    if (!message.content.trim()) continue;

    const output = replayOutput(message, source);
    if (output?.length) {
      input.push(...output);
    } else {
      // Legacy, edited, interrupted and cross-provider turns keep visible text only.
      input.push({
        type: 'message',
        role: 'assistant',
        id: `msg_${message.id}`,
        status: 'completed',
        content: [{ type: 'output_text', text: message.content, annotations: [] }],
      });
    }
  }
  return input;
}

export function buildResponsesRequest(options: ResponsesRequestOptions): ResponsesRequest {
  const { baseUrl, conversationId, model, systemPrompt, parameters } = options;
  const request: ResponsesRequest = {
    model,
    ...(systemPrompt ? { instructions: systemPrompt } : {}),
    ...parameters,
    store: false,
    input: buildStatelessInput(options),
  };
  delete request.previous_response_id;
  delete request.conversation;

  // OpenRouter also uses an explicit prompt_cache_key for sticky routing.
  const provider = getResponsesProvider(baseUrl);
  if (conversationId && request.prompt_cache_key === undefined) {
    if (provider === 'openai') request.prompt_cache_key = conversationId;
    if (provider === 'openrouter' && request.session_id === undefined) request.session_id = conversationId;
  }
  return request;
}

export function editMessageHistory(messages: ChatMessage[], id: string, content: string): ChatMessage[] {
  const editedIndex = messages.findIndex(message => message.id === id);
  if (editedIndex < 0) return messages;
  return messages.map((message, index) => {
    if (index < editedIndex) return message;
    const edited = index === editedIndex ? { ...message, content, urlCitations: undefined } : message;
    // Later reasoning and tool output was generated against the old prefix.
    return edited.responsesHistory ? { ...edited, responsesHistory: undefined } : edited;
  });
}
