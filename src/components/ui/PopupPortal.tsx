'use client'

// Renders a pop-up at the end of <body>, outside the page.
//
// A pop-up written inside a page sits inside the page's scrolling area
// (`.screen-content`). iPhone Safari keeps everything in that area beneath
// the bottom menu bar, whatever its z-index, so a bottom sheet's Confirm
// button ended up under the menu (Brock Bracamontes, 2026-12-16; the
// waitlist box, 2026-12-14). Out at <body> it is above the menu everywhere.
// React context still reaches it: a portal keeps its place in the React tree.

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

export default function PopupPortal({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  if (!mounted) return null
  return createPortal(children, document.body)
}
