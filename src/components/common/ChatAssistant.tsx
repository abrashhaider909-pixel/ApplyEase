/**
 * ChatAssistant — floating Application Assistant chatbot.
 *
 * Calls POST /api/chat (server-side proxy; Gemini API key stays on the server).
 */

import React, { useEffect, useRef, useState } from 'react';
import { X, Send, User, Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import { useApplyEaseStore } from '../../lib/store';

/* ── Types ────────────────────────────────────────────────────────────────── */
interface Message {
  id: string;
  role: 'user' | 'model';
  text: string;
  error?: boolean;
}

type HistoryTurn = { role: 'user' | 'model'; parts: [{ text: string }] };

/* ── Helpers ──────────────────────────────────────────────────────────────── */
function uid() { return Math.random().toString(36).slice(2, 9); }

const WELCOME: Message = {
  id: 'welcome',
  role: 'model',
  text: "Hi! I'm **Aria** 🎓, your Application Assistant. I can help with:\n• Submitting & tracking applications\n• Required documents & workflow stages\n• Signatures, seals & certificate verification\n\nWhat would you like to know?",
};

function buildSystemInstruction(role?: string, department?: string) {
  const roleContext = role
    ? `The current user is signed in with role "${role}"${department ? ` in "${department}"` : ''}.`
    : '';
  return `
You are Aria, the Application Assistant for ApplyEase, the university administrative
workflow platform of MCS.
${roleContext}
Help users understand how to submit applications, track workflow stages, upload
required documents, get electronic signatures and seals, and verify issued
certificates via QR code.
Do NOT approve applications, issue documents, or claim signing authority.
Do NOT fabricate specific deadlines, fee amounts, or university policies.
If you do not know an official policy, say so and suggest contacting the department.
Keep answers concise (2–4 sentences).
If asked who you are, say you are Aria, ApplyEase's application assistant.
`.trim();
}

const MAX_HISTORY = 10; // pairs

/* ── Brand ───────────────────────────────────────────────────────────── */
const ASSISTANT_NAME = 'Aria';
const ASSISTANT_EMOJI = '🎓';
const ASSISTANT_LOGO = '/assets/brand/aria-mark.svg';
const ASSISTANT_TAGLINE = 'Academic Records Assistant';

/* ── Simple markdown renderer (bold + line breaks) ───────────────────────── */
function renderText(text: string) {
  return text.split('\n').map((line, i) => (
    <p key={i} className={line.startsWith('•') ? 'ml-1' : ''}>
      {line.split(/\*\*(.+?)\*\*/g).map((chunk, j) =>
        j % 2 === 1 ? <strong key={j}>{chunk}</strong> : chunk
      )}
    </p>
  ));
}

/* ── Server proxy ──────────────────────────────────────────────────────── */
const CHAT_ENDPOINT = '/api/chat';

type ServerReply = { text?: string; model?: string; error?: string; detail?: string };

async function askServer(
  message: string,
  history: HistoryTurn[],
  systemInstruction: string
): Promise<ServerReply> {
  try {
    const res = await fetch(CHAT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ message, history, systemInstruction }),
      signal: AbortSignal.timeout(28000),
    });
    const raw = await res.text();
    try {
      const parsed = JSON.parse(raw) as ServerReply;
      if (!res.ok && !parsed.error) {
        return { error: `http_${res.status}`, detail: parsed.detail || `Server responded with status ${res.status}` };
      }
      return parsed;
    } catch {
      return {
        error: res.ok ? 'invalid_response' : `http_${res.status}`,
        detail: raw.slice(0, 200) || `HTTP ${res.status}`,
      };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: 'network', detail: msg };
  }
}

