// /robots.txt for the member app (app.linkup.golf).
//
// The app is for signed-in members; the public face of LinkUp Golf is the GHL
// website at linkup.golf. Crawling stays allowed on purpose: a search engine
// or AI crawler has to load a page to see its `noindex` (root layout's
// `metadata.robots`), and that is what takes the login page out of the
// indexes. A Disallow here would hide the noindex and leave the old listing.
// (2026-12-02: ChatGPT was reading "Membership by referral only" off the
// login page.)

import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', allow: '/' } }
}
