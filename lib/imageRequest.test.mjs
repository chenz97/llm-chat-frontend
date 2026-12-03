import assert from 'node:assert/strict';
import test from 'node:test';
import { streamChatCompletion } from './api.ts';
import { MAX_IMAGE_REQUEST_BYTES, serializeImageRequest } from './imageRequest.ts';
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  convertImageToBase64,
  validateImageFile,
} from './imageUtils.ts';

function mockImageBrowser(t, { width, height, bytesPerPixel = 1, decodeError = false, encodeError = false }) {
  const draws = [];
  const canvases = [];
  const revoked = [];
  let loads = 0;
  const globals = {
    Image: class {
      naturalWidth = width;
      naturalHeight = height;
      set src(value) {
        assert.equal(typeof value, 'string');
        loads += 1;
        queueMicrotask(() => decodeError ? this.onerror() : this.onload());
      }
    },
    FileReader: class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then((buffer) => {
          this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
          this.onload();
        }, () => this.onerror());
      }
    },
    document: {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({ fillRect() {}, drawImage() {} }),
          toBlob(callback, type, quality) {
            draws.push({ width: this.width, height: this.height, type, quality });
            const size = Math.max(512, Math.ceil(this.width * this.height * bytesPerPixel));
            callback(encodeError ? null : new Blob([new Uint8Array(size)], { type }));
          },
        };
        canvases.push(canvas);
        return canvas;
      },
    },
  };

  for (const [key, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  t.mock.method(URL, 'createObjectURL', () => 'blob:synthetic-image');
  t.mock.method(URL, 'revokeObjectURL', (url) => revoked.push(url));
  return { draws, canvases, revoked, get loads() { return loads; } };
}

const imageBytes = (url) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').length;

test('small images retain their original bytes and format', async (t) => {
  const browser = mockImageBrowser(t, { width: 640, height: 480 });
  const file = new File(['original-png'], 'small.png', { type: 'image/png' });
  const url = await convertImageToBase64(file);
  assert.equal(url, `data:image/png;base64,${Buffer.from('original-png').toString('base64')}`);
  assert.equal(browser.draws.length, 0);
  assert.deepEqual(browser.revoked, ['blob:synthetic-image']);
});

for (const [width, height] of [[6000, 3000], [1200, 4800]]) {
  test(`oversized ${width} × ${height} images scale proportionally to the longest-side limit`, async (t) => {
    const browser = mockImageBrowser(t, { width, height, bytesPerPixel: 0.1 });
    const url = await convertImageToBase64(new File(['png'], 'large.png', { type: 'image/png' }));
    assert.equal(Math.max(browser.draws[0].width, browser.draws[0].height), MAX_IMAGE_DIMENSION);
    assert.ok(Math.abs(browser.draws[0].height - browser.draws[0].width * height / width) <= 1);
    assert.match(url, /^data:image\/jpeg;base64,/);
    assert.ok(imageBytes(url) <= MAX_IMAGE_BYTES);
    assert.ok(browser.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
  });
}

test('images above the byte limit keep shrinking without upscaling or changing proportion', async (t) => {
  const browser = mockImageBrowser(t, { width: 1600, height: 1200 });
  const file = new File([new Uint8Array(MAX_IMAGE_BYTES + 1)], 'large.png', { type: 'image/png' });
  const url = await convertImageToBase64(file);
  assert.ok(browser.draws.length > 1);
  assert.ok(imageBytes(url) <= MAX_IMAGE_BYTES);
  for (const draw of browser.draws) {
    assert.ok(draw.width <= 1600 && draw.height <= 1200);
    assert.ok(Math.abs(draw.height - draw.width * 0.75) <= 1);
  }
});

test('large supported source files are accepted for resizing', () => {
  assert.equal(validateImageFile({ type: 'image/png', size: 20 * 1024 * 1024 }), true);
});

for (const failure of ['decodeError', 'encodeError']) {
  test(`image ${failure} reports a readable error and releases temporary resources`, async (t) => {
    const browser = mockImageBrowser(t, { width: 4000, height: 2000, [failure]: true });
    await assert.rejects(convertImageToBase64(new File(['bad'], 'bad.png', { type: 'image/png' })), /图片/);
    assert.deepEqual(browser.revoked, ['blob:synthetic-image']);
    assert.ok(browser.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
  });
}

for (const requestApi of ['chat_completions', 'responses']) {
  for (const useVercelServerProxy of [false, true]) {
    test(`${requestApi} resizes all inline history images via ${useVercelServerProxy ? 'proxy' : 'direct request'} without mutating history`, async (t) => {
      const browser = mockImageBrowser(t, { width: 2048, height: 1024 });
      const url = `data:image/png;base64,${Buffer.alloc(MAX_IMAGE_BYTES + 100).toString('base64')}`;
      const remote = 'https://images.example/remote.png';
      const part = (url) => requestApi === 'responses'
        ? { type: 'input_image', image_url: url, detail: 'high' }
        : { type: 'image_url', image_url: { url, detail: 'high' } };
      const field = requestApi === 'responses' ? 'input' : 'messages';
      const request = {
        model: 'vision-model',
        [field]: [
          { role: 'user', content: Array.from({ length: 4 }, () => part(url)) },
          { role: 'assistant', content: 'Earlier answer' },
          { role: 'user', content: [
            { type: requestApi === 'responses' ? 'input_text' : 'text', text: '比较这些图片' },
            part(url), part(url), part(remote),
          ] },
        ],
      };
      const original = structuredClone(request);
      const errors = [];
      let completed = false;
      t.mock.method(globalThis, 'fetch', async (endpoint, init) => {
        assert.equal(endpoint, useVercelServerProxy ? '/api/chat/completions' : `https://vision.example/v1/${requestApi === 'responses' ? 'responses' : 'chat/completions'}`);
        const envelope = JSON.parse(init.body);
        const body = useVercelServerProxy ? envelope.request : envelope;
        if (useVercelServerProxy) {
          assert.equal(envelope.apiKey, 'synthetic');
          assert.equal(envelope.requestApi, requestApi);
        }
        assert.ok(Buffer.byteLength(init.body) <= MAX_IMAGE_REQUEST_BYTES);
        const sentUrl = requestApi === 'responses' ? body[field][0].content[0].image_url : body[field][0].content[0].image_url.url;
        assert.match(sentUrl, /^data:image\/jpeg;base64,/);
        assert.ok(imageBytes(sentUrl) <= MAX_IMAGE_BYTES);
        const expected = structuredClone(original);
        for (const message of expected[field]) {
          if (!Array.isArray(message.content)) continue;
          for (const item of message.content) {
            if (item.type === 'input_image' && item.image_url === url) item.image_url = sentUrl;
            if (item.type === 'image_url' && item.image_url.url === url) item.image_url.url = sentUrl;
          }
        }
        assert.deepEqual(body, { ...expected, stream: true });
        return new Response('data: [DONE]\n\n');
      });
      await streamChatCompletion('https://vision.example/v1', 'synthetic', request, {
        onMessage() {}, onError: error => errors.push(error), onComplete: () => { completed = true; },
      }, { requestApi, useVercelServerProxy });
      assert.deepEqual(errors, []);
      assert.equal(completed, true);
      assert.equal(browser.loads, 1);
      assert.deepEqual(request, original);
    });
  }
}

test('the proxy rejects oversized UTF-8 text before making a network request', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch'); });
  const errors = [];
  await streamChatCompletion('https://vision.example/v1', 'synthetic', {
    model: 'vision-model', messages: [{ role: 'user', content: '图'.repeat(1_400_000) }],
  }, { onMessage() {}, onComplete() {}, onError: error => errors.push(error) }, { useVercelServerProxy: true });
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /消息及历史内容过大/);
});

test('a large image and small thumbnails keep their original bytes when the complete request fits', async () => {
  const large = `data:image/png;base64,${Buffer.alloc(MAX_IMAGE_BYTES).toString('base64')}`;
  const thumbnail = `data:image/png;base64,${Buffer.alloc(50 * 1024).toString('base64')}`;
  const request = {
    model: 'vision-model',
    messages: [{ role: 'user', content: [large, ...Array(10).fill(thumbnail)].map(url => ({ type: 'image_url', image_url: { url } })) }],
  };
  const serialize = request => JSON.stringify({ baseUrl: 'https://vision.example/v1', apiKey: 'synthetic', request });
  assert.equal(await serializeImageRequest(request, serialize, MAX_IMAGE_REQUEST_BYTES), serialize(request));
});

test('direct text requests can exceed the image body budget', async () => {
  const request = { model: 'vision-model', messages: [{ role: 'user', content: 'x'.repeat(MAX_IMAGE_REQUEST_BYTES) }] };
  assert.equal(await serializeImageRequest(request, JSON.stringify), JSON.stringify(request));
});

test('an aborted request stops before image processing or sending', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(serializeImageRequest({ model: 'vision-model', messages: [] }, JSON.stringify, MAX_IMAGE_REQUEST_BYTES, controller.signal), { name: 'AbortError' });
});
