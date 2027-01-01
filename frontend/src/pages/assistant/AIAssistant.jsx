// AI Assistant — every role (FR10, FR11, FR12, NFR18).
// Design: docs/designs/Chatbot.png. Three columns: conversation history,
// the chat thread, and the sources and related courses of the last answer.
//
// Decisions against the design: no "Export" button and no "quiz me" tip
// (no requirement asks for them). The design's settings gear is left out.
//
// Loading and sending live in useChat, shared with the small chat window on
// every other page (ChatWidget). /assistant?session=<id> opens a conversation
// directly; the chat window uses it to continue here.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { getErrorMessage } from '../../api/client';
import { deleteSession } from '../../api/chat';
import Button from '../../components/Button';
import ConfirmDialog from '../../components/ConfirmDialog';
import Icon from '../../components/Icon';
import { plural } from '../../utils/format';
import PageHeader from '../PageHeader';
import SessionList from './SessionList';
import ChatThread from './ChatThread';
import Composer from './Composer';
import AssistantSidePanel from './AssistantSidePanel';
import useChat from './useChat';
import './assistant.css';

export default function AIAssistant() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeId, setActiveId] = useState(() => searchParams.get('session'));
  const chat = useChat({ sessionId: activeId, onSessionChange: setActiveId });
  const { sessions, sessionList, activeSession, documentCount, thread, sending } = chat;
  const [historyOpen, setHistoryOpen] = useState(false); // phone width only
  const [toDelete, setToDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  // Once another conversation is chosen, the one named in the URL is outdated.
  const clearLink = () => {
    if (searchParams.has('session')) setSearchParams({}, { replace: true });
  };

  const openSession = (id) => {
    chat.openSession(id);
    clearLink();
    setHistoryOpen(false);
  };

  const newChat = () => {
    chat.newChat();
    clearLink();
    setHistoryOpen(false);
  };

  const confirmDelete = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteSession(toDelete.id);
      if (toDelete.id === activeId) newChat();
      setToDelete(null);
      sessions.reload();
    } catch (err) {
      setDeleteError(getErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  // Phone width: the history drawer closes with Esc.
  useEffect(() => {
    if (!historyOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setHistoryOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [historyOpen]);

  const lastAnswer = [...thread.messages].reverse().find((m) => m.role === 'assistant') || null;

  let subtitle = 'Answers come only from company SOPs, and every answer cites its source.';
  if (documentCount !== undefined) {
    subtitle = documentCount > 0
      ? `Grounded in ${plural(documentCount, 'company SOP')}. Every answer cites its source.`
      : 'No SOPs have been added yet, so there is nothing to answer from.';
  }

  return (
    <>
      <PageHeader
        eyebrow="Knowledge Assistant"
        title="AI Training Assistant"
        subtitle={subtitle}
        actions={<Button icon="plus" onClick={newChat} disabled={sending}>New chat</Button>}
      />

      <section className="card assistant">
        <aside className={`assistant__history ${historyOpen ? 'is-open' : ''}`} aria-label="Conversations">
          <SessionList
            sessions={sessionList}
            loading={sessions.loading && !sessions.data}
            error={sessions.error}
            onRetry={sessions.reload}
            activeId={activeId}
            onOpen={openSession}
            onDelete={(s) => { setDeleteError(null); setToDelete(s); }}
            disabled={sending}
          />
        </aside>
        {historyOpen && <button type="button" className="assistant__scrim" aria-label="Close conversations" onClick={() => setHistoryOpen(false)} />}

        <div className="assistant__main">
          <header className="assistant__head">
            <button type="button" className="icon-button assistant__history-toggle" onClick={() => setHistoryOpen(true)} aria-label="Show conversations">
              <Icon name="history" size={18} />
            </button>
            <span className="assistant__avatar assistant__avatar--bot" aria-hidden="true"><Icon name="sparkle" size={16} /></span>
            <div className="assistant__head-text">
              <h2>{activeSession?.title || 'New conversation'}</h2>
              <span>{activeSession ? plural(activeSession.messageCount, 'message') : 'Ask about any company procedure'}</span>
            </div>
          </header>

          <ChatThread
            messages={thread.messages}
            loading={thread.loading}
            error={thread.error}
            onRetryLoad={chat.reloadThread}
            sending={sending}
            sendError={chat.sendError}
            onDismissError={chat.dismissError}
            documentCount={documentCount}
            onExample={chat.send}
          />

          <Composer value={chat.draft} onChange={chat.setDraft} onSend={chat.send} sending={sending} />
        </div>

        <AssistantSidePanel answer={lastAnswer} />
      </section>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title="Delete this conversation?"
        confirmLabel="Delete"
        tone="danger"
        busy={deleting}
        error={deleteError}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      >
        “{toDelete?.title}” and all its messages will be deleted. This cannot be undone.
      </ConfirmDialog>
    </>
  );
}
