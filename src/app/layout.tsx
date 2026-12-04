import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import dynamic from 'next/dynamic'
import SessionProvider from '@/components/providers/SessionProvider'
import ServiceWorkerRegistration from '@/components/ServiceWorkerRegistration'
import UpdateWatcher from '@/components/UpdateWatcher'
import { isProductionApp } from '@/lib/venues/slot-release-notice'
import './globals.css'

// process.env.NODE_ENV is a compile-time constant — webpack replaces it with
// the literal string at build time. In production the entire dynamic import()
// branch becomes dead code and is eliminated from the bundle. MSW and all
// mock fixtures are never shipped to production.
const MockProvider = process.env.NODE_ENV === 'development'
  ? dynamic(() => import('@/components/dev/MockProvider'), { ssr: false })
  : ({ children }: { children: React.ReactNode }) => <>{children}</>

// Body font — variable weight 100–900.
// display:'swap' lets text render immediately in the fallback font,
// then swaps when LexendDeca is ready. The fallback array lets
// next/font generate size-adjusted @font-face metrics so the
// layout barely shifts when the real font loads.
const lexendDeca = localFont({
  src: '../../public/fonts/LexendDeca-VariableFont_wght.ttf',
  variable: '--font-lexend',
  display: 'swap',
  fallback: ['system-ui', 'arial'],
  adjustFontFallback: false,
})

// Display/logo font — fixed weight 400.
// display:'block' suppresses the fallback flash on the logo text.
// The logo is small enough that invisible-for-<100ms is preferable
// to showing "LinkUp Golf" in Georgia briefly.
const caveatBrush = localFont({
  src: '../../public/fonts/CaveatBrush-Regular.ttf',
  variable: '--font-caveat',
  display: 'block',
  fallback: ['Georgia', 'serif'],
  adjustFontFallback: false,
})

export const metadata: Metadata = {
  title: 'LinkUp Golf',
  description: 'The LinkUp Golf member community',
  // The member app stays out of search and AI indexes; linkup.golf is the
  // public site (see src/app/robots.ts).
  robots: { index: false, follow: true },
  manifest: '/manifest.json',
  // Staging (app-dev.linkup.golf) and localhost wear a white-on-green tab icon
  // so they can't be mistaken for the live app in a row of tabs (Greg,
  // 2026-12-04). Production keeps /favicon.ico, which browsers find on their own.
  ...(isProductionApp(process.env.NEXT_PUBLIC_APP_URL)
    ? {}
    : {
        icons: {
          icon: [
            { url: '/icons/favicon-dev-32.png', sizes: '32x32', type: 'image/png' },
            { url: '/icons/favicon-dev-192.png', sizes: '192x192', type: 'image/png' },
          ],
        },
      }),
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'LinkUp Golf',
  },
  formatDetection: {
    telephone: false,
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: '#002669',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className={`${lexendDeca.variable} ${caveatBrush.variable}`}>
      <head>
        <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </head>
      <body className="font-sans bg-cream antialiased">
        <ServiceWorkerRegistration />
        <UpdateWatcher />
        <MockProvider>
          <SessionProvider>
            {children}
          </SessionProvider>
        </MockProvider>
      </body>
    </html>
  )
}
