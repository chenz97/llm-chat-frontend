import type { ChatCompletionRequest, RequestApi, ResponsesRequest } from '@/types';

interface PromptCachingOptions {
  baseUrl: string;
  requestApi: RequestApi;
}

function isOpenRouterEndpoint({ baseUrl, requestApi }: PromptCachingOptions): boolean {
  try {
    const url = new URL(baseUrl.trim());
    const path = url.pathname.replace(/\/$/, '');
    const endpoint = requestApi === 'responses' ? '/responses' : '/chat/completions';

    return url.origin === 'https://openrouter.ai'
      && !url.username && !url.password && !url.search && !url.hash
      && (path === '/api/v1' || path === `/api/v1${endpoint}`);
  } catch {
    return false;
  }
}

function hasCacheBreakpoint(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const block = value as Record<string, unknown>;
  return block.cache_control !== undefined || block.prompt_cache_breakpoint !== undefined;
}

function hasExplicitBreakpoints(request: ChatCompletionRequest | ResponsesRequest): boolean {
  return [request.messages, request.input, request.tools].some(items => (
    Array.isArray(items) && items.some(item => (
      hasCacheBreakpoint(item)
      || (Array.isArray(item?.content) && item.content.some(hasCacheBreakpoint))
    ))
  ));
}

export function withPromptCaching<T extends ChatCompletionRequest | ResponsesRequest>(
  request: T,
  options: PromptCachingOptions
): T {
  if (
    !isOpenRouterEndpoint(options)
    || !/^~?(?:anthropic\/)?claude-/.test(request.model)
    || request.cache_control !== undefined
    || hasExplicitBreakpoints(request)
  ) {
    return request;
  }

  return { ...request, cache_control: { type: 'ephemeral' } };
}
