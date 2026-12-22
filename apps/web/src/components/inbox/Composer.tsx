'use client';

import { useRef, useState } from 'react';
import { api, apiUpload } from '@/lib/api';
import { formatSize, type Message } from '@/lib/inbox';

/** Campo de resposta: texto (Enter envia, Shift+Enter quebra linha) e um anexo. */
export function Composer({ conversationId, disabledReason, onSent }: { conversationId: string; disabledReason: string | null; onSent: (m: Message) => void }) {
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  // Texto antes da correção, para desfazer.
  const [undo, setUndo] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function correct() {
    if (fixing || !text.trim()) return;
    setFixing(true);
    setError(null);
    setNote(null);
    try {
      const r = await api<{ text: string; changed: boolean }>('/assist/correct', { method: 'POST', body: { text } });
      if (r.changed) {
        setUndo(text);
        setText(r.text);
        setNote('Texto corrigido. Revise antes de enviar.');
      } else setNote('Nenhuma correção necessária.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível corrigir');
    } finally {
      setFixing(false);
    }
  }
  const fileInput = useRef<HTMLInputElement>(null);

  async function send() {
    const body = text.trim();
    if (sending || (!body && !file)) return;
    setSending(true);
    setError(null);
    try {
      let res: { message: Message };
      if (file) {
        const form = new FormData();
        // Campos de texto antes do arquivo: o servidor lê o multipart em ordem.
        if (body) form.append('text', body);
        form.append('file', file);
        res = await apiUpload(`/conversations/${conversationId}/messages`, form);
      } else {
        res = await api(`/conversations/${conversationId}/messages`, { method: 'POST', body: { text: body } });
      }
      onSent(res.message);
      setText('');
      setUndo(null);
      setNote(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar');
    } finally {
      setSending(false);
    }
  }

  if (disabledReason) {
    return <p className="border-t border-slate-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{disabledReason}</p>;
  }

  return (
    <div className="border-t border-slate-200 bg-white p-3">
      {error && <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {note && (
        <p role="status" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
          {note}
          {undo !== null && <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => { setText(undo); setUndo(null); setNote(null); }}>Desfazer</button>}
        </p>
      )}
      {file && (
        <div className="mb-2 flex items-center justify-between gap-3 rounded-lg bg-slate-100 px-3 py-2 text-sm">
          <span className="min-w-0 truncate">📎 {file.name} <span className="text-slate-500">({formatSize(file.size)})</span></span>
          <button className="shrink-0 text-slate-500 hover:text-slate-800" aria-label="Remover anexo" onClick={() => { setFile(null); if (fileInput.current) fileInput.current.value = ''; }}>✕</button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <input ref={fileInput} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button className="btn btn-secondary px-3" aria-label="Anexar arquivo" title="Anexar arquivo" onClick={() => fileInput.current?.click()} disabled={sending}>📎</button>
        <textarea
          className="input max-h-40 min-h-[2.5rem] flex-1 resize-y"
          rows={1}
          placeholder={file ? 'Legenda (opcional)' : 'Escreva uma mensagem'}
          aria-label="Mensagem"
          // Corretor do navegador em português: sublinha erros e sugere no clique direito.
          spellCheck
          lang="pt-BR"
          autoCorrect="on"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (note) setNote(null);
          }}
          onKeyDown={(e) => {
            if (e.key.toLowerCase() === 'e' && e.ctrlKey && e.shiftKey) {
              e.preventDefault();
              void correct();
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="btn btn-secondary px-3" aria-label="Corrigir ortografia" title="Corrigir ortografia com IA (Ctrl+Shift+E)" onClick={() => void correct()} disabled={fixing || sending || !text.trim()}>{fixing ? '…' : '✨'}</button>
        <button className="btn btn-primary" onClick={() => void send()} disabled={sending || (!text.trim() && !file)}>{sending ? 'Enviando…' : 'Enviar'}</button>
      </div>
    </div>
  );
}