/* ── Component ────────────────────────────────────────────────────────────── */
export const ChatAssistant: React.FC = () => {
  const { currentUser } = useApplyEaseStore();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([WELCOME]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [serverState, setServerState] = useState<'unknown' | 'ready' | 'not_configured' | 'absent'>('unknown');
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const probeServer = () => {
    let alive = true;
    fetch(CHAT_ENDPOINT, { headers: { Accept: 'application/json' } })
      .then(async res => {
        if (!(res.headers.get('content-type') || '').includes('application/json')) return 'absent' as const;
        const data = await res.json().catch(() => null);
        return data?.configured ? ('ready' as const) : ('not_configured' as const);
      })
      .catch(() => 'absent' as const)
      .then(state => { if (alive) setServerState(state); });
    return () => { alive = false; };
  };

  useEffect(() => probeServer(), []);

  useEffect(() => {
    if (open && serverState !== 'ready') {
      return probeServer();
    }
  }, [open, serverState]);

  useEffect(() => {
    if (open) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, open]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 120);
  }, [open]);

  function buildHistory(): HistoryTurn[] {
    return messages
      .filter(m => m.id !== 'welcome' && !m.error)
      .slice(-MAX_HISTORY * 2)
      .map(m => ({ role: m.role, parts: [{ text: m.text }] }));
  }

  const sendMessage = async () => {
    const text = input.trim();
    if (!text || loading) return;

    setMessages(prev => [...prev, { id: uid(), role: 'user', text }]);
    setInput('');
    setLoading(true);

    try {
      const systemInstruction = buildSystemInstruction(currentUser?.role, currentUser?.department);
      const proxy = await askServer(text, buildHistory(), systemInstruction);
      if (proxy.text) {
        setServerState('ready');
        setMessages(prev => [...prev, { id: uid(), role: 'model', text: proxy.text!.trim() }]);
        return;
      }
      if (proxy.error === 'quota') {
        setMessages(prev => [...prev, {
          id: uid(), role: 'model', error: true,
          text: 'The assistant has reached its Gemini daily request limit. It will work again after the quota resets.',
        }]);
        return;
      }
      if (proxy.error === 'not_configured') {
        setServerState('not_configured');
        setMessages(prev => [...prev, {
          id: uid(), role: 'model', error: true,
          text: 'The assistant is not configured on this server yet. Set GEMINI_API_KEY in the server environment to enable Aria.',
        }]);
        return;
      }
      if (proxy.error === 'auth') {
        setMessages(prev => [...prev, {
          id: uid(), role: 'model', error: true,
          text: 'The assistant could not authenticate. Please verify the GEMINI_API_KEY setting on the server.',
        }]);
        return;
      }
      if (proxy.error === 'unavailable') {
        setMessages(prev => [...prev, {
          id: uid(), role: 'model', error: true,
          text: 'The AI service is busy right now. Please try again in a moment.',
        }]);
        return;
      }
      throw new Error(proxy.detail || proxy.error || 'Unknown error');
    } catch (err: unknown) {
      const msg = String(err instanceof Error ? err.message : err);
      let userMsg = 'Something went wrong. Please try again.';
      if (/quota|429|rate|exhausted/i.test(msg)) userMsg = 'Rate limit reached. Please wait a moment and try again.';
      else if (/api.?key|401|403|unauthorized/i.test(msg)) userMsg = 'The assistant could not authenticate. Please check the GEMINI_API_KEY setting.';
      else if (/404|not found|no longer available|models\//i.test(msg)) userMsg = 'The AI model is temporarily unavailable. Please try again shortly.';
      else if (/503|high demand|overloaded|unavailable/i.test(msg)) userMsg = 'The AI service is busy right now. Please try again in a moment.';
      else if (/timeout|aborted/i.test(msg)) userMsg = 'The assistant timed out while responding. Please try again.';
      else if (/network|fetch|failed/i.test(msg)) userMsg = 'Network error. Please check your connection and try again.';
      setMessages(prev => [...prev, { id: uid(), role: 'model', text: userMsg, error: true }]);
    } finally {
      setLoading(false);
    }
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  };

  const resetChat = () => { setMessages([WELCOME]); setInput(''); };

  const configured = serverState === 'unknown' || serverState === 'ready';

  return (
    <>
      {/* Floating toggle button (compact 44px touch target on mobile) */}
      <button
        onClick={() => setOpen(o => !o)}
        aria-label={open ? `Close ${ASSISTANT_NAME}` : `Open ${ASSISTANT_NAME} — application assistant`}
        className={`fixed bottom-3 right-3 sm:bottom-6 sm:right-6 z-50 w-11 h-11 sm:w-14 sm:h-14 rounded-full shadow-lg sm:shadow-xl flex items-center justify-center transition-all duration-200 ${
          open ? 'bg-slate-700 hover:bg-slate-800' : 'bg-[#b91c1c] hover:bg-[#991b1b]'
        }`}
      >
        {open ? (
          <X className="w-5 h-5 text-white" />
        ) : (
          <img src={ASSISTANT_LOGO} alt="" className="w-8 h-8 sm:w-10 sm:h-10 rounded-xl sm:rounded-2xl ring-1 ring-white/20" />
        )}
      </button>

      {/* Chat window */}
      {open && (
        <div
          className="fixed inset-x-3 bottom-16 sm:inset-x-auto sm:bottom-24 sm:right-6 z-50 sm:w-96 bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden"
          style={{ height: 'min(500px, calc(100dvh - 5.25rem))' }}
          role="dialog"
          aria-label={`${ASSISTANT_NAME} — Application Assistant`}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-3.5 sm:px-4 py-2.5 sm:py-3 bg-[#b91c1c] shrink-0">
            <div className="flex items-center gap-2.5">
              <img src={ASSISTANT_LOGO} alt="" className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl ring-1 ring-white/15 shrink-0" />
              <div>
                <p className="text-xs font-bold text-white leading-tight flex items-center gap-1">
                  {ASSISTANT_NAME}
                  <span aria-hidden="true">{ASSISTANT_EMOJI}</span>
                </p>
                <p className="text-[10px] text-red-100 flex items-center gap-1">
                  <span className={`w-1.5 h-1.5 rounded-full ${configured ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  {configured ? ASSISTANT_TAGLINE : serverState === 'absent' ? 'Assistant offline' : 'API key not set'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button onClick={resetChat} className="p-2 text-red-100 hover:text-white rounded-lg transition-colors" title="Clear chat" aria-label="Clear chat">
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button onClick={() => setOpen(false)} className="sm:hidden p-2 text-red-100 hover:text-white rounded-lg transition-colors" aria-label="Close chat">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto px-3.5 sm:px-4 py-3 space-y-3 bg-slate-50">
            {messages.map(msg => (
              <div key={msg.id} className={`flex items-start gap-2 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}>
                <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 mt-0.5 ${
                  msg.role === 'user' ? 'bg-[#b91c1c]' : msg.error ? 'bg-rose-100' : 'bg-white'
                }`}>
                  {msg.role === 'user'
                    ? <User className="w-3.5 h-3.5 text-white" />
                    : msg.error
                    ? <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                    : <img src={ASSISTANT_LOGO} alt="" className="w-full h-full rounded-full object-cover" />}
                </div>
                <div className={`max-w-[82%] rounded-2xl px-3 py-2 text-xs leading-relaxed space-y-1 break-words ${
                  msg.role === 'user'
                    ? 'bg-[#b91c1c] text-white rounded-tr-sm'
                    : msg.error
                    ? 'bg-rose-50 text-rose-800 border border-rose-200 rounded-tl-sm'
                    : 'bg-white text-slate-800 border border-slate-200 shadow-xs rounded-tl-sm'
                }`}>
                  {renderText(msg.text)}
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex items-start gap-2">
                <div className="w-7 h-7 rounded-full bg-white border border-slate-200 overflow-hidden flex items-center justify-center shrink-0 mt-0.5">
                  <img src={ASSISTANT_LOGO} alt="" className="w-full h-full rounded-full object-cover" />
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl rounded-tl-sm px-3.5 py-2.5 shadow-xs flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 text-slate-400 animate-spin" />
                  <span className="text-xs text-slate-400">Thinking…</span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Disclaimer */}
          <p className="px-3 py-1.5 text-[10px] text-slate-400 bg-white border-t border-slate-100 shrink-0 text-center">
            AI guidance only — not official university policy
          </p>

          {/* Input */}
          <div className="flex items-center gap-2 px-3 py-2.5 bg-white border-t border-slate-200 shrink-0">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={e => setInput(e.target.value.slice(0, 1000))}
              onKeyDown={handleKey}
              placeholder="Ask about applications, documents…"
              disabled={loading}
              className="flex-1 min-w-0 px-3 py-2 text-base sm:text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-1 focus:ring-[#b91c1c] focus:bg-white disabled:opacity-60"
            />
            <button
              onClick={sendMessage}
              disabled={!input.trim() || loading}
              className="min-h-[40px] min-w-[40px] p-2 bg-[#b91c1c] hover:bg-[#991b1b] disabled:bg-slate-200 rounded-xl transition-colors shrink-0 flex items-center justify-center"
              aria-label="Send"
            >
              <Send className="w-4 h-4 text-white" />
            </button>
          </div>
        </div>
      )}
    </>
  );
};
