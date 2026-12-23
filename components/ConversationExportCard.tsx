'use client';

import { useEffect, useState } from 'react';
import { FolderOpen, FolderSync, FolderX } from 'lucide-react';
import {
  connectConversationExport,
  CONVERSATION_EXPORT_STATUS_EVENT,
  disconnectConversationExport,
  getLastConversationExportStatus,
  reconnectConversationExport,
  runConversationExport,
  type ConversationExportStatus,
} from '@/lib/conversationExportSync';

const describe = (status: ConversationExportStatus | null): string => {
  switch (status?.state) {
    case undefined:
      return 'Checking the export folder…';
    case 'unsupported':
      return 'This browser cannot write to a local folder. Use desktop Chrome over HTTPS or localhost.';
    case 'disconnected':
      return 'No folder is connected.';
    case 'needs-permission':
      return `Chrome needs your permission to write to “${status.folder}” again. Choose “Allow on every visit” to keep it.`;
    case 'connected':
      return status.result
        ? `“${status.folder}” holds ${status.result.total} conversation(s). Last export: ${new Date(status.result.syncedAt).toLocaleString()}.`
        : `Connected to “${status.folder}”.`;
    case 'error':
      return status.folder ? `Export to “${status.folder}” failed: ${status.message}` : status.message;
  }
};

export default function ConversationExportCard() {
  const [status, setStatus] = useState<ConversationExportStatus | null>(getLastConversationExportStatus);
  const [isBusy, setIsBusy] = useState(false);

  useEffect(() => {
    const handleStatus = (event: Event) => {
      setStatus((event as CustomEvent<ConversationExportStatus>).detail);
    };
    window.addEventListener(CONVERSATION_EXPORT_STATUS_EVENT, handleStatus);
    // Another tab may have connected or disconnected the folder since the last status.
    void runConversationExport();
    return () => window.removeEventListener(CONVERSATION_EXPORT_STATUS_EVENT, handleStatus);
  }, []);

  const run = async (action: () => Promise<unknown>) => {
    setIsBusy(true);
    try {
      await action();
    } catch (error) {
      console.error('Conversation export action failed:', error);
      setStatus({
        state: 'error',
        folder: '',
        message: error instanceof Error ? error.message : 'Could not connect the folder.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const hasFolder = status !== null && 'folder' in status && status.folder !== '';
  const isProblem = status?.state === 'error' || status?.state === 'needs-permission';

  return (
    <div className="ui-card space-y-3">
      <div>
        <h3 className="ui-section-title">Local Conversation Export</h3>
        <p className="text-base text-slate-600">
          Keep a text copy of every conversation in a folder on this computer, so local tools can read it. Images,
          audio and API keys are left out. The copy is not encrypted; deleting a conversation here also removes it there.
        </p>
      </div>
      <p role="status" className={`text-base ${isProblem ? 'text-amber-700' : 'text-slate-600'}`}>
        {describe(status)}
      </p>
      {status && status.state !== 'unsupported' && (
        <div className="flex flex-wrap gap-2">
          {hasFolder && (
            <button
              type="button"
              onClick={() => run(status.state === 'needs-permission' ? reconnectConversationExport : runConversationExport)}
              disabled={isBusy}
              className="ui-btn ui-btn-primary"
            >
              <FolderSync className="w-4 h-4" />
              {status.state === 'needs-permission' ? 'Reconnect' : 'Export Now'}
            </button>
          )}
          <button
            type="button"
            onClick={() => run(connectConversationExport)}
            disabled={isBusy}
            className={`ui-btn ${hasFolder ? 'ui-btn-secondary' : 'ui-btn-primary'}`}
          >
            <FolderOpen className="w-4 h-4" />
            {hasFolder ? 'Change Folder' : 'Choose Folder'}
          </button>
          {hasFolder && (
            <button
              type="button"
              onClick={() => run(disconnectConversationExport)}
              disabled={isBusy}
              className="ui-btn ui-btn-secondary"
            >
              <FolderX className="w-4 h-4" />
              Disconnect
            </button>
          )}
        </div>
      )}
    </div>
  );
}
