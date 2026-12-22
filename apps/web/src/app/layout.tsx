import type { Metadata } from 'next';
import { Barlow_Semi_Condensed, Inter } from 'next/font/google';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const barlow = Barlow_Semi_Condensed({ subsets: ['latin'], weight: ['600', '700', '800'], variable: '--font-barlow', display: 'swap' });

export const metadata: Metadata = { title: 'New Sales - SDR', description: 'Prospecção, atendimento e agendamento de reuniões pelo WhatsApp' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${inter.variable} ${barlow.variable}`}>
      <body>{children}</body>
    </html>
  );
}
