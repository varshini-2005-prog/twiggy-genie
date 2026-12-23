'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Utensils,
  Send,
  Plus,
  ShoppingBag,
  User,
  LogOut,
  Users,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Sparkles,
  MessageSquare,
  X,
  Loader2,
  Clock,
  History,
} from 'lucide-react';
import { AuthScreen } from './AuthScreen';
import { CartPanel, type CartData } from './CartPanel';
import { ToolTraceList, type ToolTrace } from './ToolTraceList';
import { OrderTrackerCard } from './OrderTrackerCard';
import {
  OrderPreviewCard,
  isPreviewConfirmed,
  type PreviewCardData,
} from './OrderPreviewCard';

interface Profile {
  userId: string;
  addressText: string;
  city: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
}

interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
  constraints?: { lastActiveOrderId?: string | null };
}

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolTraces: ToolTrace[];
  preview?: PreviewCardData | null;
  orderId?: string | null;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

export function GenieApp() {
  const [authChecked, setAuthChecked] = useState(false);
  const [user, setUser] = useState<{ id: string; email: string; name: string } | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [memory, setMemory] = useState<{
    totalOrders: number;
    favoriteRestaurant: { name: string; count: number } | null;
    topDishes: Array<{ name: string }>;
  } | null>(null);
  const [suggestion, setSuggestion] = useState<{ label: string; prompt: string } | null>(null);

  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [cart, setCart] = useState<CartData | null>(null);
  const [activeOrderIds, setActiveOrderIds] = useState<string[]>([]);
  const [confirmedPreviewIds, setConfirmedPreviewIds] = useState<string[]>([]);

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [mobileThreadsOpen, setMobileThreadsOpen] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Bonus: Voice input & spoken replies (browser Web Speech API)
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);

  // Bonus: Group order share modal
  const [groupCreating, setGroupCreating] = useState(false);
  const [groupUrl, setGroupUrl] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = useCallback(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [messages, sending, activeOrderIds, scrollToBottom]);

  const loadCart = useCallback(async (tid?: string | null) => {
    const qs = tid ? `?threadId=${encodeURIComponent(tid)}` : '';
    const res = await fetch(`/api/cart${qs}`);
    if (res.ok) setCart(await res.json());
  }, []);

  const loadThreads = useCallback(async () => {
    const res = await fetch('/api/threads');
    if (res.ok) {
      const data = await res.json();
      setThreads(data.threads ?? []);
      return data.threads as ThreadSummary[];
    }
    return [];
  }, []);

  const loadThreadMessages = useCallback(async (tid: string) => {
    const res = await fetch(`/api/threads/${encodeURIComponent(tid)}/messages`);
    if (res.ok) {
      const data = await res.json();
      const loaded: ChatMsg[] = (data.messages ?? []).map(
        (m: {
          id: string;
          role: 'user' | 'assistant';
          content: string;
          toolTraces?: ToolTrace[];
          metadata?: { preview?: PreviewCardData };
        }) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          toolTraces: m.toolTraces ?? [],
          preview: m.metadata?.preview ?? null,
        })
      );
      setMessages(loaded);
      setConfirmedPreviewIds(data.confirmedPreviewIds ?? []);
      const lastOrderId = data.thread?.constraints?.lastActiveOrderId;
      if (lastOrderId) {
        setActiveOrderIds((prev) => (prev.includes(lastOrderId) ? prev : [...prev, lastOrderId]));
      }
      await loadCart(tid);
    }
  }, [loadCart]);

  const bootstrap = useCallback(async () => {
    setErrorBanner(null);
    try {
      const res = await fetch('/api/auth/me');
      if (!res.ok) {
        setUser(null);
        setProfile(null);
        setAuthChecked(true);
        return;
      }
      const data = await res.json();
      setUser(data.user);
      setProfile(data.profile);
      setMemory(data.memory);
      setSuggestion(data.suggestion);
      setAuthChecked(true);
      await loadCart();
      const list = await loadThreads();
      if (list.length > 0 && !activeThreadId) {
        setActiveThreadId(list[0].id);
        await loadThreadMessages(list[0].id);
      }
    } catch {
      setAuthChecked(true);
    }
  }, [activeThreadId, loadCart, loadThreadMessages, loadThreads]);

  useEffect(() => {
    bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const speak = (text: string) => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.replace(/[#*_`]/g, ''));
    utter.lang = 'en-IN';
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  };

  const toggleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SR) {
      setErrorBanner('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const startNewChat = () => {
    setActiveThreadId(null);
    setMessages([]);
    setActiveOrderIds([]);
    setConfirmedPreviewIds([]);
    setMobileThreadsOpen(false);
    loadCart(null);
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setErrorBanner(null);
    setInput('');
    setSending(true);

    const tempUserId = `u-${Date.now()}`;
    const tempAssistantId = `a-${Date.now() + 1}`;

    setMessages((prev) => [
      ...prev,
      { id: tempUserId, role: 'user', content: text, toolTraces: [] },
      { id: tempAssistantId, role: 'assistant', content: '', toolTraces: [] },
    ]);

    let finalAssistantText = '';

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, threadId: activeThreadId ?? undefined }),
      });

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ message: 'Chat request failed.' }));
        setErrorBanner(err.message ?? 'Chat request failed.');
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId ? { ...m, content: `Error: ${err.message ?? 'Request failed.'}` } : m
          )
        );
        setSending(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const eventMatch = chunk.match(/^event:\s*(.+)$/m);
          const dataMatch = chunk.match(/^data:\s*(.+)$/m);
          if (!eventMatch || !dataMatch) continue;
          const eventName = eventMatch[1].trim();
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(dataMatch[1]);
          } catch {
            continue;
          }

          if (eventName === 'thread' && typeof payload.threadId === 'string') {
            setActiveThreadId(payload.threadId);
          } else if (eventName === 'text_delta' && typeof payload.delta === 'string') {
            finalAssistantText += payload.delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, content: m.content + payload.delta } : m
              )
            );
          } else if (eventName === 'tool_trace') {
            const trace = payload as unknown as ToolTrace;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === tempAssistantId ? { ...m, toolTraces: [...m.toolTraces, trace] } : m
              )
            );
          } else if (eventName === 'cart_update') {
            setCart(payload as unknown as CartData);
          } else if (eventName === 'preview_shown') {
            const preview = payload as unknown as PreviewCardData;
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, preview } : m))
            );
          } else if (eventName === 'order_placed' && typeof payload.order_id === 'string') {
            const orderId = payload.order_id;
            const placedCid =
              typeof payload.confirmation_id === 'string' ? payload.confirmation_id : null;
            if (placedCid) {
              setConfirmedPreviewIds((prev) =>
                prev.includes(placedCid) ? prev : [...prev, placedCid]
              );
            }
            setActiveOrderIds((prev) => (prev.includes(orderId) ? prev : [...prev, orderId]));
            setMessages((prev) =>
              prev.map((m) => (m.id === tempAssistantId ? { ...m, orderId } : m))
            );
          } else if (eventName === 'error' && typeof payload.message === 'string') {
            setErrorBanner(payload.message);
          }
        }
      }

      if (finalAssistantText) speak(finalAssistantText);
      await loadThreads();
    } catch {
      setErrorBanner('Lost connection to Genie. Please retry.');
    } finally {
      setSending(false);
    }
  };

  const handleCreateGroupOrder = async () => {
    setGroupCreating(true);
    try {
      const res = await fetch('/api/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `${user?.name ?? 'Team'}'s Group Order` }),
      });
      const data = await res.json();
      if (res.ok && data.group?.code) {
        const url = `${window.location.origin}/group/${data.group.code}`;
        setGroupUrl(url);
      }
    } finally {
      setGroupCreating(false);
    }
  };

  const handleLogout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    setProfile(null);
    setMessages([]);
    setThreads([]);
    setCart(null);
    setActiveThreadId(null);
  };

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center text-stone-500 gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-orange-600" /> Loading Twiggy Genie…
      </div>
    );
  }

  if (!user || !profile) {
    return <AuthScreen onAuthenticated={bootstrap} />;
  }

  const quickPrompts = [
    ...(suggestion ? [{ label: suggestion.label, text: suggestion.prompt }] : []),
    {
      label: 'Spicy under ₹300',
      text: 'Order something spicy under ₹300 that arrives in 30 minutes',
    },
    {
      label: 'Hinglish',
      text: 'Bhai kuch light aur tasty dikhao under ₹250, jaldi chahiye',
    },
    ...(memory && memory.totalOrders > 0 && memory.favoriteRestaurant
      ? [
          {
            label: 'Your usual?',
            text: `Reorder my usual from ${memory.favoriteRestaurant.name}`,
          },
        ]
      : []),
  ];

  return (
    <div className="flex h-screen flex-col bg-stone-50 overflow-hidden">
      {/* Top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-stone-200 bg-white px-3 sm:px-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileThreadsOpen((v) => !v)}
            className="lg:hidden rounded-lg p-1.5 text-stone-600 hover:bg-stone-100"
            aria-label="Toggle chats"
          >
            <History className="h-4 w-4" />
          </button>
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-600 text-white shrink-0">
            <Utensils className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-stone-900 truncate">Twiggy Genie</span>
              <span className="hidden sm:inline-flex items-center rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-600">
                {profile.city}
              </span>
              <span className="hidden md:inline-flex items-center rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-medium text-emerald-700 capitalize">
                {profile.diet}
              </span>
              {profile.allergens.length > 0 && (
                <span className="hidden md:inline-flex items-center rounded-full bg-red-50 border border-red-200 px-2 py-0.5 text-[10px] font-medium text-red-700">
                  no {profile.allergens.join(', ')}
                </span>
              )}
              <span className="hidden lg:inline-flex items-center rounded-full bg-orange-50 border border-orange-200 px-2 py-0.5 text-[10px] font-medium text-orange-700">
                budget ₹{profile.defaultBudget}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            disabled={groupCreating}
            onClick={handleCreateGroupOrder}
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            title="Start a shared group order"
          >
            <Users className="h-3.5 w-3.5 text-orange-600" />
            <span className="hidden sm:inline">Group order</span>
          </button>
          <button
            type="button"
            onClick={() => setSpeakReplies((v) => !v)}
            className={`rounded-lg border p-1.5 transition ${
              speakReplies
                ? 'border-orange-300 bg-orange-50 text-orange-700'
                : 'border-stone-200 text-stone-500 hover:bg-stone-50'
            }`}
            title={speakReplies ? 'Spoken replies ON' : 'Spoken replies OFF'}
          >
            {speakReplies ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
          </button>
          <Link
            href="/profile"
            className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <User className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Profile</span>
          </Link>
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="lg:hidden relative inline-flex items-center gap-1 rounded-lg bg-orange-600 px-2.5 py-1.5 text-xs font-semibold text-white"
          >
            <ShoppingBag className="h-3.5 w-3.5" />
            <span>{cart?.item_count ?? 0}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
            title="Log out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Group order share banner */}
      {groupUrl && (
        <div className="bg-orange-50 border-b border-orange-200 px-4 py-2 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="h-3.5 w-3.5 text-orange-600 shrink-0" />
            <span className="text-orange-900 font-medium">Share group link:</span>
            <Link href={groupUrl} className="font-mono text-orange-700 underline truncate">
              {groupUrl}
            </Link>
          </div>
          <button
            type="button"
            onClick={() => setGroupUrl(null)}
            className="text-orange-600 hover:text-orange-900"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-column layout */}
      <div className="flex flex-1 min-h-0 relative">
        {/* Threads sidebar */}
        <aside
          className={`${
            mobileThreadsOpen ? 'flex absolute inset-y-0 left-0 z-30 w-64 shadow-xl' : 'hidden'
          } lg:flex lg:static lg:w-60 lg:shadow-none flex-col border-r border-stone-200 bg-white`}
        >
          <div className="p-3 border-b border-stone-100 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={startNewChat}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-xl bg-stone-900 px-3 py-2 text-xs font-medium text-white hover:bg-stone-800"
            >
              <Plus className="h-3.5 w-3.5" /> New chat
            </button>
            <button
              type="button"
              onClick={() => setMobileThreadsOpen(false)}
              className="lg:hidden p-1 text-stone-400"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {threads.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-stone-400">No chats yet.</p>
            ) : (
              threads.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setActiveThreadId(t.id);
                    setActiveOrderIds([]);
                    setMobileThreadsOpen(false);
                    loadThreadMessages(t.id);
                  }}
                  className={`w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    activeThreadId === t.id
                      ? 'bg-orange-50 text-orange-800 font-medium'
                      : 'text-stone-600 hover:bg-stone-50'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-50" />
                  <span className="truncate">{t.title}</span>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Chat column */}
        <main className="flex flex-1 flex-col min-w-0">
          <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-4 space-y-4">
            {messages.length === 0 && (
              <div className="mx-auto max-w-xl py-8 sm:py-12 text-center space-y-5">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
                  <Sparkles className="h-6 w-6" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-stone-900">
                    What are you craving, {user.name || 'friend'}?
                  </h2>
                  <p className="mt-1.5 text-sm text-stone-500">
                    English or Hinglish — I&apos;ll find safe options in {profile.city}, show you the
                    preview with total &amp; ETA, and wait for your &ldquo;yes&rdquo;.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-2.5 text-left">
                  {quickPrompts.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => sendMessage(p.text)}
                      className="rounded-xl border border-stone-200 bg-white p-3 hover:border-orange-300 hover:bg-orange-50/40 transition"
                    >
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-orange-600">
                        <Clock className="h-3 w-3" /> {p.label}
                      </div>
                      <div className="mt-1 text-xs text-stone-700 leading-snug">{p.text}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mx-auto max-w-2xl space-y-4">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  {m.role === 'assistant' && m.toolTraces.length > 0 && (
                    <div className="w-full max-w-[92%]">
                      <ToolTraceList traces={m.toolTraces} />
                    </div>
                  )}
                  <div
                    className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap max-w-[92%] ${
                      m.role === 'user'
                        ? 'bg-orange-600 text-white rounded-br-sm'
                        : 'bg-white border border-stone-200 text-stone-800 rounded-bl-sm shadow-sm'
                    }`}
                  >
                    {m.content || (
                      <span className="inline-flex items-center gap-1.5 text-stone-400 text-xs">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Thinking…
                      </span>
                    )}
                    {m.role === 'assistant' && m.preview && (
                      <OrderPreviewCard
                        preview={m.preview}
                        disabled={sending}
                        alreadyConfirmed={isPreviewConfirmed(m.preview, confirmedPreviewIds)}
                        onConfirm={() => sendMessage('yes')}
                      />
                    )}
                  </div>
                </div>
              ))}

              {activeOrderIds.length > 0 && (
                <div className="space-y-2.5 pt-2">
                  {activeOrderIds.map((oid) => (
                    <OrderTrackerCard key={oid} orderId={oid} />
                  ))}
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          </div>

          {errorBanner && (
            <div className="mx-auto max-w-2xl px-4 pb-2 w-full">
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-center justify-between gap-2">
                <span>{errorBanner}</span>
                <button type="button" onClick={() => setErrorBanner(null)}>
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Composer */}
          <div className="border-t border-stone-200 bg-white px-3 sm:px-6 py-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="mx-auto max-w-2xl flex items-center gap-2"
            >
              <button
                type="button"
                onClick={toggleVoiceInput}
                className={`rounded-xl border p-2.5 transition shrink-0 ${
                  listening
                    ? 'border-red-400 bg-red-50 text-red-600 animate-pulse'
                    : 'border-stone-200 text-stone-500 hover:bg-stone-50'
                }`}
                title="Voice input (Web Speech API)"
              >
                {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              </button>
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Genie: spicy veg under ₹300, no peanuts…"
                disabled={sending}
                className="flex-1 rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-sm outline-none focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-100 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-700 transition disabled:opacity-50 flex items-center gap-1.5 shrink-0"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                <span className="hidden sm:inline">Send</span>
              </button>
            </form>
          </div>
        </main>

        {/* Live Cart panel (desktop sticky) */}
        <aside className="hidden lg:block w-80 xl:w-96 border-l border-stone-200 bg-white shrink-0">
          <CartPanel
            cart={cart}
            threadId={activeThreadId}
            onCartChanged={setCart}
            onOrderPlaced={(oid) =>
              setActiveOrderIds((prev) => (prev.includes(oid) ? prev : [...prev, oid]))
            }
          />
        </aside>

        {/* Mobile Cart drawer */}
        {mobileCartOpen && (
          <div className="lg:hidden fixed inset-0 z-40 flex justify-end bg-black/30">
            <div className="relative h-full w-full max-w-sm bg-white shadow-2xl flex flex-col">
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="absolute right-3 top-3 z-10 rounded-full bg-stone-100 p-1.5 text-stone-600"
              >
                <X className="h-4 w-4" />
              </button>
              <CartPanel
                cart={cart}
                threadId={activeThreadId}
                onCartChanged={setCart}
                onOrderPlaced={(oid) => {
                  setActiveOrderIds((prev) => (prev.includes(oid) ? prev : [...prev, oid]));
                  setMobileCartOpen(false);
                }}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
