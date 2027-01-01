// The small chat window, on every signed-in page (FR10, FR11).
// Design: the round button at the bottom right of
// docs/designs/Trainee_dashboard.png.
//
// Same assistant as the AI Assistant page: same API, messages, sources and
// question box. Only the frame around them is different.
//
// AppShell renders it once and it stays there between pages, so the open
// conversation follows the user. `hidden` is true on the AI Assistant page,
// which already is the full chat.
//
// It is not a modal: the page behind stays usable. Real modals (including the
// lesson and quiz window) make everything behind them inert, so the assistant
// cannot be asked for answers during a quiz without leaving it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Icon from '../../components/Icon';
import ChatThread from './ChatThread';
import Composer from './Composer';
import useChat from './useChat';
// pages.css first: assistant.css overrides some of its shared classes.
import '../pages.css';
import './assistant.css';
import './chatWidget.css';

// Same width as the phone rule in chatWidget.css.
const isPhone = () => window.matchMedia('(max-width: 560px)').matches;

export default function ChatWidget({ hidden }) {
  const { pathname } = useLocation();
  const [lastPath, setLastPath] = useState(pathname);
  const [open, setOpen] = useState(false);
  // Nothing is requested from the server until the window is first opened.
  const [started, setStarted] = useState(false);
  const [sessionId, setSessionId] = useState(null);
  const buttonRef = useRef(null);
  const returnFocus = useRef(false);

  // On a phone the window covers the page, so going to another page closes it.
  // The conversation is kept.
  if (pathname !== lastPath) {
    setLastPath(pathname);
    if (open && isPhone()) setOpen(false);
  }

  const close = useCallback(() => {
    returnFocus.current = true;
    setOpen(false);
  }, []);

  // Closing puts keyboard users back on the button they came from.
  useEffect(() => {
    if (open || !returnFocus.current) return;
    returnFocus.current = false;
    buttonRef.current?.focus();
  }, [open]);

  if (hidden) return null;

  return (
    <>
      {!open && (
        <button
          ref={buttonRef}
          type="button"
          className="chat-button"
          aria-label="Ask the AI Assistant"
          title="Ask the AI Assistant"
          aria-haspopup="dialog"
          onClick={() => { setStarted(true); setOpen(true); }}
        >
          <Icon name="sparkle" size={24} />
        </button>
      )}
      {started && (
        <ChatWindow
          open={open}
          onClose={close}
          onLeave={() => setOpen(false)}
          sessionId={sessionId}
          onSessionChange={setSessionId}
        />
      )}
    </>
  );
}

// Stays mounted while closed, so an answer on its way and a half-typed
// question are still there when the window is opened again.
function ChatWindow({ open, onClose, onLeave, sessionId, onSessionChange }) {
  const navigate = useNavigate();
  const windowRef = useRef(null);
  const chat = useChat({ sessionId, onSessionChange, forgetMissing: true });

  // Esc closes the window, unless the user is busy elsewhere: in a modal, or
  // in a menu or field of the page, which handle Esc themselves.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (document.querySelector('dialog[open]')) return;
      const focused = document.activeElement;
      if (focused === document.body || windowRef.current?.contains(focused)) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const openFullPage = () => {
    onLeave();
    navigate(sessionId ? `/assistant?session=${sessionId}` : '/assistant');
  };

  return (
    <section ref={windowRef} className="chat-window" role="dialog" aria-label="AI Assistant">
      <header className="assistant__head">
        <span className="assistant__avatar assistant__avatar--bot" aria-hidden="true"><Icon name="sparkle" size={16} /></span>
        <div className="assistant__head-text">
          <h2>AI Assistant</h2>
          <span>{chat.activeSession?.title || 'Ask about any company procedure'}</span>
        </div>
        <div className="chat-window__actions">
          <button type="button" className="icon-button" onClick={chat.newChat} disabled={chat.sending}
            aria-label="New chat" title="New chat">
            <Icon name="plus" size={16} />
          </button>
          <button type="button" className="icon-button" onClick={openFullPage} disabled={chat.sending}
            aria-label="Open full page" title="Open full page">
            <Icon name="external" size={16} />
          </button>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close chat" title="Close">
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      <ChatThread
        messages={chat.thread.messages}
        loading={chat.thread.loading}
        error={chat.thread.error}
        onRetryLoad={chat.reloadThread}
        sending={chat.sending}
        sendError={chat.sendError}
        onDismissError={chat.dismissError}
        documentCount={chat.documentCount}
        onExample={chat.send}
      />

      <Composer value={chat.draft} onChange={chat.setDraft} onSend={chat.send} sending={chat.sending} />
    </section>
  );
}
