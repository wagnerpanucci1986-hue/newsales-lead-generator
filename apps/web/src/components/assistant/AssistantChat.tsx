'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Markdown } from './Markdown';

type Action = { id: string; summary: string; state?: 'done' | 'canceled' | 'error'; result?: string };
type Msg = { role: 'user' | 'assistant'; content: string; actions?: Action[] };

const STORAGE = 'newsales.assistant.chat';
const SUGGESTIONS = [
  'Como estão os números e as campanhas agora?',
  'Relatório de ontem por número e por campanha',
  'Quais leads estão quentes e ainda sem reunião?',
  'Quais reuniões a Lici marcou para esta semana?',
  'Quantos follow-ups saem nos próximos dias?',
];

function loadHistory(): Msg[] {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE) ?? '[]') as Msg[];
  } catch {
    return [];
  }
}

/** Chat com o assistente do sistema. A conversa fica nesta aba (tela e botão flutuante compartilham). */
export function AssistantChat({ compact = false }: { compact?: boolean }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => setMessages(loadHistory()), []);
  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE, JSON.stringify(messages.slice(-40)));
    } catch {
      /* sem armazenamento: a conversa só vale enquanto a tela estiver aberta */
    }
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  async function send(text: string) {
    const content = text.trim();
    if (!content || busy) return;
    const next: Msg[] = [...messages, { role: 'user', content }];
    setMessages(next);
    setInput('');
    setBusy(true);
    setError(null);
    try {
      const history = next.slice(-20).map((m) => ({
        role: m.role,
        content: m.actions?.length ? `${m.content}\n\n[Ações propostas: ${m.actions.map((a) => `${a.summary} → ${a.state === 'done' ? 'confirmada e feita' : a.state === 'canceled' ? 'cancelada pelo usuário' : a.state === 'error' ? `falhou: ${a.result}` : 'não confirmada'}`).join('; ')}]` : m.content,
      }));
      const r = await api<{ text: string; actions: Action[] }>('/assistant/chat', { method: 'POST', body: { messages: history } });
      setMessages([...next, { role: 'assistant', content: r.text, actions: r.actions }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível falar com o assistente');
    } finally {
      setBusy(false);
    }
  }

  async function decide(msgIndex: number, action: Action, confirm: boolean) {
    const update = (patch: Partial<Action>) =>
      setMessages((list) => list.map((m, i) => (i === msgIndex ? { ...m, actions: m.actions?.map((a) => (a.id === action.id ? { ...a, ...patch } : a)) } : m)));
    try {
      if (confirm) {
        const r = await api<{ message: string }>(`/assistant/actions/${action.id}/confirm`, { method: 'POST' });
        update({ state: 'done', result: r.message });
      } else {
        await api(`/assistant/actions/${action.id}`, { method: 'DELETE' });
        update({ state: 'canceled' });
      }
    } catch (err) {
      update({ state: 'error', result: err instanceof Error ? err.message : 'falhou' });
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {messages.length === 0 && (
          <div className="space-y-3 text-sm text-slate-600">
            <p>Pergunte sobre números, campanhas, leads, reuniões e follow-ups, ou peça um relatório. Para ações (pausar campanha, ligar IA, agendar follow-up), eu proponho e você confirma.</p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.slice(0, compact ? 3 : 5).map((s) => (
                <button key={s} className="rounded-full border border-slate-200 px-3 py-1 text-left text-xs hover:bg-slate-50" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={m.role === 'user' ? 'flex justify-end' : ''}>
            <div className={`max-w-full rounded-xl px-3 py-2 text-sm ${m.role === 'user' ? 'max-w-[85%] bg-brand-600 text-white' : 'bg-white shadow-sm ring-1 ring-slate-200'}`}>
              {m.role === 'user' ? <p className="whitespace-pre-wrap break-words">{m.content}</p> : <Markdown text={m.content} />}
              {m.actions?.map((a) => (
                <div key={a.id} className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-900">
                  <p className="font-medium">{a.summary}</p>
                  {!a.state && (
                    <div className="mt-2 flex gap-2">
                      <button className="btn btn-primary" onClick={() => void decide(i, a, true)}>Confirmar</button>
                      <button className="btn btn-secondary" onClick={() => void decide(i, a, false)}>Cancelar</button>
                    </div>
                  )}
                  {a.state === 'done' && <p className="mt-1 text-emerald-800">✓ {a.result}</p>}
                  {a.state === 'canceled' && <p className="mt-1 text-slate-600">Cancelada.</p>}
                  {a.state === 'error' && <p className="mt-1 text-red-700">{a.result}</p>}
                </div>
              ))}
            </div>
          </div>
        ))}
        {busy && <p className="text-sm text-slate-500">Consultando o sistema…</p>}
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        <div ref={end} />
      </div>
      <form
        className="flex gap-2 border-t border-slate-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <textarea
          className="input min-h-[2.5rem] flex-1 resize-none"
          rows={compact ? 1 : 2}
          placeholder="Pergunte ao assistente…"
          value={input}
          spellCheck
          lang="pt-BR"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <div className="flex flex-col gap-1">
          <button className="btn btn-primary" disabled={busy || !input.trim()}>Enviar</button>
          {messages.length > 0 && (
            <button type="button" className="text-xs text-slate-500 hover:underline" onClick={() => setMessages([])}>
              Limpar
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
