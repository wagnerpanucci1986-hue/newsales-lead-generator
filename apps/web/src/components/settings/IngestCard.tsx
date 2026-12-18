'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Token {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** Configurações → Entrada de leads: chaves para um agente externo mandar leads por API. */
export function IngestCard() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [endpoint, setEndpoint] = useState('');
  const [name, setName] = useState('Agente de captação');
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ tokens: Token[]; endpoint: string }>('/ingest/tokens')
      .then((r) => {
        setTokens(r.tokens);
        // No navegador, o endereço certo é o da própria página (o servidor pode não saber o nome público).
        setEndpoint(`${window.location.origin}/api/ingest/leads`);
      })
      .catch((err) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ token: string }>('/ingest/tokens', { method: 'POST', body: { name } });
      setCreated(r.token);
      setCopied(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar');
    }
  }

  async function revoke(t: Token) {
    if (!confirm(`Revogar a chave "${t.name}"? Quem usa esta chave deixa de conseguir enviar leads.`)) return;
    await api(`/ingest/tokens/${t.id}`, { method: 'DELETE' }).then(load).catch((err) => setError(err.message));
  }

  return (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="font-semibold">Entrada de leads</h2>
        <p className="text-sm text-slate-500">
          Para um agente ou outro sistema mandar leads direto para Contatos. Os leads entram numa lista, com etiquetas, sem duplicar e sem quem está bloqueado. Campanha continua sendo iniciada por uma pessoa. O formato está em docs/10-entrada-de-leads.md.
        </p>
      </div>
      <dl className="space-y-2 text-sm">
        <div>
          <dt className="font-medium">Por API</dt>
          <dd className="text-slate-600">POST <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-xs">{endpoint}</code> com o cabeçalho <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">Authorization: Bearer &lt;chave&gt;</code></dd>
        </div>
        <div>
          <dt className="font-medium">Por pasta</dt>
          <dd className="text-slate-600">Salve um arquivo .json, .csv ou .xlsx na pasta <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">entrada-leads</code>, ao lado do docker-compose.yml. A cada minuto o sistema importa e move para "processados" (ou "erros", com o motivo). Não precisa de chave.</dd>
        </div>
      </dl>

      {created && (
        <div role="status" className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <p className="font-medium">Chave criada. Copie agora: ela não aparece de novo.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-white px-2 py-1 text-xs">{created}</code>
            <button type="button" className="btn btn-secondary py-1 text-xs" onClick={() => void navigator.clipboard.writeText(created).then(() => setCopied(true))}>{copied ? 'Copiada' : 'Copiar'}</button>
            <button type="button" className="text-xs font-medium hover:underline" onClick={() => setCreated(null)}>Fechar</button>
          </div>
          <p className="text-xs">Guarde no lugar de segredos do agente, não no código nem em mensagens.</p>
        </div>
      )}

      {tokens.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          {tokens.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>
                <span className="font-medium">{t.name}</span> <code className="text-xs text-slate-500">{t.prefix}…</code>
                <span className="block text-xs text-slate-500">Criada em {new Date(t.createdAt).toLocaleDateString('pt-BR')} · {t.lastUsedAt ? `último uso ${new Date(t.lastUsedAt).toLocaleString('pt-BR')}` : 'nunca usada'}</span>
              </span>
              <button type="button" className="text-sm font-medium text-red-700 hover:underline" onClick={() => void revoke(t)}>Revogar</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="ing-name">Nome da chave</label>
          <input id="ing-name" className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <button className="btn btn-primary" disabled={!name.trim()}>Gerar chave</button>
      </form>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
    </section>
  );
}
