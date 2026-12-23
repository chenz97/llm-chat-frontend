'use client';

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import {
  AudioRecord,
  Conversation,
  ConversationOptions,
  ChatMessage,
  ApiConfig,
  AssistantPreset,
  ChatCompletionRequest,
  ProviderMetadata,
  ReasoningDetail,
  RequestApi,
  ResponsesRequest,
  TokenUsage,
  UrlCitation,
  WebSearchCall,
} from '@/types';
import {
  saveConversation,
  updateConversationMessages,
  updateConversationOptions,
  generateId,
  getApiConfig,
  getAssistantPreset,
  getAssistantPresets,
} from '@/lib/storage';
import {
  streamChatCompletion,
  convertToOpenAIMessages,
  mergeReasoningDetails,
} from '@/lib/api';
import {
  buildResponsesRequest,
  captureResponsesHistory,
  editMessageHistory,
  responsesOutputText,
} from '@/lib/responsesRequest';
import {
  buildAudioChatCompletionRequest,
  buildTextAudioChatCompletionRequest,
  sendAudioChatCompletion,
} from '@/lib/audioChat';
import { parseChatDeepLinkAction } from '@/lib/chatDeepLink';
import { arrayBufferToBase64, createAudioPlaybackBlob } from '@/lib/audioPlayback';
import { createRawResponseCapture } from '@/lib/rawResponse';
import { finishWebSearchCalls } from '@/lib/webSearchActivity';
import {
  getConversationOptions,
  normalizeRequestParameters,
  resolveReasoningEffort,
  resolveWebSearchEnabled,
} from '@/lib/conversationOptions';
import {
  resolveSpeechDurationMs,
  resolveTrimmedFrameCount,
  shouldDecodeBeforeUpload,
} from '@/lib/audioTrim';
import {
  calculatePcmDurationMs,
  float32PcmToWavBuffer,
  shouldSubmitVadSegment,
  VAD_REDEMPTION_MS,
} from '@/lib/audioSegment';
import { convertImagesToBase64, validateImageFile } from '@/lib/imageUtils';
import MessageList from './MessageList';
import PresetQuickSwitch from './PresetQuickSwitch';
import ReasoningEffortSelector from './ReasoningEffortSelector';
import { ArrowDown, ArrowUp, AudioLines, Globe, ImagePlus, PhoneOff, Sparkles, Square, X } from 'lucide-react';

interface ChatInterfaceProps {
  conversation: Conversation | null;
  onConversationUpdate: (conversationId?: string) => void | Promise<void>;
  onPresetChange: (id: string | undefined) => void;
}

const normalizeRequestApi = (value?: RequestApi): RequestApi => (
  value === 'responses' ? 'responses' : 'chat_completions'
);

type CallStatus = 'idle' | 'listening' | 'recording' | 'waiting_for_model' | 'playing_model_audio' | 'error';
type AudioContextWindow = Window & typeof globalThis & {
  webkitAudioContext?: typeof AudioContext;
};
type MicVadInstance = {
  start?: () => Promise<void>;
  pause: () => Promise<void>;
  destroy: () => Promise<void>;
};

const SILENCE_SUBMIT_MS = 3000;
const AUDIO_LEVEL_INTERVAL_MS = 120;
const SPEECH_LEVEL_THRESHOLD = 0.035;
const VAD_SAMPLE_RATE = 16000;
const VAD_ASSET_PATH = '/vad/';
const VAD_PRE_SPEECH_PAD_MS = 800;
const VAD_MIN_SPEECH_MS = 250;

const isAudioModel = (model: string) => model.toLowerCase().includes('audio');

const mergeProviderMetadata = (
  current: ProviderMetadata | undefined,
  next: Partial<ProviderMetadata>
): ProviderMetadata => {
  const usageDetails = {
    ...(current?.usageDetails ?? {}),
    ...(next.usageDetails ?? {}),
  };

  return {
    ...current,
    ...next,
    ...(Object.keys(usageDetails).length > 0 ? { usageDetails } : {}),
  };
};

