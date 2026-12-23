import { Gift, Bell, Smartphone, FileText, Settings, BadgeDollarSign, ShieldCheck, Flag, CreditCard, SlidersHorizontal, Send, UserRound, Users } from 'lucide-react'
import Icon, { type IconName } from '@/components/ui/Icon'
import { MEMBERS_SEE_HOSTS } from '@/lib/hosts/profile'
import { FEATURES } from '@/lib/features'
import type { MemberRoles } from '@/hooks/useMemberRoles'

export interface MoreItem {
  href: string
  label: string
  icon: React.ReactNode
  desc: string
  external?: boolean
}

export interface MoreGroup {
  group: string
  items: MoreItem[]
}

function svgIcon(name: IconName) {
  return <Icon name={name} className="w-5 h-5" />
}

// Icons must be module-level constants: SidebarNavLink is memoized on its
// props, and a freshly-created element on every render defeats that.
const PARTNER_APPLY_ITEM: MoreItem = {
  href: '/more/referral-partner',
  label: 'Referral Partner',
  icon: <BadgeDollarSign className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'Apply to earn commission on referrals',
}

const PARTNER_WORKSPACE_ITEM: MoreItem = {
  href: '/partner',
  label: 'Your Referrals',
  icon: <BadgeDollarSign className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'Your referrals, commission & payouts',
}

const HOST_WORKSPACE_ITEM: MoreItem = {
  href: '/host',
  label: 'Host Dashboard',
  icon: <Flag className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'Your events and who’s playing',
}

// Hosts only, like the workspace it opens (Greg, 2026-12-22).
const HOST_PROFILE_ITEM: MoreItem = {
  href: '/host/profile',
  label: 'Your Host Profile',
  icon: <UserRound className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'How members get to know you',
}

// In Community for everyone once MEMBERS_SEE_HOSTS is on; hosts only until then.
const MEET_HOSTS_ITEM: MoreItem = {
  href: '/meet-the-hosts',
  label: 'Meet Our Hosts',
  icon: <Users className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'The members who host rounds at their clubs',
}

const ADMIN_WORKSPACE_ITEM: MoreItem = {
  href: '/admin',
  label: 'Admin',
  icon: <ShieldCheck className="w-5 h-5" strokeWidth={1.9} />,
  desc: 'Manage members, bookings & content',
}

// Shared between the /more hub page (used on mobile, where the bottom nav's
// "More" tab links here) and the sidebar (tablet+), which lists these same
// items directly instead of hiding them behind a click.
export const MORE_ITEMS: MoreGroup[] = [
  {
    group: 'My account',
    items: [
      { href: '/more/profile', label: 'My Profile', icon: svgIcon('members'), desc: 'Edit your details and golf life' },
      { href: '/more/match-profile', label: 'Curated Introductions', icon: <SlidersHorizontal className="w-5 h-5" strokeWidth={1.9} />, desc: 'Introductions from the LinkUp team' },
      // Sits right under Curated Introductions, the free benefit it extends (Greg, 2026-12-12).
      { href: '/more/external-outreach', label: 'External Outreach', icon: <Send className="w-5 h-5" strokeWidth={1.9} />, desc: 'We reach prospects who fit your ideal client' },
      ...(FEATURES.FOCUS_LINKUPS ? [{ href: '/more/focus-linkups', label: 'Focus LinkUps', icon: svgIcon('focus-linkup'), desc: 'Manage your category subscriptions' }] : []),
      { href: '/more/referrals', label: 'Refer a Member', icon: svgIcon('new-member'), desc: 'Invite someone to the community' },
      PARTNER_APPLY_ITEM,
      { href: '/more/payments', label: 'Payments', icon: <CreditCard className="w-5 h-5" strokeWidth={1.9} />, desc: 'Your membership card, and cancellation fees' },
    ],
  },
  {
    group: 'Community',
    items: [
      ...(MEMBERS_SEE_HOSTS ? [MEET_HOSTS_ITEM] : []),
      { href: '/more/events', label: 'Member Events', icon: svgIcon('next-round'), desc: 'Browse and submit community events' },
      { href: '/more/announcements', label: 'Announcements', icon: svgIcon('announcement'), desc: 'Community news and updates' },
      { href: '/more/promotions', label: 'Member Offers', icon: <Gift className="w-5 h-5" strokeWidth={1.9} />, desc: 'Exclusive deals for members' },
    ],
  },
  {
    group: 'Settings',
    items: [
      { href: '/more/notifications', label: 'Notification Log', icon: <Bell className="w-5 h-5" strokeWidth={1.9} />, desc: 'View your notification history' },
      { href: '/more/settings', label: 'Preferences', icon: <Settings className="w-5 h-5" strokeWidth={1.9} />, desc: 'Notifications, text size & display' },
      { href: '/more/install', label: 'Install App', icon: <Smartphone className="w-5 h-5" strokeWidth={1.9} />, desc: 'Add LinkUp Golf to your home screen' },
      { href: 'https://www.linkup.golf/terms-and-community-standards', label: 'Terms & Community Standards', icon: <FileText className="w-5 h-5" strokeWidth={1.9} />, desc: 'Our terms of service and community guidelines', external: true },
    ],
  },
]

/**
 * The nav groups for a member with the given roles.
 *
 * A member holding a role gets a "Workspaces" group linking into that role's
 * own interface (/admin, /partner). Once someone is a referral partner the
 * "apply" item is redundant, so it drops out in favour of the workspace link.
 */
export function getMoreItems(roles: MemberRoles): MoreGroup[] {
  const workspaceItems: MoreItem[] = []
  if (roles.isHost) workspaceItems.push(HOST_WORKSPACE_ITEM, HOST_PROFILE_ITEM, ...(MEMBERS_SEE_HOSTS ? [] : [MEET_HOSTS_ITEM]))
  if (roles.isPartner) workspaceItems.push(PARTNER_WORKSPACE_ITEM)
  if (roles.isAdmin) workspaceItems.push(ADMIN_WORKSPACE_ITEM)

  // Once someone holds a role the matching "apply" item is redundant, so it
  // drops out in favour of the workspace link.
  const hiddenApplyHrefs = new Set<string>()
  if (roles.isPartner) hiddenApplyHrefs.add(PARTNER_APPLY_ITEM.href)

  const groups = hiddenApplyHrefs.size
    ? MORE_ITEMS.map(g => ({
        ...g,
        items: g.items.filter(i => !hiddenApplyHrefs.has(i.href)),
      }))
    : MORE_ITEMS

  return workspaceItems.length
    ? [{ group: 'Workspaces', items: workspaceItems }, ...groups]
    : groups
}
