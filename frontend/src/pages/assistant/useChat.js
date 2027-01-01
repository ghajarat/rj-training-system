// One conversation with the assistant: its messages, the question being typed
// and sending (FR10–FR12). Shared by the AI Assistant page and the small chat
// window (ChatWidget), so both behave the same.
//
//   const [sessionId, setSessionId] = useState(null);
//   const chat = useChat({ sessionId, onSessionChange: setSessionId });
//
// The caller keeps the id of the open conversation. If there already is one
// when the component appears, its messages are loaded.
//
// A new conversation is only created on the server when its first question
// is sent, so starting a new chat never leaves empty conversations behind.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '../../api/client';
import { createSession, getMessages, sendMessage } from '../../api/chat';
import useFetch from '../../hooks/useFetch';

const EMPTY = { messages: [], loading: false, error: null };

export default function useChat({ sessionId, onSessionChange, forgetMissing = false }) {
  const sessions = useFetch('/chat/sessions');
  const [firstId] = useState(sessionId);
  const [thread, setThread] = useState({ ...EMPTY, loading: Boolean(firstId) });
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  const [draft, setDraft] = useState('');
  // Only the newest load may fill the thread, so a slow old one is ignored.
  const loadToken = useRef(0);

  const sessionList = sessions.data?.sessions || [];

  // forgetMissing: a conversation deleted meanwhile becomes a new chat
  // instead of an error.
  const fetchThread = useCallback((id) => {
    const token = ++loadToken.current;
    getMessages(id)
      .then(({ messages }) => {
        if (token === loadToken.current) setThread({ messages, loading: false, error: null });
      })
      .catch((err) => {
        if (token !== loadToken.current) return;
        if (forgetMissing && err.response?.data?.error?.code === 'SESSION_NOT_FOUND') {
          onSessionChange(null);
          setThread(EMPTY);
        } else {
          setThread({ messages: [], loading: false, error: getErrorMessage(err) });
        }
      });
  }, [forgetMissing, onSessionChange]);

  useEffect(() => {
    if (firstId) fetchThread(firstId);
  }, [firstId, fetchThread]);

  const loadSession = (id) => {
    setThread({ ...EMPTY, loading: true });
    fetchThread(id);
  };

  const openSession = (id) => {
    onSessionChange(id);
    setSendError(null);
    loadSession(id);
  };

  const newChat = () => {
    loadToken.current += 1;
    onSessionChange(null);
    setThread(EMPTY);
    setSendError(null);
  };

  // The question is shown at once; the server's copy replaces it when the
  // answer arrives. On failure it is taken back out and returned to the box.
  const send = async (text) => {
    if (sending) return;
    setSending(true);
    setSendError(null);
    const pending = { id: 'pending', role: 'user', text, createdAt: new Date().toISOString(), pending: true };
    setThread((t) => ({ ...t, messages: [...t.messages, pending] }));
    setDraft('');

    let id = sessionId;
    try {
      if (!id) {
        id = (await createSession()).id;
        loadToken.current += 1;
        onSessionChange(id);
      }
      const result = await sendMessage(id, text);
      setThread((t) => ({
        ...t,
        messages: [...t.messages.filter((m) => !m.pending), result.userMessage, result.message],
      }));
      sessions.reload();
    } catch (err) {
      setThread((t) => ({ ...t, messages: t.messages.filter((m) => !m.pending) }));
      setDraft(text);
      setSendError(getErrorMessage(err));
      if (id !== sessionId) sessions.reload();
    } finally {
      setSending(false);
    }
  };

  return {
    sessions,
    sessionList,
    activeSession: sessionList.find((s) => s.id === sessionId) || null,
    documentCount: sessions.data?.documentCount,
    thread,
    sending,
    sendError,
    dismissError: () => setSendError(null),
    draft,
    setDraft,
    openSession,
    reloadThread: () => loadSession(sessionId),
    newChat,
    send,
  };
}
