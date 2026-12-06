# Conversation Search and Reasoning Controls

## Behavior

The composer toolbar groups image upload, a globe icon for Web Search, six reasoning effort choices, voice mode, and send. The globe turns blue when search is on. The effort control shows every level as a radio option and highlights the current choice. Below 560 px, the choices occupy a full-width row inside the composer. Tooltips and accessible names identify the controls. Choices are stored per conversation and restored when selecting it from history. Adjusting a control also saves an empty draft. New conversations use their selected preset's defaults.

Web Search starts from `AssistantPreset.enableWebSearch`. An explicit `Conversation.webSearchEnabled` overrides it for that conversation and uses the existing OpenAI/OpenRouter Responses integration. Explicitly turning it off removes native OpenAI and OpenRouter search tools from that request while retaining other tools. Turning it on again restores the preset's custom search configuration.

Reasoning choices are `none`, `low`, `medium`, `high`, `xhigh`, and `max`. The default comes from the preset's top-level `reasoning_effort`, then `verbosity` when the first field is absent, and otherwise `none`. JSON-quoted string values are accepted. The top-level effort also takes precedence over nested `reasoning.effort` in Responses requests.

Requests choose `reasoning_effort` when it is present in the preset or neither field exists. A preset containing only `verbosity` uses that field. If both exist, the control adjusts `reasoning_effort` and preserves `verbosity`. Selecting `none` omits the adjusted field. Responses requests translate a `reasoning_effort` choice into `reasoning.effort`, taking precedence over a nested preset effort and preserving other reasoning settings. A `verbosity` choice changes only `verbosity`. The same conversation choice applies to text, regenerated replies, and audio requests.

Explicit choices remain with the conversation when its preset changes; parameter names are resolved from the current preset on each request. Changing a control during generation affects the next request. Preset definitions and settings exports retain their saved values.

Switching conversations ends an active voice call and invalidates pending microphone callbacks. Background saves refresh the visible conversation only when its ID still matches the active selection.

## Implementation

- `types/index.ts`: optional `ConversationOptions` metadata, shared with conversation summaries.
- `lib/conversationOptions.ts`: preset defaults, override resolution, and request parameter normalization.
- `components/ChatInterface.tsx`: accessible search switch, reasoning selector, optimistic updates, save failure feedback, and request snapshots.
- `app/page.tsx`: active-conversation checks around asynchronous refreshes.
- `lib/storage.ts`: atomic option patches to history and index, draft creation, and protection against stale full saves replacing stored overrides.
- `lib/conversationIndex.ts`: option metadata in summaries.

The existing IndexedDB schema version remains 4. Older conversations inherit preset defaults until an override is chosen.

## Verification

Validated on 2026-12-06:

- `npm test`: 132 tests passed. Coverage includes field precedence, all reasoning levels, omission for `none`, custom parameter preservation, Responses normalization, audio parameters, and direct/proxy request bodies.
- Storage regression tests cover explicit `false`/`none`, summaries, independent conversations, draft creation, stale completion snapshots, concurrent message/title/option updates, and databases with or without a summary index.
- `npm run lint`: 0 errors. `npx tsc --noEmit` and `npm run build` passed.
- Isolated Chrome checks passed on development and production pages using synthetic history, intercepted SSE responses, and simulated microphone streams. They cover default values, history selection and reload, preset changes, empty-draft persistence, edits during generation, regeneration, outgoing parameters, delayed save refreshes, call cleanup, late microphone initialization, and desktop/mobile layout.
- Toolbar checks confirm six visible levels, direct selection, arrow-key navigation, persisted choices, and visible controls at desktop, 390 px, and 320 px widths.

To verify manually, change both controls, switch conversations, reopen history after refresh, change presets, and send or regenerate a message. Confirm that the selected values reach the outgoing request and that preset definitions keep their original values.
