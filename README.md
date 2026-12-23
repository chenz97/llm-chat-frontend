# LLM Chat Assistant

A local-first chat interface for OpenAI-compatible chat APIs. The app is built with Next.js, React, TypeScript, and Tailwind CSS, and focuses on practical provider switching, reusable assistant presets, multimodal prompts, and browser-local persistence.

## Features

- **Multiple API Support**: Configure and manage multiple API endpoints with different base URLs, API keys, and model lists
- **Assistant Presets**: Save reusable assistant configurations with custom system prompts, model parameters, optional provider binding, a per-preset Chat Completions vs Responses API selector, and an optional server-proxy toggle
- **Web Search**: Enable OpenAI or OpenRouter web search per assistant preset or conversation, with live search activity, search terms, and clickable source citations in replies
- **Conversation Controls**: Adjust web search and reasoning effort in the composer toolbar; choices are saved with each conversation and restored when reopening history
- **Rich Message Support**:
  - Text messages with streaming responses
  - Phone-like voice mode for Chat Completions audio models, with microphone silence detection, visible call state, saved audio history, and per-message audio replay
  - Reasoning text, token usage, and raw streamed response inspection when provided by the upstream API
  - Multiple image uploads and clipboard paste, with automatic resizing before sending
  - Markdown rendering with LaTeX math support
  - Optional compact Markdown rendering per assistant preset
  - Syntax highlighting for code blocks
- **Conversation Management**: Save, search, rename, restore, edit, regenerate, and delete conversations with history
- **Customizable Parameters**: Set model parameters like `temperature`, `max_tokens`, `top_p`, and provider-specific fields per preset
- **Browser-Local Persistence**: IndexedDB is the primary storage layer, with `localStorage` fallback or migration for some settings data
- **Custom Ordering**: Reorder API configurations and assistant presets by dragging the grip handle in Settings (mouse, touch, or keyboard); the order is saved locally and used by the chat selectors
- **Settings Transfer**: Export and import API configurations and assistant presets as JSON
- **Local Conversation Export**: Keep a text copy of every conversation in a local folder for other tools to read (desktop Chrome)
- **Encrypted Cloud Sync**: Sync settings to a private GitHub repository; the file is encrypted in the browser (AES-256-GCM) with a passphrase that is never stored
- **Responsive Design**: A lightweight, minimal light-theme interface with a centered chat column, collapsible reasoning, and a slide-in sidebar drawer on mobile

## Getting Started

### Prerequisites

- Node.js 22.6+ and npm

### Installation

1. Clone the repository or navigate to the project directory

2. Install dependencies:
```bash
npm install
```

3. Run the development server:
```bash
npm run dev
```

