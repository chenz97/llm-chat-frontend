import type { ChatMessage } from '@/types';

export const MAX_IMAGE_DIMENSION = 2048;
export const MAX_IMAGE_BYTES = 1024 * 1024;

interface ImageLimits {
  maxDimension?: number;
  maxBytes?: number;
}

function readImageAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('图片读取失败，请重新选择图片。'));
      }
    };

    reader.onerror = () => {
      reject(new Error('图片读取失败，请重新选择图片。'));
    };

    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        resolve(image);
      } else {
        reject(new Error('图片尺寸无效，请重新选择图片。'));
      }
    };
    image.onerror = () => reject(new Error('图片无法读取，请选择有效的 JPEG、PNG、GIF 或 WebP 图片。'));
    image.src = src;
  });
}

async function resizeImage(
  image: HTMLImageElement,
  originalBytes: number,
  { maxDimension = MAX_IMAGE_DIMENSION, maxBytes = MAX_IMAGE_BYTES }: ImageLimits = {}
): Promise<Blob | null> {
  const { naturalWidth: width, naturalHeight: height } = image;
  let scale = Math.min(1, maxDimension / Math.max(width, height));
  if (scale === 1 && originalBytes <= maxBytes) {
    return null;
  }

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('图片处理失败，请重新选择图片。');
  }

  try {
    while (true) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => {
          if (result) resolve(result);
          else reject(new Error('图片压缩失败，请重新选择图片。'));
        }, 'image/jpeg', 0.85);
      });

      if (blob.size <= maxBytes) {
        return blob;
      }
      if (canvas.width === 1 && canvas.height === 1) {
        throw new Error('图片数量过多，请减少图片后重试。');
      }

      scale *= Math.min(0.85, Math.sqrt(maxBytes / blob.size) * 0.95);
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function convertImageToBase64(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);
    const resized = await resizeImage(image, file.size);
    return await readImageAsDataUrl(resized ?? file);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function resizeImageDataUrl(dataUrl: string, maxBytes: number): Promise<string> {
  const image = await loadImage(dataUrl);
  const resized = await resizeImage(image, Infinity, { maxBytes });
  return resized ? readImageAsDataUrl(resized) : dataUrl;
}

export function validateImageFile(file: File): boolean {
  const validTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

  if (!validTypes.includes(file.type)) {
    alert('请选择 JPEG、PNG、GIF 或 WebP 图片。');
    return false;
  }

  return true;
}

export async function convertImagesToBase64(files: File[]): Promise<string[]> {
  const images: string[] = [];
  for (const file of files) {
    images.push(await convertImageToBase64(file));
  }
  return images;
}

export function getMessageImageUrls(
  message: Pick<ChatMessage, 'imageUrl' | 'imageUrls'>
): string[] {
  const imageUrls = Array.isArray(message.imageUrls)
    ? message.imageUrls.filter((url) => typeof url === 'string' && url.trim().length > 0)
    : [];

  if (imageUrls.length > 0) {
    return imageUrls;
  }

  if (typeof message.imageUrl === 'string' && message.imageUrl.trim().length > 0) {
    return [message.imageUrl];
  }

  return [];
}
