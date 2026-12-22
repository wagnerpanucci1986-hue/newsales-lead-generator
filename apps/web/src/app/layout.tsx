import type { Metadata } from 'next';
import { Inter, Saira } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
// Saira: mesmo traço do Gestão de Licitações do logo.
const saira = Saira({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-saira', display: 'swap' });

export const metadata: Metadata = { title: 'New Sales - SDR', description: 'Prospecção, atendimento e agendamento de reuniões pelo WhatsApp' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${inter.variable} ${saira.variable}`}>
      <body>{children}</body>
    </html>
  );
}