export default function ChatInterface({
  conversation,
  onConversationUpdate,
  onPresetChange,
}: ChatInterfaceProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [draftImages, setDraftImages] = useState<string[]>([]);
  const [isProcessingImages, setIsProcessingImages] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [apiConfig, setApiConfig] = useState<ApiConfig | null>(null);
  const [assistantPreset, setAssistantPreset] = useState<AssistantPreset | null>(null);
  const [presets, setPresets] = useState<AssistantPreset[]>([]);
  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);
  const [isCallMode, setIsCallMode] = useState(false);
  const [callStatus, setCallStatus] = useState<CallStatus>('idle');
  const [callStatusMessage, setCallStatusMessage] = useState('');
  const [conversationOptions, setConversationOptions] = useState<ConversationOptions>(
    () => getConversationOptions(conversation)
  );
  const [optionsError, setOptionsError] = useState<string | null>(null);

  const conversationOptionsRef = useRef<ConversationOptions>(conversationOptions);
  const optionsConversationIdRef = useRef<string | null>(conversation?.id ?? null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageProcessingCountRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  const streamingMessagesRef = useRef<{ conversationId: string; messages: ChatMessage[]; updatedAt: number } | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const autoScrollEnabledRef = useRef(true);
  const previousConversationIdRef = useRef<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const streamingConversationIdRef = useRef<string | null>(null);
  const streamingAssistantMessageIdRef = useRef<string | null>(null);
  const isStreamingRef = useRef(false);
  const streamWasBackgroundedRef = useRef(false);
  const lastPersistAtRef = useRef(0);
  const persistTimerRef = useRef<number | null>(null);
  const persistInFlightRef = useRef(false);
  const pendingPersistRef = useRef<{ id: string; messages: ChatMessage[] } | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const deepLinkActionHandledRef = useRef(false);
  const submitPromptRef = useRef<(promptText: string) => Promise<void>>(async () => {});
  const submitAudioTurnRef = useRef<(audioRecord: AudioRecord) => Promise<void>>(async () => {});
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioLevelTimerRef = useRef<number | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingStartedAtRef = useRef<number | null>(null);
  const silenceStartedAtRef = useRef<number | null>(null);
  const recordingEffectiveDurationMsRef = useRef<number | null>(null);
  const isCallModeRef = useRef(false);
  const callSessionIdRef = useRef(0);
  const callStatusRef = useRef<CallStatus>('idle');
  const callAbortControllerRef = useRef<AbortController | null>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const finishPlaybackRef = useRef<(() => void) | null>(null);
  const micVadRef = useRef<MicVadInstance | null>(null);
  const releaseCallResourcesRef = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    textarea.style.height = 'auto';
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [input, conversation?.id, apiConfig?.id]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    isCallModeRef.current = isCallMode;
  }, [isCallMode]);

  useEffect(() => {
    callStatusRef.current = callStatus;
  }, [callStatus]);

  useEffect(() => {
    let cancelled = false;
    const stateSyncTimers: number[] = [];
    const scheduleStateSync = (syncState: () => void) => {
      const timer = window.setTimeout(() => {
        if (!cancelled) {
          syncState();
        }
      }, 0);
      stateSyncTimers.push(timer);
    };

    const conversationId = conversation?.id ?? null;
    if (optionsConversationIdRef.current !== conversationId) {
      releaseCallResourcesRef.current();
      callStatusRef.current = 'idle';
      scheduleStateSync(() => {
        setIsCallMode(false);
        setCallStatus('idle');
        setCallStatusMessage('');
      });
      optionsConversationIdRef.current = conversationId;
      const nextOptions = getConversationOptions(conversation);
      conversationOptionsRef.current = nextOptions;
    }
    scheduleStateSync(() => {
      setConversationOptions(conversationOptionsRef.current);
      setOptionsError(null);
    });

    if (conversation) {
      const hasActiveStream = streamingConversationIdRef.current === conversation.id && isStreamingRef.current;
      scheduleStateSync(() => {
        const liveMessages = streamingMessagesRef.current;
        setMessages(liveMessages?.conversationId === conversation.id
          && (hasActiveStream || liveMessages.updatedAt >= conversation.updatedAt)
          ? liveMessages.messages
          : conversation.messages);
      });

      const loadConfig = async () => {
        const [config, preset] = await Promise.all([
          getApiConfig(conversation.apiConfigId),
          conversation.assistantPresetId ? getAssistantPreset(conversation.assistantPresetId) : null,
        ]);
        if (!cancelled) {
          setAssistantPreset(preset ?? null);
          setApiConfig(config || null);
        }
      };
      void loadConfig();
    } else {
      scheduleStateSync(() => {
        setMessages([]);
        setApiConfig(null);
        setAssistantPreset(null);
      });
    }

    activeConversationIdRef.current = conversationId;

    if (!conversation) {
      scheduleStateSync(() => {
        setMessages([]);
        setApiConfig(null);
        setAssistantPreset(null);
        setIsLoading(false);
      });
      previousConversationIdRef.current = null;
      return () => {
        cancelled = true;
        stateSyncTimers.forEach((timer) => window.clearTimeout(timer));
      };
    }

    if (conversationId !== previousConversationIdRef.current) {
      autoScrollEnabledRef.current = true;
      scheduleStateSync(() => {
        setIsAutoScrollEnabled(true);
      });
      previousConversationIdRef.current = conversationId;
    }

    if (
      streamingConversationIdRef.current === conversation.id
      && isStreamingRef.current
    ) {
      scheduleStateSync(() => {
        setIsLoading(true);
      });
    } else {
      scheduleStateSync(() => {
        setIsLoading(false);
      });
    }
    return () => {
      cancelled = true;
      stateSyncTimers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [conversation]);

  useEffect(() => {
    let cancelled = false;
    const reloadPreset = async () => {
      const preset = conversation?.assistantPresetId
        ? await getAssistantPreset(conversation.assistantPresetId)
        : null;
      if (!cancelled) {
        setAssistantPreset(preset || null);
      }
    };

    window.addEventListener('settingsUpdated', reloadPreset);
    return () => {
      cancelled = true;
      window.removeEventListener('settingsUpdated', reloadPreset);
    };
  }, [conversation?.assistantPresetId]);

  useEffect(() => {
    let cancelled = false;
    const loadPresets = async () => {
      const nextPresets = await getAssistantPresets();
      if (!cancelled) setPresets(nextPresets);
    };

    void loadPresets();
    window.addEventListener('settingsUpdated', loadPresets);
    return () => {
      cancelled = true;
      window.removeEventListener('settingsUpdated', loadPresets);
    };
  }, []);

  function scrollToBottom(behavior: ScrollBehavior = 'smooth') {
    const container = scrollContainerRef.current;
    if (!container) return;

    const maxScrollTop = container.scrollHeight - container.clientHeight;
    container.scrollTo({ top: Math.max(0, maxScrollTop), behavior });
  }

  useEffect(() => {
    if (autoScrollEnabledRef.current) {
      scrollToBottom(isStreamingRef.current ? 'auto' : 'smooth');
    }
  }, [messages]);

  const handleScroll = () => {
    const container = scrollContainerRef.current;
    // Scrolling the empty screen must not turn off following for the first reply.
    if (!container || messages.length === 0) return;

    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const shouldAutoScroll = distanceFromBottom <= 80;

    if (shouldAutoScroll !== autoScrollEnabledRef.current) {
      autoScrollEnabledRef.current = shouldAutoScroll;
      setIsAutoScrollEnabled(shouldAutoScroll);
    }
  };

  const handleJumpToBottom = () => {
    autoScrollEnabledRef.current = true;
    setIsAutoScrollEnabled(true);
    scrollToBottom('auto');
  };

  const callStatusLabel = (() => {
    switch (callStatus) {
      case 'listening':
        return '正在听用户说话';
      case 'recording':
        return '正在录制用户语音';
      case 'waiting_for_model':
        return '正在等待模型回复';
      case 'playing_model_audio':
        return '正在播放模型回复';
      case 'error':
        return '通话出错';
      default:
        return '';
    }
  })();

  const callStatusHint = callStatusMessage || callStatusLabel;

  const appendDraftImages = async (files: File[]) => {
    const validFiles = files.filter((file) => validateImageFile(file));
    if (validFiles.length === 0) {
      return;
    }

    imageProcessingCountRef.current += 1;
    setIsProcessingImages(true);
    try {
      const base64Images = await convertImagesToBase64(validFiles);
      setDraftImages((currentImages) => currentImages.concat(base64Images));
    } finally {
      imageProcessingCountRef.current -= 1;
      setIsProcessingImages(imageProcessingCountRef.current > 0);
    }
  };

  const updateMessageById = (
    currentMessages: ChatMessage[],
    messageId: string,
    updater: (message: ChatMessage) => ChatMessage
  ) => currentMessages.map((message) => (
    message.id === messageId ? updater(message) : message
  ));

  const flushPendingPersist = useCallback(async (): Promise<void> => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (persistInFlightRef.current) return;
    const pending = pendingPersistRef.current;
    if (!pending) {
      persistTimerRef.current = null;
      return;
    }

    pendingPersistRef.current = null;
    persistTimerRef.current = null;
    persistInFlightRef.current = true;
    try {
      await updateConversationMessages(pending.id, pending.messages);
    } finally {
      persistInFlightRef.current = false;
      lastPersistAtRef.current = Date.now();
      if (pendingPersistRef.current && persistTimerRef.current === null) {
        persistTimerRef.current = window.setTimeout(() => void flushPendingPersist(), 400);
      }
    }
  }, []);

  const persistStreamMessages = (conversationId: string, messagesToPersist: ChatMessage[]) => {
    pendingPersistRef.current = { id: conversationId, messages: messagesToPersist };
    if (persistInFlightRef.current) return;

    const now = Date.now();
    if (now - lastPersistAtRef.current > 400) {
      void flushPendingPersist();
      return;
    }

    if (persistTimerRef.current === null) {
      const delay = Math.max(120, 400 - (now - lastPersistAtRef.current));
      persistTimerRef.current = window.setTimeout(() => {
        void flushPendingPersist();
      }, delay);
    }
  };

  const clearPersistQueue = () => {
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    pendingPersistRef.current = null;
  };

  const resetStreamingState = () => {
    abortControllerRef.current = null;
    isStreamingRef.current = false;
    streamingConversationIdRef.current = null;
    streamingAssistantMessageIdRef.current = null;
    streamWasBackgroundedRef.current = false;
  };

  const persistFinalConversation = async (
    conversationToPersist: Conversation,
    conversationId: string
  ) => {
    const didSave = await saveConversation(conversationToPersist);
    if (didSave) {
      await onConversationUpdate(conversationId);
    }
    window.dispatchEvent(new Event('conversationsUpdated'));
  };

  const updateOptions = (nextOptions: ConversationOptions) => {
    if (!conversation) return;

    const previousOptions = conversationOptionsRef.current;
    const mergedOptions = { ...previousOptions, ...nextOptions };
    const conversationId = conversation.id;
    conversationOptionsRef.current = mergedOptions;
    setConversationOptions(mergedOptions);
    setOptionsError(null);

    const handleSaveFailure = () => {
      if (
        conversationOptionsRef.current === mergedOptions
        && optionsConversationIdRef.current === conversationId
      ) {
        conversationOptionsRef.current = previousOptions;
        setConversationOptions(previousOptions);
        setOptionsError('Could not save settings. Please try again.');
      }
    };

    void (async () => {
      try {
        const didSave = await updateConversationOptions(
          conversationId,
          mergedOptions,
          conversation
        );
        if (!didSave) {
          handleSaveFailure();
          return;
        }

        await onConversationUpdate(conversationId);
        window.dispatchEvent(new Event('conversationsUpdated'));
      } catch (error) {
        console.error('Error saving conversation options:', error);
        handleSaveFailure();
      }
    })();
  };

  const pauseVadListening = async () => {
    const vad = micVadRef.current;
    if (!vad) return;

    try {
      await vad.pause();
    } catch (error) {
      console.error('Failed to pause VAD listening:', error);
    }
  };

  const resumeVadListening = async (): Promise<boolean> => {
    const vad = micVadRef.current;
    const callSessionId = callSessionIdRef.current;
    if (!isCallModeRef.current) return false;
    if (!vad) return true;

    try {
      await vad.start?.();
      return callSessionId === callSessionIdRef.current && isCallModeRef.current;
    } catch (error) {
      if (callSessionId !== callSessionIdRef.current) return false;
      console.error('Failed to resume VAD listening:', error);
      stopCallModeAfterError('语音检测恢复失败');
      return false;
    }
  };

  const playAssistantAudioAndResume = async (audioRecord?: AudioRecord) => {
    const callSessionId = callSessionIdRef.current;
    if (!audioRecord) {
      if (isCallModeRef.current) {
        const didResume = await resumeVadListening();
        if (didResume && callSessionId === callSessionIdRef.current) {
          setCallState('listening', '正在听用户说话');
        }
      }
      return;
    }

    if (isCallModeRef.current) {
      setCallState('playing_model_audio', '正在播放模型回复');
    }
    stopPlaybackAudio();

    await new Promise<void>((resolve) => {
      const url = URL.createObjectURL(createAudioPlaybackBlob(audioRecord));
      const audio = new Audio(url);
      playbackAudioRef.current = audio;
      const finish = () => {
        if (playbackAudioRef.current === audio) {
          playbackAudioRef.current = null;
          finishPlaybackRef.current = null;
        }
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        URL.revokeObjectURL(url);
        resolve();
      };
      finishPlaybackRef.current = finish;
      audio.onended = finish;
      audio.onerror = finish;
      void audio.play().catch((error) => {
        console.error('Failed to play assistant audio:', error);
        finish();
      });
    });

    if (isCallModeRef.current && callSessionId === callSessionIdRef.current) {
      const didResume = await resumeVadListening();
      if (didResume && callSessionId === callSessionIdRef.current) {
        setCallState('listening', '正在听用户说话');
      }
    }
  };

  const submitAudioTurn = async (audioRecord: AudioRecord) => {
    if (!conversation || !isCallModeRef.current || activeConversationIdRef.current !== conversation.id) return;

    const callSessionId = callSessionIdRef.current;
    const requestConversationOptions = { ...conversationOptionsRef.current };
    let resolvedApiConfig: ApiConfig | null = apiConfig;
    if (!resolvedApiConfig || resolvedApiConfig.id !== conversation.apiConfigId) {
      resolvedApiConfig = (await getApiConfig(conversation.apiConfigId)) || null;
    }
    if (callSessionId !== callSessionIdRef.current) return;
    if (!resolvedApiConfig) {
      stopCallModeAfterError('API configuration not found');
      return;
    }

    let resolvedPreset: AssistantPreset | null = assistantPreset;
    if (conversation.assistantPresetId) {
      if (!resolvedPreset || resolvedPreset.id !== conversation.assistantPresetId) {
        resolvedPreset = (await getAssistantPreset(conversation.assistantPresetId)) || null;
      }
    } else {
      resolvedPreset = null;
    }

    if (callSessionId !== callSessionIdRef.current || activeConversationIdRef.current !== conversation.id) return;

    const conversationId = conversation.id;
    const baseMessages = messagesRef.current;
    const userMessage: ChatMessage = {
      id: generateId(),
      role: 'user',
      content: '',
      audioRecords: [audioRecord],
      timestamp: Date.now(),
    };
    const messagesWithUser = [...baseMessages, userMessage];
    const pendingConversation: Conversation = {
      ...conversation,
      ...requestConversationOptions,
      messages: messagesWithUser,
      title: resolveTitle(messagesWithUser, 'Voice call'),
      updatedAt: Date.now(),
    };

    messagesRef.current = messagesWithUser;
    if (activeConversationIdRef.current === conversationId) {
      setMessages(messagesWithUser);
    }
    await persistFinalConversation(pendingConversation, conversationId);

    if (!isCallModeRef.current || callSessionId !== callSessionIdRef.current) return;

    setCallState('waiting_for_model', '正在等待模型回复');
    callAbortControllerRef.current = new AbortController();

    const model = conversation.modelIdOverride
      || resolvedPreset?.modelId
      || resolvedApiConfig.models[0]
      || 'gpt-3.5-turbo';

    const request = buildAudioChatCompletionRequest({
      model,
      messages: baseMessages,
      currentUserAudio: audioRecord,
      systemPrompt: resolvedPreset?.systemPrompt,
      parameters: normalizeRequestParameters(
        'chat_completions',
        resolvedPreset?.parameters,
        requestConversationOptions
      ),
    });

    try {
      const response = await sendAudioChatCompletion(
        resolvedApiConfig.baseUrl,
        resolvedApiConfig.apiKey,
        request,
        {
          signal: callAbortControllerRef.current.signal,
          useVercelServerProxy: resolvedPreset?.useVercelServerProxy === true,
        }
      );
      if (callSessionId !== callSessionIdRef.current) return;

      const assistantMessage: ChatMessage = {
        id: generateId(),
        role: 'assistant',
        content: response.content,
        audioRecords: response.audio ? [response.audio] : undefined,
        rawResponse: response.rawResponse,
        usage: response.usage,
        timestamp: Date.now(),
      };
      const finalMessages = [...messagesWithUser, assistantMessage];
      messagesRef.current = finalMessages;
      if (activeConversationIdRef.current === conversationId) {
        setMessages(finalMessages);
      }

      await persistFinalConversation({
        ...conversation,
        ...requestConversationOptions,
        messages: finalMessages,
        title: resolveTitle(finalMessages, 'Voice call'),
        updatedAt: Date.now(),
      }, conversationId);

      if (callSessionId === callSessionIdRef.current) {
        await playAssistantAudioAndResume(response.audio);
      }
    } catch (error) {
      if (callSessionId !== callSessionIdRef.current) return;
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      const normalizedError = error instanceof Error ? error : new Error('Unknown audio request error');
      console.error('Audio call error:', normalizedError);
      stopCallModeAfterError(normalizedError.message);
    } finally {
      if (callSessionId === callSessionIdRef.current) {
        callAbortControllerRef.current = null;
      }
    }
  };

  useEffect(() => {
    submitAudioTurnRef.current = submitAudioTurn;
  });

  const startTextAudioResponse = async (baseMessages: ChatMessage[], titleSeed?: string) => {
    if (!conversation) return;

    const requestConversationOptions = { ...conversationOptionsRef.current };
    let resolvedApiConfig: ApiConfig | null = apiConfig;
    if (!resolvedApiConfig || resolvedApiConfig.id !== conversation.apiConfigId) {
      resolvedApiConfig = (await getApiConfig(conversation.apiConfigId)) || null;
    }
    if (!resolvedApiConfig) return;

    let resolvedPreset: AssistantPreset | null = assistantPreset;
    if (conversation.assistantPresetId) {
      if (!resolvedPreset || resolvedPreset.id !== conversation.assistantPresetId) {
        resolvedPreset = (await getAssistantPreset(conversation.assistantPresetId)) || null;
      }
    } else {
      resolvedPreset = null;
    }

    const conversationId = conversation.id;
    const model = conversation.modelIdOverride
      || resolvedPreset?.modelId
      || resolvedApiConfig.models[0]
      || 'gpt-3.5-turbo';
    const request = buildTextAudioChatCompletionRequest({
      model,
      messages: baseMessages,
      systemPrompt: resolvedPreset?.systemPrompt,
      parameters: normalizeRequestParameters(
        'chat_completions',
        resolvedPreset?.parameters,
        requestConversationOptions
      ),
    });

    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();
    setIsLoading(true);

    try {
      const response = await sendAudioChatCompletion(
        resolvedApiConfig.baseUrl,
        resolvedApiConfig.apiKey,
        request,
        {
          signal: abortControllerRef.current.signal,
          useVercelServerProxy: resolvedPreset?.useVercelServerProxy === true,
        }
      );

      const assistantMessage: ChatMessage = {
        id: generateId(),
        role: 'assistant',
        content: response.content,
        audioRecords: response.audio ? [response.audio] : undefined,
        rawResponse: response.rawResponse,
        usage: response.usage,
        providerMetadata: response.provider ? { provider: response.provider } : undefined,
        timestamp: Date.now(),
      };
      const finalMessages = [...baseMessages, assistantMessage];
      messagesRef.current = finalMessages;
      if (activeConversationIdRef.current === conversationId) {
        setMessages(finalMessages);
      }
      await persistFinalConversation({
        ...conversation,
        ...requestConversationOptions,
        messages: finalMessages,
        title: resolveTitle(finalMessages, titleSeed),
        updatedAt: Date.now(),
      }, conversationId);

      if (response.audio) {
        await playAssistantAudioAndResume(response.audio);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      const normalizedError = error instanceof Error ? error : new Error('Unknown audio request error');
      const assistantMessage: ChatMessage = {
        id: generateId(),
        role: 'assistant',
        content: '',
        streamState: 'error',
        streamError: `请求发送失败。${normalizedError.message}`,
        timestamp: Date.now(),
      };
      const finalMessages = [...baseMessages, assistantMessage];
      messagesRef.current = finalMessages;
      if (activeConversationIdRef.current === conversationId) {
        setMessages(finalMessages);
      }
      await persistFinalConversation({
        ...conversation,
        ...requestConversationOptions,
        messages: finalMessages,
        title: resolveTitle(finalMessages, titleSeed),
        updatedAt: Date.now(),
      }, conversationId);
    } finally {
      abortControllerRef.current = null;
      if (activeConversationIdRef.current === conversationId) {
        setIsLoading(false);
      }
    }
  };

  const startRecordingSegment = () => {
    const stream = mediaStreamRef.current;
    if (!stream || callStatusRef.current !== 'listening') return;

    const callSessionId = callSessionIdRef.current;
    recordedChunksRef.current = [];
    recordingStartedAtRef.current = Date.now();
    silenceStartedAtRef.current = null;

    const mimeType = MediaRecorder.isTypeSupported('audio/wav')
      ? 'audio/wav'
      : (MediaRecorder.isTypeSupported('audio/mpeg') ? 'audio/mpeg' : '');
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    mediaRecorderRef.current = recorder;
    recorder.ondataavailable = (event) => {
      if (callSessionId !== callSessionIdRef.current) return;
      if (event.data.size > 0) {
        recordedChunksRef.current.push(event.data);
      }
    };
    recorder.onstop = () => {
      if (callSessionId !== callSessionIdRef.current) return;
      const chunks = recordedChunksRef.current;
      recordedChunksRef.current = [];
      const stoppedAt = Date.now();
      const startedAt = recordingStartedAtRef.current ?? stoppedAt;
      const effectiveDurationMs = recordingEffectiveDurationMsRef.current
        ?? resolveSpeechDurationMs({
          recordingStartedAt: startedAt,
          silenceStartedAt: silenceStartedAtRef.current,
          stoppedAt,
        });
      recordingStartedAtRef.current = null;
      silenceStartedAtRef.current = null;
      recordingEffectiveDurationMsRef.current = null;

      if (!isCallModeRef.current || callSessionId !== callSessionIdRef.current || chunks.length === 0) {
        return;
      }

      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/wav' });
      if (blob.size === 0) {
        setCallState('listening', '正在听用户说话');
        return;
      }

      void createUserAudioRecord(blob, effectiveDurationMs)
        .then((record) => {
          if (callSessionId === callSessionIdRef.current) return submitAudioTurnRef.current(record);
        })
        .catch((error) => {
          if (callSessionId !== callSessionIdRef.current) return;
          console.error('Failed to create user audio record:', error);
          stopCallModeAfterError('录音保存失败');
        });
    };

    recorder.start();
    setCallState('recording', '正在录制用户语音');
  };

  const finishRecordingSegment = () => {
    if (callStatusRef.current !== 'recording') return;
    const startedAt = recordingStartedAtRef.current ?? Date.now();
    recordingEffectiveDurationMsRef.current = resolveSpeechDurationMs({
      recordingStartedAt: startedAt,
      silenceStartedAt: silenceStartedAtRef.current,
      stoppedAt: Date.now(),
    });
    setCallState('waiting_for_model', '正在等待模型回复');
    stopRecorder();
  };

  const readAudioLevel = () => {
    const analyser = analyserRef.current;
    if (!analyser || !isCallModeRef.current) return;

    const samples = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) {
      const centered = (sample - 128) / 128;
      sum += centered * centered;
    }
    const rms = Math.sqrt(sum / samples.length);

    if (callStatusRef.current === 'listening' && rms >= SPEECH_LEVEL_THRESHOLD) {
      startRecordingSegment();
      return;
    }

    if (callStatusRef.current !== 'recording') {
      return;
    }

    if (rms >= SPEECH_LEVEL_THRESHOLD) {
      silenceStartedAtRef.current = null;
      return;
    }

    if (silenceStartedAtRef.current === null) {
      silenceStartedAtRef.current = Date.now();
      return;
    }

    if (Date.now() - silenceStartedAtRef.current >= SILENCE_SUBMIT_MS) {
      finishRecordingSegment();
    }
  };

  const startFallbackAudioLevelMode = async (callSessionId: number, statusMessage = '正在听用户说话') => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (callSessionId !== callSessionIdRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const audioWindow = window as AudioContextWindow;
    const AudioContextClass = audioWindow.AudioContext || audioWindow.webkitAudioContext;
    if (!AudioContextClass) {
      throw new Error('AudioContext is not available');
    }
    const audioContext = new AudioContextClass();
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);

    mediaStreamRef.current = stream;
    audioContextRef.current = audioContext;
    analyserRef.current = analyser;
    isCallModeRef.current = true;
    setIsCallMode(true);
    setCallState('listening', statusMessage);
    audioLevelTimerRef.current = window.setInterval(() => {
      if (callSessionId === callSessionIdRef.current) readAudioLevel();
    }, AUDIO_LEVEL_INTERVAL_MS);
  };

  const createUserAudioRecordFromPcm = (
    samples: Float32Array,
    sampleRate: number
  ): AudioRecord => ({
    id: generateId(),
    role: 'user',
    mimeType: 'audio/wav',
    format: 'wav',
    data: arrayBufferToBase64(float32PcmToWavBuffer(samples, sampleRate)),
    durationMs: calculatePcmDurationMs(samples, sampleRate),
    createdAt: Date.now(),
  });

  const startVadCallMode = async (callSessionId: number) => {
    const { MicVAD } = await import('@ricky0123/vad-web');
    if (callSessionId !== callSessionIdRef.current) return;
    const vad = await MicVAD.new({
      model: 'v5',
      baseAssetPath: VAD_ASSET_PATH,
      onnxWASMBasePath: VAD_ASSET_PATH,
      startOnLoad: false,
      preSpeechPadMs: VAD_PRE_SPEECH_PAD_MS,
      redemptionMs: VAD_REDEMPTION_MS,
      minSpeechMs: VAD_MIN_SPEECH_MS,
      submitUserSpeechOnPause: false,
      getStream: async () => {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (callSessionId !== callSessionIdRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          throw new DOMException('Call ended', 'AbortError');
        }
        return stream;
      },
      onSpeechStart: () => {
        if (callSessionId !== callSessionIdRef.current || !isCallModeRef.current || callStatusRef.current !== 'listening') return;
        setCallState('recording', '正在录制用户语音');
      },
      onSpeechEnd: (audio: Float32Array) => {
        if (callSessionId !== callSessionIdRef.current || !isCallModeRef.current || callStatusRef.current !== 'recording') return;

        if (!shouldSubmitVadSegment(audio, VAD_SAMPLE_RATE)) {
          setCallState('listening', '正在听用户说话');
          return;
        }

        setCallState('waiting_for_model', '正在等待模型回复');
        void pauseVadListening();
        void Promise.resolve(createUserAudioRecordFromPcm(audio, VAD_SAMPLE_RATE))
          .then((record) => {
            if (callSessionId === callSessionIdRef.current) return submitAudioTurnRef.current(record);
          })
          .catch((error) => {
            if (callSessionId !== callSessionIdRef.current) return;
            console.error('Failed to create VAD user audio record:', error);
            stopCallModeAfterError('录音保存失败');
          });
      },
      onVADMisfire: () => {
        if (callSessionId !== callSessionIdRef.current || !isCallModeRef.current || callStatusRef.current !== 'recording') return;
        setCallState('listening', '正在听用户说话');
      },
    });

    if (callSessionId !== callSessionIdRef.current) {
      await vad.destroy().catch(() => {});
      return;
    }
    micVadRef.current = vad;
    isCallModeRef.current = true;
    setIsCallMode(true);
    setCallState('listening', '正在听用户说话');
    try {
      await vad.start?.();
    } catch (error) {
      if (callSessionId !== callSessionIdRef.current) return;
      micVadRef.current = null;
      isCallModeRef.current = false;
      setIsCallMode(false);
      await vad.destroy().catch(() => {});
      throw error;
    }
  };

  const startCallMode = async () => {
    if (isCallModeRef.current || !conversation || isLoading) return;

    const callSessionId = ++callSessionIdRef.current;
    try {
      await startVadCallMode(callSessionId);
    } catch (error) {
      if (callSessionId !== callSessionIdRef.current) return;
      console.error('Failed to start VAD call mode, falling back to audio level detection:', error);
      try {
        await startFallbackAudioLevelMode(callSessionId, '正在听用户说话（VAD 不可用，已使用音量检测）');
      } catch (fallbackError) {
        if (callSessionId !== callSessionIdRef.current) return;
        console.error('Failed to start call mode:', fallbackError);
        isCallModeRef.current = true;
        setIsCallMode(true);
        stopCallModeAfterError('无法访问麦克风，请检查浏览器权限');
      }
    }
  };

  const stopCallMode = () => {
    releaseCallResources();
    isCallModeRef.current = false;
    setIsCallMode(false);
    setCallState('idle', '');
  };

  const stopStreaming = (reason: 'stopped' | 'error' = 'stopped', streamError?: string) => {
    abortControllerRef.current?.abort();
    clearPersistQueue();

    if (conversation && streamingAssistantMessageIdRef.current) {
      const liveMessages = streamingMessagesRef.current;
      const finalMessages = updateMessageById(
        liveMessages?.conversationId === conversation.id ? liveMessages.messages : messagesRef.current,
        streamingAssistantMessageIdRef.current,
        (message) => ({
          ...message,
          streamState: reason,
          streamError,
          webSearchCalls: finishWebSearchCalls(message.webSearchCalls ?? [], reason === 'error' ? 'failed' : 'stopped'),
        })
      );

      messagesRef.current = finalMessages;
      streamingMessagesRef.current = { conversationId: conversation.id, messages: finalMessages, updatedAt: Date.now() };
      if (activeConversationIdRef.current === conversation.id) {
        setMessages(finalMessages);
      }

      const updatedConversation: Conversation = {
        ...conversation,
        ...conversationOptionsRef.current,
        messages: finalMessages,
        updatedAt: Date.now(),
      };

      resetStreamingState();
      void persistFinalConversation(updatedConversation, conversation.id);
    } else {
      resetStreamingState();
    }

    if (activeConversationIdRef.current === conversation?.id) {
      setIsLoading(false);
    }
  };

  const setCallState = (status: CallStatus, message = '') => {
    callStatusRef.current = status;
    setCallStatus(status);
    setCallStatusMessage(message);
  };

  const stopAudioLevelTimer = () => {
    if (audioLevelTimerRef.current !== null) {
      window.clearInterval(audioLevelTimerRef.current);
      audioLevelTimerRef.current = null;
    }
  };

  const stopPlaybackAudio = () => {
    finishPlaybackRef.current?.();
  };

  const stopRecorder = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    mediaRecorderRef.current = null;
  };

  const releaseCallResources = () => {
    callSessionIdRef.current += 1;
    isCallModeRef.current = false;
    stopAudioLevelTimer();
    stopPlaybackAudio();
    callAbortControllerRef.current?.abort();
    callAbortControllerRef.current = null;

    const vad = micVadRef.current;
    micVadRef.current = null;
    if (vad) {
      void vad.pause()
        .catch(() => {})
        .then(() => vad.destroy())
        .catch(() => {});
    }

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    mediaRecorderRef.current = null;

    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;

    void audioContextRef.current?.close().catch(() => {});
    audioContextRef.current = null;
    analyserRef.current = null;
    recordedChunksRef.current = [];
    recordingStartedAtRef.current = null;
    silenceStartedAtRef.current = null;
    recordingEffectiveDurationMsRef.current = null;
  };

  const stopCallModeAfterError = (message: string) => {
    releaseCallResources();
    isCallModeRef.current = false;
    setIsCallMode(false);
    setCallState('error', message);
  };

  useEffect(() => {
    releaseCallResourcesRef.current = releaseCallResources;
  });

  const writeString = (view: DataView, offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  const encodeAudioBufferToWav = (
    audioBuffer: AudioBuffer,
    maxDurationMs?: number
  ): ArrayBuffer => {
    const channelCount = audioBuffer.numberOfChannels;
    const sampleRate = audioBuffer.sampleRate;
    const bytesPerSample = 2;
    const frameCount = maxDurationMs !== undefined
      ? resolveTrimmedFrameCount(audioBuffer.length, sampleRate, maxDurationMs)
      : audioBuffer.length;
    const dataSize = frameCount * channelCount * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channelCount, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channelCount * bytesPerSample, true);
    view.setUint16(32, channelCount * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeString(view, 36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let frame = 0; frame < frameCount; frame += 1) {
      for (let channel = 0; channel < channelCount; channel += 1) {
        const sample = Math.max(-1, Math.min(1, audioBuffer.getChannelData(channel)[frame]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += bytesPerSample;
      }
    }

    return buffer;
  };

  const createUserAudioRecord = async (
    blob: Blob,
    durationMs: number
  ): Promise<AudioRecord> => {
    const sourceMimeType = blob.type || 'audio/wav';
    if (!shouldDecodeBeforeUpload(sourceMimeType)) {
      throw new Error(`Unsupported recording MIME type: ${sourceMimeType}`);
    }

    const decodeContext = new AudioContext();
    try {
      const audioBuffer = await decodeContext.decodeAudioData(await blob.arrayBuffer());
      const wavBuffer = encodeAudioBufferToWav(audioBuffer, durationMs);
      const data = arrayBufferToBase64(wavBuffer);

      return {
        id: generateId(),
        role: 'user',
        mimeType: 'audio/wav',
        format: 'wav',
        data,
        durationMs,
        createdAt: Date.now(),
      };
    } finally {
      await decodeContext.close();
    }
  };

  useEffect(() => {
    const flushForBackground = () => {
      if (!isStreamingRef.current) {
        return;
      }

      streamWasBackgroundedRef.current = true;
      void flushPendingPersist();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushForBackground();
      }
    };

    window.addEventListener('pagehide', flushForBackground);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', flushForBackground);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushPendingPersist]);

  useEffect(() => () => {
    releaseCallResourcesRef.current();
  }, []);

  const resolveTitle = (baseMessages: ChatMessage[], titleSeed?: string) => {
    if (!conversation || conversation.isTitleEdited || conversation.title !== 'New Conversation') {
      return conversation?.title || 'New Conversation';
    }

    const candidate = titleSeed?.trim()
      || baseMessages.slice().reverse().find((msg) => msg.role === 'user')?.content;

    return candidate ? candidate.slice(0, 50) : conversation.title;
  };

  const startAssistantResponse = async (baseMessages: ChatMessage[], titleSeed?: string) => {
    if (!conversation) return;

    const requestConversationOptions = { ...conversationOptionsRef.current };
    let resolvedApiConfig: ApiConfig | null = apiConfig;
    if (!resolvedApiConfig || resolvedApiConfig.id !== conversation.apiConfigId) {
      resolvedApiConfig = (await getApiConfig(conversation.apiConfigId)) || null;
    }
    if (!resolvedApiConfig) return;
    if (!apiConfig || apiConfig.id !== resolvedApiConfig.id) {
      setApiConfig(resolvedApiConfig);
    }

    const conversationId = conversation.id;
    abortControllerRef.current?.abort();
    abortControllerRef.current = new AbortController();
    const assistantMessageId = generateId();
    const assistantMessage: ChatMessage = {
      id: assistantMessageId,
      role: 'assistant',
      content: '',
      reasoning: '',
      providerMetadata: undefined,
      streamState: 'streaming',
      timestamp: Date.now(),
    };

    let streamMessages = [...baseMessages, assistantMessage];
    streamingMessagesRef.current = { conversationId, messages: streamMessages, updatedAt: Date.now() };
    let firstTokenTimestamp: number | null = null;

    setIsLoading(true);
    streamingConversationIdRef.current = conversationId;
    streamingAssistantMessageIdRef.current = assistantMessageId;
    isStreamingRef.current = true;
    streamWasBackgroundedRef.current = false;

    if (activeConversationIdRef.current === conversationId) {
      setMessages(streamMessages);
    }

    messagesRef.current = streamMessages;

    const pendingConversation: Conversation = {
      ...conversation,
      ...requestConversationOptions,
      messages: streamMessages,
      title: resolveTitle(baseMessages, titleSeed),
      updatedAt: Date.now(),
    };

    const didSavePending = await saveConversation(pendingConversation);
    if (didSavePending) {
      await onConversationUpdate(conversationId);
    }
    window.dispatchEvent(new Event('conversationsUpdated'));

    let resolvedPreset: AssistantPreset | null = assistantPreset;
    if (conversation.assistantPresetId) {
      if (!resolvedPreset || resolvedPreset.id !== conversation.assistantPresetId) {
        resolvedPreset = (await getAssistantPreset(conversation.assistantPresetId)) || null;
      }
    } else {
      resolvedPreset = null;
    }

    if (resolvedPreset && (!assistantPreset || assistantPreset.id !== resolvedPreset.id)) {
      setAssistantPreset(resolvedPreset);
    }

    if (
      !isStreamingRef.current
      || streamingConversationIdRef.current !== conversationId
      || streamingAssistantMessageIdRef.current !== assistantMessageId
    ) {
      return;
    }

    let accumulatedContent = '';
    let accumulatedReasoning = '';
    let latestUsage: TokenUsage | null = null;
    let responsesHistory: ChatMessage['responsesHistory'];
    let urlCitations: UrlCitation[] | undefined;
    let webSearchCalls: WebSearchCall[] = [];
    const diagnostics = createRawResponseCapture();

    const requestApi = normalizeRequestApi(resolvedPreset?.requestApi);
    const model = conversation.modelIdOverride
      || resolvedPreset?.modelId
      || resolvedApiConfig.models[0]
      || 'gpt-3.5-turbo';
    const requestParameters = normalizeRequestParameters(
      requestApi,
      resolvedPreset?.parameters,
      requestConversationOptions
    );
    let request: ChatCompletionRequest | ResponsesRequest;
    const responseOptions = {
      baseUrl: resolvedApiConfig.baseUrl,
      apiConfigId: resolvedApiConfig.id,
      conversationId,
      model,
      messages: baseMessages,
      systemPrompt: resolvedPreset?.systemPrompt,
      parameters: requestParameters,
    };
    if (requestApi === 'responses') {
      request = buildResponsesRequest(responseOptions);
    } else {
      const apiMessages = convertToOpenAIMessages(baseMessages);

      if (resolvedPreset?.systemPrompt) {
        apiMessages.unshift({
          role: 'system',
          content: resolvedPreset.systemPrompt,
        });
      }

      const chatRequest: ChatCompletionRequest = {
        model,
        messages: apiMessages,
        ...requestParameters,
      };

      const streamOptions = chatRequest.stream_options;
      chatRequest.stream_options = {
        ...(typeof streamOptions === 'object' && streamOptions !== null ? streamOptions : {}),
        include_usage: true,
      };

      request = chatRequest;
    }

    let accumulatedReasoningDetails: ReasoningDetail[] = [];
    let accumulatedProviderMetadata: ProviderMetadata | undefined = request.cache_control !== undefined
      ? { cacheControl: request.cache_control }
      : undefined;

    const updateStreamingAssistant = (updater: (message: ChatMessage) => ChatMessage) => {
      const liveMessages = streamingMessagesRef.current;
      streamMessages = updateMessageById(
        liveMessages?.conversationId === conversationId ? liveMessages.messages : streamMessages,
        assistantMessageId,
        updater
      );
      streamingMessagesRef.current = { conversationId, messages: streamMessages, updatedAt: Date.now() };
      messagesRef.current = streamMessages;

      if (activeConversationIdRef.current === conversationId) {
        setMessages(streamMessages);
      }

      persistStreamMessages(conversationId, streamMessages);
    };

    const buildFinalAssistantMessage = (
      streamState?: ChatMessage['streamState'],
      streamError?: string
    ): ChatMessage => ({
      ...assistantMessage,
      content: accumulatedContent,
      reasoning: accumulatedReasoning || undefined,
      reasoningDetails: accumulatedReasoningDetails.length > 0
        ? accumulatedReasoningDetails
        : undefined,
      responsesHistory: streamState ? undefined : responsesHistory,
      urlCitations,
      webSearchCalls: webSearchCalls.length > 0
        ? finishWebSearchCalls(webSearchCalls, streamState === 'error' ? 'failed' : 'incomplete')
        : undefined,
      rawResponse: diagnostics.value(),
      usage: latestUsage || undefined,
      providerMetadata: accumulatedProviderMetadata,
      ...(firstTokenTimestamp !== null ? { firstTokenTimestamp } : {}),
      streamState,
      streamError,
    });

    const finalizeStream = async (
      finalAssistantMessage: ChatMessage,
      shouldAbortActiveRequest = false
    ) => {
      if (shouldAbortActiveRequest) {
        abortControllerRef.current?.abort();
      }

      clearPersistQueue();

      const liveMessages = streamingMessagesRef.current;
      const finalMessages = updateMessageById(
        liveMessages?.conversationId === conversationId ? liveMessages.messages : streamMessages,
        assistantMessageId,
        () => finalAssistantMessage
      );
      streamingMessagesRef.current = { conversationId, messages: finalMessages, updatedAt: Date.now() };
      messagesRef.current = finalMessages;

      if (activeConversationIdRef.current === conversationId) {
        setMessages(finalMessages);
        setIsLoading(false);
      }

      resetStreamingState();

      const updatedConversation: Conversation = {
        ...conversation,
        messages: finalMessages,
        title: resolveTitle(baseMessages, titleSeed),
        updatedAt: Date.now(),
      };

      await persistFinalConversation(updatedConversation, conversationId);
    };

    try {
      await streamChatCompletion(
        resolvedApiConfig.baseUrl,
        resolvedApiConfig.apiKey,
        request,
        {
          onWebSearch: (calls) => {
            if (!isStreamingRef.current || streamingAssistantMessageIdRef.current !== assistantMessageId) return;
            webSearchCalls = calls;
            updateStreamingAssistant((message) => ({ ...message, webSearchCalls: calls }));
          },
          onCitations: (citations) => {
            urlCitations = citations;
            updateStreamingAssistant((message) => ({ ...message, urlCitations: citations }));
          },
          onResponsesOutput: (output) => {
            if (!accumulatedContent) accumulatedContent = responsesOutputText(output);
            // A user may have edited an earlier message while this turn was streaming.
            const live = streamingMessagesRef.current;
            if (live?.conversationId === conversationId && baseMessages.every((msg, i) => live.messages[i] === msg)) {
              responsesHistory = captureResponsesHistory(responseOptions, output);
            }
          },
          onReasoning: (chunk) => {
            accumulatedReasoning += chunk;
            if (firstTokenTimestamp === null && chunk.length > 0) {
              firstTokenTimestamp = Date.now();
            }
            updateStreamingAssistant((message) => ({
              ...message,
              reasoning: accumulatedReasoning,
              streamState: 'streaming',
              streamError: undefined,
              ...(firstTokenTimestamp !== null ? { firstTokenTimestamp } : {}),
            }));
          },
          onReasoningDetails: (details) => {
            accumulatedReasoningDetails = mergeReasoningDetails(
              accumulatedReasoningDetails,
              details
            );
            updateStreamingAssistant((message) => ({
              ...message,
              reasoningDetails: accumulatedReasoningDetails,
              streamState: 'streaming',
              streamError: undefined,
            }));
          },
          onMessage: (chunk) => {
            accumulatedContent += chunk;
            if (firstTokenTimestamp === null && chunk.length > 0) {
              firstTokenTimestamp = Date.now();
            }
            updateStreamingAssistant((message) => ({
              ...message,
              content: accumulatedContent,
              reasoning: accumulatedReasoning,
              reasoningDetails: accumulatedReasoningDetails,
              providerMetadata: accumulatedProviderMetadata,
              streamState: 'streaming',
              streamError: undefined,
              ...(firstTokenTimestamp !== null ? { firstTokenTimestamp } : {}),
            }));
          },
          onUsage: (usage) => {
            latestUsage = usage;
            updateStreamingAssistant((message) => ({
              ...message,
              reasoning: accumulatedReasoning,
              reasoningDetails: accumulatedReasoningDetails,
              usage,
              providerMetadata: accumulatedProviderMetadata,
              streamState: 'streaming',
              streamError: undefined,
            }));
          },
          onResponseMetadata: (metadata) => {
            accumulatedProviderMetadata = mergeProviderMetadata(accumulatedProviderMetadata, metadata);
            updateStreamingAssistant((message) => ({
              ...message,
              providerMetadata: accumulatedProviderMetadata,
              streamState: 'streaming',
              streamError: undefined,
            }));
          },
          onRawEvent: (rawLine) => {
            diagnostics.append(rawLine);
          },
          onError: (error) => {
            if (error.name === 'AbortError') {
              return;
            }

            console.error('Streaming error:', error);
            const streamError = streamWasBackgroundedRef.current
              ? '页面进入后台后，流式连接已中断，已保留已生成内容。'
              : `网络或流式连接已中断，已保留已生成内容。${error.message ? ` ${error.message}` : ''}`.trim();

            void finalizeStream(buildFinalAssistantMessage('error', streamError));
          },
          onComplete: () => {
            void finalizeStream(buildFinalAssistantMessage());
          },
        },
        {
          signal: abortControllerRef.current?.signal,
          requestApi,
          enableWebSearch: resolveWebSearchEnabled(requestConversationOptions, resolvedPreset),
          useVercelServerProxy: resolvedPreset?.useVercelServerProxy === true,
        }
      );
    } catch (error) {
      console.error('Error sending message:', error);
      const normalizedError = error instanceof Error ? error : new Error('Unknown error');
      const streamError = streamWasBackgroundedRef.current
        ? '页面进入后台后，流式连接已中断，已保留已生成内容。'
        : `请求发送失败，已保留已生成内容。${normalizedError.message ? ` ${normalizedError.message}` : ''}`.trim();
      await finalizeStream(buildFinalAssistantMessage('error', streamError));
    }
  };

  const submitPrompt = async (promptText: string) => {
    const trimmedInput = promptText.trim();
    if (!trimmedInput || !conversation || isLoading || imageProcessingCountRef.current > 0) return;

    if (!apiConfig) {
      const resolvedConfig = await getApiConfig(conversation.apiConfigId);
      if (!resolvedConfig) {
        alert('Please select an API configuration first');
        return;
      }
      setApiConfig(resolvedConfig);
    }

    const userMessage: ChatMessage = {
      id: generateId(),
      role: 'user',
      content: trimmedInput,
      imageUrls: draftImages.length > 0 ? draftImages : undefined,
      timestamp: Date.now(),
    };

    const newMessages = [...messagesRef.current, userMessage];
    setMessages(newMessages);
    setInput('');
    setDraftImages([]);

    const model = conversation.modelIdOverride
      || assistantPreset?.modelId
      || apiConfig?.models[0]
      || '';
    if (isAudioModel(model) && draftImages.length === 0) {
      await startTextAudioResponse(newMessages, trimmedInput);
      return;
    }

    await startAssistantResponse(newMessages, trimmedInput);
  };

  useEffect(() => {
    submitPromptRef.current = submitPrompt;
  });

  useEffect(() => {
    if (deepLinkActionHandledRef.current || !conversation || apiConfig?.id !== conversation.apiConfigId) {
      return;
    }

    const action = parseChatDeepLinkAction(window.location.href);
    if (!action) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (deepLinkActionHandledRef.current || activeConversationIdRef.current !== conversation.id) return;
      deepLinkActionHandledRef.current = true;

      if (action.webSearchEnabled !== undefined) {
        // The first request snapshots this ref before React renders the updated toolbar.
        const options = { ...conversationOptionsRef.current, webSearchEnabled: action.webSearchEnabled };
        conversationOptionsRef.current = options;
        setConversationOptions(options);
      }
      setInput(action.prompt);

      if (action.autoSend) {
        void submitPromptRef.current(action.prompt);
      }
    }, 0);

    return () => {
      window.clearTimeout(timer);
    };
  }, [apiConfig, conversation]);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) {
      return;
    }

    try {
      await appendDraftImages(files);
    } catch (error) {
      console.error('Error uploading image:', error);
      alert(error instanceof Error ? error.message : '图片处理失败，请重试。');
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handlePasteImage = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isLoading) return;

    const items = e.clipboardData?.items;
    if (!items) return;

    const imageFiles: File[] = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const imageFile = item.getAsFile();
        if (imageFile) {
          imageFiles.push(imageFile);
        }
      }
    }

    if (imageFiles.length === 0) return;

    try {
      await appendDraftImages(imageFiles);
    } catch (error) {
      console.error('Error pasting image:', error);
      alert(error instanceof Error ? error.message : '图片处理失败，请重试。');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitPrompt(input);
  };

  const handleRegenerate = async (messageId: string) => {
    if (!conversation || isLoading) return;

    if (!apiConfig) {
      const resolvedConfig = await getApiConfig(conversation.apiConfigId);
      if (!resolvedConfig) {
        alert('Please select an API configuration first');
        return;
      }
      setApiConfig(resolvedConfig);
    }

    const targetIndex = messages.findIndex((msg) => msg.id === messageId);
    if (targetIndex === -1) return;

    const targetMessage = messages[targetIndex];
    if (targetMessage.role === 'system') return;

    const baseMessages = targetMessage.role === 'assistant'
      ? messages.slice(0, targetIndex)
      : messages.slice(0, targetIndex + 1);

    if (baseMessages.length === 0) return;

    await startAssistantResponse(baseMessages);
  };

  const handleEditMessage = (id: string, newContent: string) => {
    if (!conversation) return;

    const updatedMessages = editMessageHistory(messages, id, newContent);

    messagesRef.current = updatedMessages;
    if (streamingMessagesRef.current?.conversationId === conversation.id) {
      streamingMessagesRef.current = { conversationId: conversation.id, messages: updatedMessages, updatedAt: Date.now() };
    }
    setMessages(updatedMessages);

    const updatedConversation: Conversation = {
      ...conversation,
      messages: updatedMessages,
      updatedAt: Date.now(),
    };

    const saveEdit = async () => {
      const didSaveEdit = await saveConversation(updatedConversation);
      if (didSaveEdit) {
        await onConversationUpdate(conversation.id);
      }
      window.dispatchEvent(new Event('conversationsUpdated'));
    };
    void saveEdit();
  };

  if (!conversation) {
    return (
      <div className="flex flex-1 items-center justify-center px-8 py-6 text-sm text-slate-400">
        <p className="text-center">Select a conversation or create a new one to start chatting</p>
      </div>
    );
  }

  if (!apiConfig) {
    return (
      <div className="flex flex-1 items-center justify-center px-8 py-6">
        <div className="text-center">
          <p className="mb-1 font-medium text-slate-800">API configuration not found</p>
          <p className="text-sm text-slate-500">
            Please set up an API configuration in Settings
          </p>
        </div>
      </div>
    );
  }

  const isEmpty = messages.length === 0;
  const canSend = !!input.trim() && !isCallMode && !isProcessingImages;
  const currentPreset = assistantPreset?.id === conversation.assistantPresetId ? assistantPreset : null;
  const webSearchEnabled = resolveWebSearchEnabled(conversationOptions, currentPreset);
  const reasoningEffort = resolveReasoningEffort(conversationOptions, currentPreset);
  const resolvedModelId = conversation.modelIdOverride
    || assistantPreset?.modelId
    || apiConfig.models[0]
    || '';

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] sm:px-6"
      >
        {isEmpty ? (
          <div className="chat-column flex min-h-full flex-col items-center justify-center pt-6 pb-10 text-center">
            <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-md shadow-blue-600/20">
              <Sparkles className="h-5 w-5" />
            </div>
            <h1 className="text-xl font-semibold text-slate-900 sm:text-2xl">
              {assistantPreset?.name ? `Chat with ${assistantPreset.name}` : 'How can I help you today?'}
            </h1>
            <p className="mt-1.5 text-sm text-slate-500">
              {apiConfig.name}
              {resolvedModelId ? ` · ${resolvedModelId}` : ''}
            </p>
            <PresetQuickSwitch
              presets={presets}
              selectedPresetId={conversation.assistantPresetId}
              disabled={isCallMode}
              onChange={onPresetChange}
            />
          </div>
        ) : (
          <div className="chat-column pt-6 pb-4">
            <MessageList
              key={conversation.id}
              messages={messages}
              scrollContainerRef={scrollContainerRef}
              onEdit={handleEditMessage}
              onRegenerate={handleRegenerate}
              assistantName={assistantPreset?.name}
              compactMarkdown={currentPreset?.compactMarkdown === true}
              streamingMessageId={isLoading ? messages[messages.length - 1]?.id : undefined}
            />
          </div>
        )}
      </div>

      <div className="relative flex-shrink-0 px-3 pb-3 before:pointer-events-none before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-gradient-to-t before:from-white before:to-transparent sm:px-6 sm:pb-5">
        {!isAutoScrollEnabled && !isEmpty && (
          <button
            type="button"
            onClick={handleJumpToBottom}
            className="absolute -top-12 left-1/2 z-20 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 shadow-md transition-colors hover:bg-slate-50 hover:text-slate-900"
            aria-label="跳到底部"
            title="跳到底部"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        )}

        <div className="chat-column">
          {(isCallMode || callStatus === 'error') && (
            <div className={`mb-2 flex items-center gap-3 rounded-2xl border px-4 py-2.5 ${
              callStatus === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-blue-100 bg-blue-50 text-blue-900'
            }`}>
              <div className={`call-status-pulse call-status-pulse-${callStatus}`} />
              <div className="min-w-0">
                <div className="text-sm font-medium">{callStatusLabel}</div>
                {callStatusHint && callStatusHint !== callStatusLabel && (
                  <div className="truncate text-xs opacity-75">{callStatusHint}</div>
                )}
              </div>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className="rounded-[26px] border border-slate-200 bg-white p-2 shadow-[0_2px_12px_-4px_rgba(15,23,42,0.08)] transition-[border-color,box-shadow] focus-within:border-blue-300 focus-within:shadow-[0_0_0_4px_rgba(37,99,235,0.08)]"
          >
            <input
              type="file"
              ref={fileInputRef}
              accept="image/jpeg,image/png,image/gif,image/webp"
              multiple
              onChange={handleImageUpload}
              className="hidden"
            />

            {isProcessingImages && (
              <p role="status" className="px-3 pt-1 pb-2 text-xs text-slate-500">正在处理图片…</p>
            )}

            {draftImages.length > 0 && (
              <div className="flex flex-wrap gap-2 px-2 pt-1 pb-2" aria-label={`已附加 ${draftImages.length} 张图片`}>
                {draftImages.map((imageUrl, index) => (
                  <div
                    key={`${imageUrl.slice(0, 32)}-${index}`}
                    className="relative h-16 w-16 overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
                  >
                    <Image
                      src={imageUrl}
                      alt={`Upload preview ${index + 1}`}
                      fill
                      className="object-cover"
                      unoptimized
                    />
                    <button
                      type="button"
                      onClick={() => setDraftImages((currentImages) => (
                        currentImages.filter((_, currentIndex) => currentIndex !== index)
                      ))}
                      className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/70 text-white transition-colors hover:bg-slate-900"
                      title="移除图片"
                      aria-label={`移除第 ${index + 1} 张图片`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePasteImage}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmit(e);
                }
              }}
              placeholder="Message…"
              disabled={isLoading}
              rows={1}
              className="block max-h-48 min-h-10 w-full resize-none overflow-y-auto bg-transparent px-3 py-2 text-base leading-6 text-slate-900 outline-none placeholder:text-slate-400 disabled:opacity-60"
            />

            <div className="flex items-center gap-1 pt-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading}
                className="ui-icon-btn h-9 w-9 rounded-full"
                title="Upload image"
                aria-label="Upload image"
              >
                <ImagePlus className="h-[18px] w-[18px]" />
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={webSearchEnabled}
                aria-label="Web search"
                title={`Web search: ${webSearchEnabled ? 'on' : 'off'}`}
                onClick={() => updateOptions({ webSearchEnabled: !webSearchEnabled })}
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/50 ${
                  webSearchEnabled
                    ? 'bg-blue-50 text-blue-600 hover:bg-blue-100'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Globe className="h-[18px] w-[18px]" />
              </button>

              <ReasoningEffortSelector
                key={conversation.id}
                value={reasoningEffort}
                onChange={(value) => updateOptions({ reasoningEffort: value })}
              />

              <div className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={isCallMode ? stopCallMode : startCallMode}
                  disabled={isLoading}
                  className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    isCallMode
                      ? 'bg-red-500 text-white hover:bg-red-600'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                  title={isCallMode ? '退出语音通话' : '开始语音通话'}
                  aria-label={isCallMode ? '退出语音通话' : '开始语音通话'}
                >
                  {isCallMode ? <PhoneOff className="h-[18px] w-[18px]" /> : <AudioLines className="h-[18px] w-[18px]" />}
                </button>

                {isLoading ? (
                  <button
                    type="button"
                    onClick={() => stopStreaming()}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white transition-colors hover:bg-blue-700"
                    title="停止生成"
                    aria-label="停止生成"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!canSend}
                    className="flex h-9 w-9 items-center justify-center rounded-full bg-blue-600 text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
                    title="Send"
                    aria-label="Send message"
                  >
                    <ArrowUp className="h-[18px] w-[18px]" />
                  </button>
                )}
              </div>
            </div>
          </form>
          {optionsError && <p role="alert" className="mt-1 px-3 text-xs text-red-600">{optionsError}</p>}
        </div>
      </div>
    </div>
  );
}
