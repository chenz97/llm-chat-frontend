import type { ChatCompletionRequest, ResponsesRequest } from '@/types';
import { MAX_IMAGE_BYTES, resizeImageDataUrl } from './imageUtils.ts';

// Leave room below Vercel's default 4.5 MB limit, including the proxy envelope.
export const MAX_IMAGE_REQUEST_BYTES = 4 * 1024 * 1024;

type ImageRequest = ChatCompletionRequest | ResponsesRequest;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mapRequestImages(request: ImageRequest, transform: (url: string) => string): ImageRequest {
  const key = Array.isArray(request.messages) ? 'messages' : 'input';
  const messages = request[key];
  if (!Array.isArray(messages)) return request;

  return {
    ...request,
    [key]: messages.map((message: unknown) => {
      if (!isRecord(message) || !Array.isArray(message.content)) return message;
      return {
        ...message,
        content: message.content.map((part: unknown) => {
          if (!isRecord(part)) return part;
          if (part.type === 'input_image' && typeof part.image_url === 'string') {
            return { ...part, image_url: transform(part.image_url) };
          }
          if (part.type === 'image_url' && isRecord(part.image_url) && typeof part.image_url.url === 'string') {
            return { ...part, image_url: { ...part.image_url, url: transform(part.image_url.url) } };
          }
          return part;
        }),
      };
    }),
  } as ImageRequest;
}

export async function serializeImageRequest(
  request: ImageRequest,
  serialize: (request: ImageRequest) => string,
  maxBytes?: number,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  const imageUrls: string[] = [];
  let hasImages = false;
  mapRequestImages(request, (url) => {
    hasImages = true;
    if (/^data:image\/[^,]+;base64,/i.test(url)) imageUrls.push(url);
    return url;
  });
  const requestLimit = maxBytes ?? (hasImages ? MAX_IMAGE_REQUEST_BYTES : Infinity);

  let body = serialize(request);
  const encoder = new TextEncoder();
  const bodyBytes = encoder.encode(body).byteLength;
  const fixedBytes = bodyBytes - imageUrls.reduce((sum, url) => sum + url.length, 0);
  if (fixedBytes > requestLimit) {
    throw new Error('消息及历史内容过大，请减少内容或新建会话后重试。');
  }

  if (imageUrls.length > 0) {
    // Keep small images intact and divide the remaining budget among larger images.
    const maxEncodedImageBytes = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64;
    const imageSizes = imageUrls.map((url) => Math.min(url.length, maxEncodedImageBytes)).sort((a, b) => a - b);
    let remainingBytes = requestLimit - fixedBytes;
    let maxImageBytes = MAX_IMAGE_BYTES;
    for (let index = 0; index < imageSizes.length; index += 1) {
      const share = Math.floor(remainingBytes / (imageSizes.length - index));
      if (imageSizes[index] > share) {
        // Account for base64 expansion and the data URL header.
        maxImageBytes = Math.min(MAX_IMAGE_BYTES, Math.floor((share - 64) / 4) * 3);
        break;
      }
      remainingBytes -= imageSizes[index];
    }
    if (maxImageBytes <= 0) {
      throw new Error('图片数量过多，请减少图片后重试。');
    }

    const replacements = new Map<string, string>();
    for (const url of new Set(imageUrls)) {
      signal?.throwIfAborted();
      const payload = url.slice(url.indexOf(',') + 1);
      const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
      const imageBytes = Math.floor(payload.length * 3 / 4) - padding;
      if (imageBytes > maxImageBytes) {
        replacements.set(url, await resizeImageDataUrl(url, maxImageBytes));
      }
    }
    if (replacements.size > 0) {
      body = serialize(mapRequestImages(request, (url) => replacements.get(url) ?? url));
    }
  }

  if (encoder.encode(body).byteLength > requestLimit) {
    throw new Error('消息及图片总量过大，请减少内容或图片后重试。');
  }
  signal?.throwIfAborted();
  return body;
}
