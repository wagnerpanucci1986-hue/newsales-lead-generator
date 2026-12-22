'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSocketEvent } from '@/lib/socket';

type Dropped = { id: string; nickname: string; status: string; reason: string | null; campaigns: string[] };

const LABEL: Record<string, string> = {
  DISCONNECTED: 'desconectado',
  BANNED: 'recusado pelo WhatsApp',
  SUSPECT: 'pausado automaticamente',
  CONNECTING: 'reconectando',
  QR_PENDING: 'aguardando QR Code',
};

/** Aviso no topo do painel: número que estava disparando campanha caiu. */
export function NumberAlerts() {
  const [numbers, setNumbers] = useState<Dropped[]>([]);
  const load = useCallback(() => {
    api<{ numbers: Dropped[] }>('/campaigns/alerts').then((r) => setNumbers(r.numbers)).catch(() => undefined);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 120_000);
    return () => clearInterval(t);
  }, [load]);
  useSocketEvent('number.status', () => setTimeout(load, 1500));

  // Reconectando dura segundos; só avisa o que precisa de ação.
  const shown = numbers.filter((n) => n.status !== 'CONNECTING');
  if (!shown.length) return null;
  return (
    <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 md:px-8">
      {shown.map((n) => (
        <p key={n.id}>
          <strong>{n.nickname}</strong> {LABEL[n.status] ?? n.status}: a campanha {n.campaigns.map((c) => `“${c}”`).join(', ')} não dispara por ele.{' '}
          {n.reason && <span className="text-red-700">({n.reason}) </span>}
          <Link href="/numeros" className="font-medium underline">Ver números</Link>
        </p>
      ))}
    </div>
  );
}
