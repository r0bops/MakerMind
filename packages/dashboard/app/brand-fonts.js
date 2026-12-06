import { Cormorant_Garamond, Inter, Josefin_Sans, Space_Grotesk } from 'next/font/google';

export const display = Space_Grotesk({ subsets: ['latin'], weight: ['400', '500', '700'], variable: '--font-display' });
export const text = Inter({ subsets: ['latin'], variable: '--font-text' });
export const serif = Cormorant_Garamond({ subsets: ['latin'], weight: ['300', '400'], style: ['normal', 'italic'], variable: '--font-serif' });
export const label = Josefin_Sans({ subsets: ['latin'], weight: ['300', '400'], variable: '--font-label' });
export const fonts = `${display.variable} ${text.variable} ${serif.variable} ${label.variable}`;