4. Open [http://localhost:3000](http://localhost:3000) in your browser

### Debugging Raw API Responses

To reproduce the frontend chat request outside the browser and inspect the raw HTTP response or network error directly:

1. Create a request JSON file without worrying about `stream`; the script will force `stream: true`.
2. Run:

```bash
python3 scripts/debug_chat_completion.py \
  --base-url https://your-provider.example/v1 \
  --request-file /path/to/request.json
```

The script follows the same endpoint resolution as the frontend (`/v1/chat/completions` when needed) and prints the raw status line, response headers, and raw response body. If no HTTP response is received, it prints the underlying Python network exception instead.
If `--api-key` is omitted, the script reads `API_KEY` from `.env`.

### Building for Production

```bash
npm run build
npm start
```

## Deployment

This application is ready to be deployed on Vercel or any other Next.js-compatible platform.

### Deploy to Vercel

The easiest way to deploy is using the [Vercel Platform](https://vercel.com/new):

1. Push your code to a Git repository (GitHub, GitLab, or Bitbucket)
2. Import your project to Vercel
3. Vercel will detect Next.js and configure everything automatically
4. Your app will be deployed!

Or deploy manually:

```bash
npm run build
npx vercel
```

## Usage

### 1. Configure API Settings

On first launch, you'll be prompted to configure your API settings:

1. Click the Settings icon (gear) in the top-right corner
2. Add an API Configuration:
   - **Name**: A friendly name for this configuration
   - **Base URL**: Your API endpoint (e.g., `https://api.openai.com/v1`)
   - **API Key**: Your API key
   - **Models**: Comma-separated list of available models (e.g., `gpt-4,gpt-3.5-turbo`)

### 2. Create Assistant Presets (Optional)

Create reusable assistant configurations:

1. Go to Settings → Assistant Presets
2. Click "Add Preset"
3. Configure:
   - **Name**: Preset name
   - **Model**: Select from your configured models
   - **System Prompt**: Set the assistant's behavior
   - **Request API**: Choose `Chat Completions API` or `Responses API` for this preset
   - **Enable Web Search**: Allow the model to search the web when using `Responses API` with an OpenAI or OpenRouter API configuration
   - **Compact Markdown rendering**: Join short paragraphs with a space and display short list items inline with their bullets or numbers. Disabled by default
   - **Send requests via Vercel server proxy**: When enabled, requests are sent to the app's `/api/chat/completions` route first and then forwarded server-side
   - **Parameters**: Add model parameters like temperature, max_tokens, etc.

All Responses presets send the conversation history in `input` with `store: false`. These fields override preset values. The app omits `previous_response_id` and `conversation` even when configured. See the [OpenAI](https://developers.openai.com/api/docs/guides/conversation-state) and [OpenRouter](https://openrouter.ai/docs/api_reference/responses/basic-usage#multiple-turn-conversations) guides to manual history.

Completed turns keep their output items in IndexedDB. With the same API configuration, endpoint and model, the app replays compatible items in order, including encrypted reasoning, assistant phases and web searches. The model controls reasoning reuse. Older replies, interrupted turns and incompatible outputs use the visible answer. Editing a message clears saved replay items from that point onward.

For example, use Base URL `https://openrouter.ai/api/v1` with model `openai/gpt-5.2`, select `Responses API`, enable `Web Search`, and ask "What are today's main technology news stories?" OpenAI configurations use `https://api.openai.com/v1`. Both providers also accept the full `/responses` endpoint as the Base URL. The app selects `openrouter:web_search` for OpenRouter and `web_search` for OpenAI. See the [OpenRouter Web Search documentation](https://openrouter.ai/docs/guides/features/server-tools/web-search) for supported search parameters.

When the model searches, a Web Search panel shows the progress, search terms, and page-reading activity supplied by the provider above the answer. Search activity is saved with the conversation. Citations appear as clickable links, preserving source links already present in the answer. The Web Search preference is included in settings exports and imports and works with direct requests and the Vercel server proxy.

To customize OpenRouter search, add a `tools` array in Model Parameters, for example `[{ "type": "openrouter:web_search", "parameters": { "engine": "exa", "max_results": 3 } }]`. The app preserves that tool's configuration and any other tools in the array.

### Compact Markdown Rendering

Enable **Compact Markdown rendering** in Settings → Assistant Presets to apply it to assistant replies and reasoning. It is disabled by default. A paragraph with fewer than 15 units joins the following paragraph with one space. Within a bulleted or numbered list, an item with fewer than 15 units shares the line with its following sibling in the same list. Each item keeps its blue bullet or automatic number, including lists that start from a number other than 1. Each Chinese character and each English word counts as one unit; the layout uses the original content's length. For example, `**Overview**` followed by a separate paragraph displays as **Overview** followed by that paragraph on the same line.

Consecutive short sibling items flow inline with spacing before each marker and wrap naturally to the available width. Each nesting level preserves its indentation and lays out its own sibling items, covering bulleted and numbered lists in any combination. Parent text and its child list occupy separate lines. Continuation paragraphs join within their item. Paragraphs before and after lists remain separate from the list. Inline formatting, links, headings, code blocks, tables, and task checkboxes keep their structure. The preference is saved with the preset and included in settings exports, imports, and sync.

### Prompt Caching

Responses requests use the conversation ID as OpenAI's `prompt_cache_key` or OpenRouter's `session_id`. Preset routing keys take precedence. Other endpoints receive no automatic routing key. Keep the model, instructions, tools and earlier messages stable to maximize prefix reuse. A cache hit depends on the provider, model and prompt length.

#### Claude on OpenRouter

Claude requests to `https://openrouter.ai/api/v1` automatically include `"cache_control": { "type": "ephemeral" }`. Recognized model IDs include `claude-*` and `anthropic/claude-*`, with an optional leading `~` for aliases. This enables a rolling cache of the conversation history in both Chat Completions and Responses mode, with direct requests or the Vercel server proxy. Existing cache controls and explicit block breakpoints take precedence.

Replies show `cache write` for tokens added to the cache and `cache read` for tokens reused from it. To check caching, send a long reference text, let the reply finish, and ask a follow-up using the same model and system prompt within five minutes. The default cache lifetime is five minutes; Model Parameters can set `cache_control` to `{ "type": "ephemeral", "ttl": "1h" }` for an hour. See [OpenRouter's prompt caching guide](https://openrouter.ai/docs/guides/best-practices/prompt-caching) for model token minimums, supported providers, and cache pricing.

### Vercel Server-Side Proxy

When `Send requests via Vercel server proxy` is enabled in a preset, the browser sends chat requests to this app first (`/api/chat/completions`). The Next.js server route then forwards the streaming request to your configured upstream `/chat/completions` or `/responses` endpoint according to the preset's `Request API` setting.

Notes:
- This can help avoid direct browser-to-provider requests in deployed environments like Vercel.
- In the current implementation, the API key still comes from your saved API configuration in the browser settings.
- This is a transport convenience feature, not a secret-management boundary: the browser still sends the API key to your deployed app server for forwarding.

### 3. Start Chatting

1. Click the new-chat button (pencil icon) at the top of the sidebar
2. Select your API configuration and optionally an assistant preset. The empty chat screen shows the first 8 visible presets in your Settings order: click a name to switch, or click the selected one to clear it
3. Type your message or upload an image
4. Press Enter or click the send arrow, or click the waveform button in the composer to start voice-call mode with a compatible Chat Completions audio model

### Open a chat from a link

Use `?prompt=Hello%20world` to fill the composer. Add `autoSend=1` to send the prompt once the conversation and API configuration are ready.

For example, `/?prompt=Latest%20space%20news&autoSend=1&webSearch=1` enables Web Search for the new conversation before sending the first message. Use an OpenAI or OpenRouter Responses API preset with Web Search support. Set `webSearch=0` to turn search off for this conversation or omit the parameter to keep the preset default.

You can also put the parameters after `#`. Keep all options together with `prompt`. A prompt in the query string takes precedence over the fragment.

### Conversation Web Search and Reasoning Controls

Use the **globe icon** in the composer toolbar to toggle the current conversation's Web Search preference. Blue indicates that search is on. It starts from the selected preset's **Enable Web Search** value and uses the same OpenAI/OpenRouter Responses search integration.

The brain icon in the toolbar shows the current effort level. Click it to open a vertical menu containing all six levels: `none`, `low`, `medium`, `high`, `xhigh`, and `max`. Selecting a level saves it and closes the menu. Click outside or press Escape to dismiss it. The initial value comes from the preset's `reasoning_effort` parameter, then `verbosity` if `reasoning_effort` is absent, and defaults to `none`.

The outgoing parameter follows the current preset:

| Preset parameters | Parameter adjusted by the conversation control |
| --- | --- |
| Includes `reasoning_effort` | `reasoning_effort` |
| Includes `verbosity` only | `verbosity` |
| Includes neither | `reasoning_effort` |

Selecting `none` omits both `reasoning_effort` and `verbosity`, clears a nested `reasoning.effort`, and turns existing `enable_thinking` and `reasoning.enabled` switches off. Responses requests translate active `reasoning_effort` levels into `reasoning.effort`; audio requests use the same conversation setting.

Choosing an active effort level turns existing `enable_thinking` and `reasoning.enabled` switches on for that conversation. Missing switches remain absent. The saved effort choice reapplies these overrides when reopening history.

Changes save immediately to the conversation, including an empty draft. Reopening that conversation restores its choices. Explicit choices stay with the conversation when switching presets, and each request selects the parameter name from the current preset. A new conversation starts from its preset defaults. Preset definitions, exports, and settings sync keep their saved values.

### Rename a Conversation

In the sidebar history, hover over a conversation and click the pencil icon. On touch screens, the icon is always visible. Enter a name, then press Enter or click the checkmark to save. Press Escape or click the cancel icon to discard the edit. Saved names appear in conversation search and stay in place as you continue chatting.

### Encrypted Settings Sync

Settings (API configs, presets, default preset) can be synced across browsers through a file in a **private** GitHub repository. The file is encrypted in the browser with AES-256-GCM, using a key derived from your passphrase (PBKDF2-SHA-256, 600k iterations), so GitHub only stores ciphertext.

1. Create a private repository, e.g. `you/llm-chat-sync`.
2. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new) scoped to **only that repository** with **Contents: Read and write**.
3. Open Settings → Import/Export, enter the token, `owner/repo`, file path (default `llm-chat-settings.enc.json`) and a passphrase (12+ chars), then click **Sync to GitHub**. Use **Sync from GitHub** with the same passphrase on other browsers.

The passphrase is never saved; if you lose it, the synced file can't be decrypted. Sync refuses to run against a public repository. The old GitHub Gist sync has been removed. If you used it, delete that Gist, revoke its token, and rotate the API keys it contained.

### Local Conversation Export

Conversations live in the browser, where other programs cannot read them. In desktop Chrome, open Settings → Import/Export → **Local Conversation Export** and choose a folder. The app then writes one JSON file per conversation and updates the folder about two seconds after a conversation is saved, renamed or deleted, and each time the app opens.

- Files hold titles, timestamps, and user and assistant text. Images, audio, reasoning, raw responses, system prompts, and API settings are left out. The text is not encrypted.
- `_manifest.json` lists the exported conversations and the time of the last export. Only changed conversations are rewritten.
- On a later visit Chrome may ask for access again. Click **Reconnect** and choose **Allow on every visit** to make it permanent.
- Deleting a conversation in the app deletes its file. If the file cannot be deleted, the next export tries again. **Disconnect** stops the export and leaves the files in place.
- Browser storage is separate for each address, so connect the folder at the address you normally use. The feature needs HTTPS or `localhost`.

### Voice Call Mode

Voice call mode uses the current conversation's API configuration, selected model, assistant preset, system prompt, and Model Parameters. The browser listens for speech, records the user turn, submits it after 3 seconds of silence, waits for the model response, plays returned assistant audio, then listens again.

Notes:
- Use a Chat Completions audio-capable model such as `gpt-audio-mini`.
- The default output audio config is `audio.voice = "cedar"` and `audio.format = "pcm16"`.
- Preset Model Parameters can override the audio config, for example `{ "audio": { "voice": "verse", "format": "pcm16" } }`.
- Text messages sent to audio-named models also request an audio reply, because some audio providers reject pure text-only requests for those models.
- The app stores audio records locally, sends saved user audio on later voice turns, and sends assistant replies as text history when text is available.

### Image Support

To send images with your messages:

1. Click the image icon in the message input area
2. Select one or more JPEG, PNG, GIF, or WebP images, or paste images into the message input
3. Images above 2048 pixels on the longest side or 1 MiB are automatically resized in proportion. Resized images are saved as JPEG with a white background; smaller images retain their original format. Wait for the previews to appear before sending
4. Type your text prompt and send

Each upload is processed once. Follow-ups and regenerations send the saved images unchanged, including images from older conversations. The app imposes no combined request size limit. Large histories may exceed proxy or provider limits. If the proxy rejects a large request, try a direct connection or a shorter conversation.

## Technology Stack

- **Framework**: Next.js 16 with App Router
- **Language**: TypeScript with strict mode
- **Styling**: Tailwind CSS 4
- **Runtime UI**: React 19 client components with Lucide icons
- **Markdown**: react-markdown with:
  - GitHub Flavored Markdown (remark-gfm)
  - LaTeX math (KaTeX)
  - Syntax highlighting (highlight.js)
- **Storage**: IndexedDB for primary persistence, with `localStorage` fallback or migration for selected settings data

## API Compatibility

This application is compatible with providers that expose OpenAI-compatible Chat Completions and, when enabled per preset, OpenAI-compatible Responses endpoints. Voice call mode additionally requires a Chat Completions model/provider that supports audio input and audio output:

- OpenAI API
- Azure OpenAI
- OpenRouter
- Together AI
- Anthropic Claude (with OpenAI-compatible wrapper)
- Any OpenAI-compatible local models (Ollama, LM Studio, etc.)

### API Request Format

```json
{
  "model": "model-name",
  "messages": [
    {
      "role": "user",
      "content": [
        { "type": "text", "text": "What's in this image?" },
        { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,..." } }
      ]
    }
  ],
  "temperature": 0.7,
  "max_tokens": 2000,
  "stream": true
}
```

## Data Privacy

API configs, presets, and conversations are stored locally in your browser. In the default direct-request mode, chat requests are sent only to the provider endpoint you configure. If you enable the optional Vercel server proxy, requests are sent to your deployed app first and then forwarded upstream, which means your app server also receives the API key and request payload for that chat.

## Project Structure

```text
llm-chat-frontend/
├── app/                    # Next.js app directory
│   ├── api/
│   │   └── chat/completions/route.ts  # Optional server-side proxy for streaming requests
│   ├── page.tsx           # Main page orchestration and layout state
│   ├── layout.tsx         # Root layout
│   └── globals.css        # Global styles
├── components/            # React components
│   ├── ApiConfigManager.tsx
│   ├── AssistantPresetManager.tsx
│   ├── ChatInterface.tsx
│   ├── ConversationConfigSelector.tsx
│   ├── ConversationSidebar.tsx
│   ├── ImageLightbox.tsx
│   ├── MarkdownRenderer.tsx
│   ├── Message.tsx
│   ├── PresetQuickSwitch.tsx
│   ├── RawResponseModal.tsx
│   ├── ReasoningEffortSelector.tsx
│   ├── SettingsModal.tsx
│   └── SettingsTransfer.tsx
├── lib/                   # Utility functions
│   ├── api.ts            # API client for streaming
│   ├── audioChat.ts      # Streaming Chat Completions audio request helpers
│   ├── conversationOptions.ts # Conversation defaults, overrides, and request parameters
│   ├── errorUtils.ts     # Error normalization helpers
│   ├── imageUtils.ts     # Image decoding and proportional resizing
│   ├── responsesRequest.ts # Stateless Responses history and request construction
│   └── storage.ts        # IndexedDB and browser storage management
├── scripts/              # Local debug helpers
│   └── debug_chat_completion.py
└── types/                 # TypeScript type definitions
    └── index.ts
```

## License

MIT

## Contributing

Run `npm test`, `npm run lint`, and `npm run build` before submitting a pull request. Use `npm run dev` to verify affected chat and settings flows manually, and include screenshots for UI changes. Keep commits focused and describe the behavior changed.
