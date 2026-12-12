export interface ChatDeepLinkAction {
  prompt: string;
  autoSend: boolean;
  webSearchEnabled?: boolean;
}

function parseHashParams(hash: string): URLSearchParams {
  const normalizedHash = hash.startsWith('#') ? hash.slice(1) : hash;
  return new URLSearchParams(
    normalizedHash.startsWith('?') ? normalizedHash.slice(1) : normalizedHash
  );
}

export function parseChatDeepLinkAction(urlValue: string): ChatDeepLinkAction | null {
  let url: URL;

  try {
    url = new URL(urlValue);
  } catch {
    return null;
  }

  const params = url.searchParams.has('prompt') ? url.searchParams : parseHashParams(url.hash);
  const prompt = params.get('prompt')?.trim();

  if (!prompt) {
    return null;
  }

  const webSearch = params.get('webSearch');

  return {
    prompt,
    autoSend: params.get('autoSend') === '1',
    ...(webSearch === '1' || webSearch === '0' ? { webSearchEnabled: webSearch === '1' } : {}),
  };
}
