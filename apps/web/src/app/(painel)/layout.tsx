'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AssistantButton } from '@/components/assistant/AssistantButton';
import { NumberAlerts } from '@/components/NumberAlerts';
import { LogoMark } from '@/components/brand/Logo';
import { NavIcon } from '@/components/brand/NavIcon';
import { AuthProvider, useAuth } from '@/lib/auth';

// Novas seções entram aqui conforme as fases são entregues.
// roles: quem enxerga a seção (o servidor também barra o acesso).
const ALL = ['ADMIN', 'MANAGER', 'AGENT'] as const;
const MANAGERS = ['ADMIN', 'MANAGER'] as const;
const NAV: { href: string; label: string; roles: readonly string[] }[] = [
  { href: '/dashboard', label: 'Dashboard', roles: ALL },
  { href: '/assistente', label: 'Assistente', roles: MANAGERS },
  { href: '/conversas', label: 'Conversas', roles: ALL },
  { href: '/captacao', label: 'Captação', roles: MANAGERS },
  { href: '/campanhas', label: 'Campanhas', roles: MANAGERS },
  { href: '/sdr', label: 'SDR (IA)', roles: MANAGERS },
  { href: '/contatos', label: 'Contatos', roles: MANAGERS },
  { href: '/automacoes', label: 'Automações', roles: MANAGERS },
  { href: '/numeros', label: 'Números', roles: ALL },
  { href: '/usuarios', label: 'Usuários', roles: ['ADMIN'] },
  { href: '/configuracoes', label: 'Configurações', roles: MANAGERS },
];

const ROLE_LABEL = { ADMIN: 'Administrador', MANAGER: 'Gestor', AGENT: 'Atendente' } as const;

const ICON: Record<string, string> = {
  '/dashboard': 'dashboard', '/assistente': 'assistente', '/conversas': 'conversas', '/captacao': 'captacao', '/campanhas': 'campanhas',
  '/sdr': 'sdr', '/contatos': 'contatos', '/automacoes': 'automacoes', '/numeros': 'numeros', '/usuarios': 'usuarios', '/configuracoes': 'configuracoes',
};

function Shell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const initial = (user.name.trim()[0] ?? '?').toUpperCase();
  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <aside className="flex shrink-0 items-center gap-2 bg-ink px-2 py-2 text-white md:w-28 md:flex-col md:items-stretch md:px-2 md:py-3">
        <Link href="/dashboard" className="flex shrink-0 items-center justify-center md:pb-3" title="New Sales - SDR">
          <LogoMark className="h-9 w-9 md:h-11 md:w-11" />
          <span className="sr-only">New Sales - SDR</span>
        </Link>
        <nav className="flex min-w-0 flex-1 gap-1 overflow-x-auto md:flex-col md:overflow-y-auto md:overflow-x-visible">
          {NAV.filter((item) => item.roles.includes(user.role)).map((item) => {
            const active = pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex shrink-0 flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 text-center text-[11px] font-semibold leading-tight ${active ? 'bg-sun text-ink' : 'text-white/85 hover:bg-white/10 hover:text-white'}`}
              >
                <NavIcon name={ICON[item.href] ?? 'dashboard'} className="h-5 w-5" />
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex shrink-0 items-center gap-2 md:flex-col md:gap-1 md:pt-2">
          <Link href="/perfil" className="flex h-10 w-10 items-center justify-center rounded-full bg-sun font-display text-lg font-bold text-ink hover:brightness-110" title={`${user.name} · ${ROLE_LABEL[user.role]} (minha conta)`}>
            {initial}
          </Link>
          <button onClick={logout} className="rounded-lg px-2 py-1 text-xs font-semibold text-white/85 hover:bg-white/10 hover:text-white">Sair</button>
        </div>
      </aside>
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {user.role !== 'AGENT' && <NumberAlerts />}
        {children}
      </main>
      {user.role !== 'AGENT' && <AssistantButton />}
    </div>
  );
}

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <Shell>{children}</Shell>
    </AuthProvider>
  );
}
