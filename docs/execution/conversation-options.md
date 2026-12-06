# Conversation Search and Reasoning Controls

## Behavior

The composer toolbar groups image upload, a globe icon for Web Search, a compact reasoning effort button, voice mode, and send. The globe turns blue when search is on. The effort button shows its current value and opens a vertical menu containing all six levels, with a checkmark beside the selected level. Selecting a level closes the menu; Escape and clicking outside also dismiss it. The toolbar stays on one row on desktop and mobile. Tooltips and accessible names identify the controls. Choices are stored per conversation and restored when selecting it from history. Adjusting a control also saves an empty draft. New conversations use their selected preset's defaults.

Web Search starts from `AssistantPreset.enableWebSearch`. An explicit `Conversation.webSearchEnabled` overrides it for that conversation and uses the existing OpenAI/OpenRouter Responses integration. Explicitly turning it off removes native OpenAI and OpenRouter search tools from that request while retaining other tools. Turning it on again restores the preset's custom search configuration.

Reasoning choices are `none`, `low`, `medium`, `high`, `xhigh`, and `max`. The default comes from the preset's top-level `reasoning_effort`, then `verbosity` when the first field is absent, and otherwise `none`. JSON-quoted string values are accepted. The top-level effort also takes precedence over nested `reasoning.effort` in Responses requests.

Requests choose `reasoning_effort` when it is present in the preset or neither field exists. A preset containing only `verbosity` uses that field. For active levels, if both exist, the control adjusts `reasoning_effort` and preserves `verbosity`. Selecting `none` omits both fields and clears a nested `reasoning.effort`. Responses requests translate an active `reasoning_effort` choice into `reasoning.effort`, taking precedence over a nested preset effort and preserving other reasoning settings. An active `verbosity` choice adjusts that field. The same conversation choice applies to text, regenerated replies, and audio requests.

Explicit choices remain with the conversation when its preset changes; parameter names are resolved from the current preset on each request. Changing a control during generation affects the next request. Preset definitions and settings exports retain their saved values.

An explicit active effort selection also sets existing `enable_thinking` and `reasoning.enabled` boolean switches to `true`. Selecting `none` sets existing switches to `false`. This also applies when the selected level matches the displayed preset default. Requests derive the thinking switches from the persisted effort choice, so reopening history restores the behavior. Unselected conversations retain preset switch values, and absent switches are left absent. Other nested reasoning settings are preserved.

Switching conversations ends an active voice call and invalidates pending microphone callbacks. Background saves refresh the visible conversation only when its ID still matches the active selection.

## Implementation

- `types/index.ts`: optional `ConversationOptions` metadata, shared with conversation summaries.
- `lib/conversationOptions.ts`: preset defaults, override resolution, and request parameter normalization.
- `components/ChatInterface.tsx`: accessible search switch, reasoning selector, optimistic updates, save failure feedback, and request snapshots.
- `components/ReasoningEffortSelector.tsx`: compact trigger, vertical six-level menu, keyboard navigation, focus management, and dismissal.
- `app/page.tsx`: active-conversation checks around asynchronous refreshes.
- `lib/storage.ts`: atomic option patches to history and index, draft creation, and protection against stale full saves replacing stored overrides.
- `lib/conversationIndex.ts`: option metadata in summaries.

The existing IndexedDB schema version remains 4. Older conversations inherit preset defaults until an override is chosen.

## Verification

Validated on 2026-12-06:

- `npm test`: 137 tests passed. Coverage includes field precedence, all reasoning levels, omission for `none`, conversation-specific thinking switch overrides, custom parameter preservation, Responses normalization, audio parameters, and direct/proxy request bodies.
- Storage regression tests cover explicit `false`/`none`, summaries, independent conversations, draft creation, stale completion snapshots, concurrent message/title/option updates, and databases with or without a summary index.
- `npm run lint`: 0 errors. `npx tsc --noEmit` and `npm run build` passed.
- Isolated Chrome checks passed on development and production pages using synthetic history, intercepted SSE responses, and simulated microphone streams. They cover default values, history selection and reload, preset changes, empty-draft persistence, edits during generation, regeneration, outgoing parameters, delayed save refreshes, call cleanup, late microphone initialization, and desktop/mobile layout.
- Toolbar checks cover the collapsed current value, one-click access to all six levels in a vertical menu, keyboard navigation, dismissal, persisted choices, and desktop, 390 px, and 320 px layouts.

To verify manually, change both controls, switch conversations, reopen history after refresh, change presets, and send or regenerate a message. Confirm that the selected values reach the outgoing request and that preset definitions keep their original values.
