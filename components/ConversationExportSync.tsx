'use client';

import { useEffect, useState } from 'react';
import { FolderSync } from 'lucide-react';
import {
  CONVERSATION_EXPORT_STATUS_EVENT,
  reconnectConversationExport,
  runConversationExport,
  type ConversationExportStatus,
} from '@/lib/conversationExportSync';

const EXPORT_DELAY = 2000;

/** Keeps the export folder current and asks for access when Chrome has dropped it. */
export default function ConversationExportSync() {
  const [status, setStatus] = useState<ConversationExportStatus | null>(null);
  const [isDismissed, setIsDismissed] = useState(false);

  useEffect(() => {
    let timer: number | null = null;
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        void runConversationExport();
      }, EXPORT_DELAY);
    };
    const handleStatus = (event: Event) => {
      setStatus((event as CustomEvent<ConversationExportStatus>).detail);
    };

    window.addEventListener('conversationsUpdated', schedule);
    window.addEventListener(CONVERSATION_EXPORT_STATUS_EVENT, handleStatus);
    schedule();
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('conversationsUpdated', schedule);
      window.removeEventListener(CONVERSATION_EXPORT_STATUS_EVENT, handleStatus);
    };
  }, []);

  if (status?.state !== 'needs-permission' || isDismissed) return null;

  return (
    <div
      role="status"
      className="fixed left-1/2 top-4 z-40 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 shadow-lg"
    >
      <FolderSync className="h-4 w-4 shrink-0" />
      <span>Conversation export is paused.</span>
      <button type="button" className="font-medium underline" onClick={() => void reconnectConversationExport()}>
        Reconnect
      </button>
      <button type="button" className="text-amber-700" onClick={() => setIsDismissed(true)}>
        Not now
      </button>
    </div>
  );
}
