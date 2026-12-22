'use client';

import { AssistantChat } from '@/components/assistant/AssistantChat';

export default function AssistantPage() {
  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col px-4 py-6 md:px-8">
      <h1 className="text-xl font-semibold">Assistente</h1>
      <p className="mt-1 text-sm text-slate-500">Dúvidas sobre o sistema, números e relatórios com os dados reais. Ações só depois que você confirmar.</p>
      <div className="card mt-4 min-h-0 flex-1 overflow-hidden bg-slate-50 p-0" style={{ minHeight: '60vh' }}>
        <AssistantChat />
      </div>
    </div>
  );
}
