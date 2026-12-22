'use client';

import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { AssistantChat } from './AssistantChat';

/** Botão flutuante: abre o assistente por cima de qualquer tela (some na própria tela do assistente). */
export function AssistantButton() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  if (pathname.startsWith('/assistente')) return null;
  // Nas Conversas, sobe para não cobrir o botão Enviar.
  const lift = pathname.startsWith('/conversas');
  return (
    <>
      {open && (
        <div className={`fixed inset-x-2 ${lift ? 'bottom-36' : 'bottom-20'} z-40 flex h-[70dvh] flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50 shadow-2xl sm:inset-x-auto sm:right-4 sm:w-[420px]`}>
          <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 py-2">
            <span className="text-sm font-semibold">Assistente</span>
            <button className="text-slate-500 hover:text-slate-800" aria-label="Fechar assistente" onClick={() => setOpen(false)}>✕</button>
          </div>
          <div className="min-h-0 flex-1">
            <AssistantChat compact />
          </div>
        </div>
      )}
      <button
        className={`fixed ${lift ? 'bottom-24' : 'bottom-4'} right-4 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-brand-600 text-xl text-white shadow-lg hover:bg-brand-700`}
        aria-label={open ? 'Fechar assistente' : 'Abrir assistente'}
        title="Assistente do sistema"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? '✕' : '✨'}
      </button>
    </>
  );
}
