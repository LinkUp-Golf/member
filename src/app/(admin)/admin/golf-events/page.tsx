'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useForm, Controller } from 'react-hook-form'
import Image from 'next/image'
import {
  AdminPageHeader, AdminButton, Badge, StatCard,
} from '@/components/admin/AdminUI'
import Select from '@/components/ui/Select'
import MediaUpload from '@/components/ui/MediaUpload'
import PaymentOptionsPicker from '@/components/payments/PaymentOptionsPicker'
import {
  coursePaymentOptions,
  offersPayNow,
  requiresPaymentUrl,
  type PaymentOption,
} from '@/lib/bookings/payment-options'
import { maxNonMemberGuests } from '@/lib/bookings/guest-policy'
import {
  DEFAULT_NOTICE_BODY,
  DEFAULT_NOTICE_HOURS,
  DEFAULT_NOTICE_MIN_PLAYERS,
  NOTICE_PLACEHOLDERS,
  invalidEmails,
} from '@/lib/venues/slot-release-notice'
import { daysUntil } from '@/lib/bookings/lead-time'
import { MAX_PINNED_COURSES } from '@/lib/constants'
import { CLUB_RULES_MAX_LENGTH, CLUB_RULES_TOO_LONG_MESSAGE } from '@/lib/venues/club-rules'
import { autoShortName, SHORT_NAME_MAX_LENGTH } from '@/lib/venues/short-name'
import type { Course, CourseApprovalStatus } from '@/types'

type FilterTab = 'pending' | 'active' | 'rejected' | 'archived'

const STATUS_META: Record<CourseApprovalStatus, { label: string; colour: 'green' | 'yellow' | 'red' | 'gray' }> = {
  pending:  { label: 'Pending',  colour: 'yellow' },
  active:   { label: 'Active',   colour: 'green'  },
  rejected: { label: 'Rejected', colour: 'red'    },
  archived: { label: 'Archived', colour: 'gray'   },
}

const FILTER_LABELS: Record<FilterTab, string> = {
  pending:  'Pending',
  active:   'Active',
  rejected: 'Rejected',
  archived: 'Archived',
}

// The courses.logo_url default (20260701000003_courses_logo_url.sql). A
// host-proposed course carries it until someone uploads the real thing, which is
// worth flagging before it goes live rather than after a member sees it.
const PLACEHOLDER_LOGO = '/course-logo-fallback.svg'

const TIMEZONES = [
  'America/Los_Angeles', 'America/Denver', 'America/Chicago',
  'America/New_York', 'America/Phoenix', 'Pacific/Honolulu',
]

interface CourseRow extends Course {
  requester?: { first_name: string; last_name: string } | null
}


function toSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function DotsVertical() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4">
      <circle cx="12" cy="5" r="1.75" />
      <circle cx="12" cy="12" r="1.75" />
      <circle cx="12" cy="19" r="1.75" />
    </svg>
  )
}

function MapPinIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z" />
    </svg>
  )
}

function MapIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 6.75V15m6-6v8.25m.503 3.498l4.875-2.437c.381-.19.622-.58.622-1.006V4.82c0-.836-.88-1.38-1.628-1.006l-3.869 1.934c-.317.159-.69.159-1.006 0L9.503 3.252a1.125 1.125 0 00-1.006 0L3.622 5.689C3.24 5.88 3 6.27 3 6.695V19.18c0 .836.88 1.38 1.628 1.006l3.869-1.934c.317-.159.69-.159 1.006 0l4.994 2.497c.317.159.69.159 1.006 0z" />
    </svg>
  )
}

function GlobeIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 017.843 4.582M12 3a8.997 8.997 0 00-7.843 4.582m15.686 0A11.953 11.953 0 0112 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0121 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0112 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 013 12c0-1.605.42-3.113 1.157-4.418" />
    </svg>
  )
}

function CourseMenuItem({ label, danger, disabled, onClick }: { label: string; danger?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="w-full text-left px-4 py-2.5 text-sm hover:bg-gray-50 transition-colors disabled:opacity-50"
      style={{ color: danger ? '#dc2626' : '#1a2e1a' }}
    >
      {label}
    </button>
  )
}

// Portaled to document.body (not rendered inline) so the dropdown can
// escape the .card list's overflow-hidden clip; position is measured
// from the trigger button via getBoundingClientRect, same approach as
// the shared Select component.
function CourseActionsMenu({ children }: { children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top?: number; bottom?: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)

  const MENU_WIDTH = 160

  const updatePosition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const openUp = window.innerHeight - rect.bottom < 220
    const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), window.innerWidth - MENU_WIDTH - 8)
    setCoords(
      openUp
        ? { bottom: window.innerHeight - rect.top + 4, left }
        : { top: rect.bottom + 4, left }
    )
  }, [])

  const close = useCallback(() => setOpen(false), [])

  const toggle = useCallback(() => {
    if (!open) updatePosition()
    setOpen(o => !o)
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    function handle(e: MouseEvent) {
      const target = e.target as Node
      if (triggerRef.current?.contains(target)) return
      if (dropdownRef.current?.contains(target)) return
      close()
    }
    document.addEventListener('mousedown', handle)
    return () => document.removeEventListener('mousedown', handle)
  }, [open, close])

  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, updatePosition])

  return (
    <div className="relative flex-shrink-0 sm:hidden">
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-label="Course actions"
        className="w-7 h-7 flex items-center justify-center rounded-full text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
      >
        <DotsVertical />
      </button>

      {open && coords && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={dropdownRef}
            className="fixed z-50 rounded-xl shadow-lg border border-gray-100 overflow-hidden bg-white"
            style={{ top: coords.top, bottom: coords.bottom, left: coords.left, width: MENU_WIDTH }}
          >
            {children(close)}
          </div>,
          document.body
        )}
    </div>
  )
}

export default function AdminCoursesPage() {
  const [courses, setCourses] = useState<CourseRow[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<FilterTab>('pending')
  const [processing, setProcessing] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [editingCourse, setEditingCourse] = useState<CourseRow | null>(null)
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [rejectingId, setRejectingId] = useState<string | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [managingSlots, setManagingSlots] = useState<CourseRow | null>(null)
  const [openingDays, setOpeningDays] = useState<CourseRow | null>(null)
  const [reordering, setReordering] = useState(false)
  const [reorderList, setReorderList] = useState<CourseRow[]>([])
  const [savingOrder, setSavingOrder] = useState(false)

  const showToast = (msg: string, ok = true) => {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 3500)
  }

  const loadCourses = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/admin/courses')
    const json = await res.json().catch(() => ({}))
    if (!res.ok) showToast(json.error ?? 'Failed to load courses.', false)
    setCourses(Array.isArray(json.courses) ? json.courses : [])
    setLoading(false)
  }, [])

  useEffect(() => { loadCourses() }, [loadCourses])

  async function approveCourse(course: CourseRow) {
    setProcessing(course.id)
    const res = await fetch(`/api/admin/courses/${course.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve' }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) {
      const published = Number(json.publishedEvents ?? 0)
      const held = Number(json.heldEvents ?? 0)
      showToast(
        'Course approved.' +
          // Said out loud: approving the course publishes the host rounds the
          // calendar can actually take, and an admin should know both halves —
          // especially the held ones, which are now waiting on them.
          (published > 0
            ? ` ${published} host round${published === 1 ? '' : 's'} published.`
            : '') +
          (held > 0
            ? ` ${held} held — the calendar has nothing open on those dates.`
            : ''),
        // A held round needs an admin to do something, so it isn't good news.
        held === 0,
      )
    } else showToast(json.error ?? 'Approval failed.', false)
    setApprovingId(null)
    await loadCourses()
    setProcessing(null)
  }

  async function rejectCourse(course: CourseRow) {
    if (!rejectReason.trim()) { showToast('Please enter a rejection reason.', false); return }
    setProcessing(course.id)
    const res = await fetch(`/api/admin/courses/${course.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject', rejection_reason: rejectReason.trim() }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) { showToast('Course rejected.'); setRejectingId(null); setRejectReason('') }
    else showToast(json.error ?? 'Rejection failed.', false)
    await loadCourses()
    setProcessing(null)
  }

  async function deleteCourse(course: CourseRow, reason: string) {
    setProcessing(course.id)
    // The row is about to be gone, so this note becomes the whole record of the
    // decision in admin_audit_log. The server requires it too.
    const res = await fetch(`/api/admin/courses/${course.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) {
      showToast('Course deleted.')
      setDeletingId(null)
    } else {
      // Surface each blocking reason separately so admin knows what to fix
      const reasons: string[] = json.reasons ?? []
      if (reasons.length) {
        showToast(`Cannot delete: ${reasons[0]}`, false)
      } else {
        showToast(json.error ?? 'Delete failed.', false)
      }
    }
    await loadCourses()
    setProcessing(null)
  }

  async function toggleActive(course: CourseRow, active: boolean) {
    setProcessing(course.id)
    const res = await fetch(`/api/admin/courses/${course.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approval_status: active ? 'archived' : 'active' }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) showToast(active ? 'Course archived.' : 'Course reactivated.')
    else showToast(json.error ?? 'Update failed.', false)
    await loadCourses()
    setProcessing(null)
  }

  // Pinning docks the venue above the month agenda on the member Book screen,
  // stuck there while the agenda scrolls. Up to MAX_PINNED_COURSES at once, the
  // same shape as the cap on pinned announcements — the server counts, and a
  // refusal comes back as the toast below.
  async function togglePinned(course: CourseRow, pinned: boolean) {
    setProcessing(course.id)
    const res = await fetch(`/api/admin/courses/${course.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinned }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) showToast(pinned ? 'Course pinned to the booking screen.' : 'Course unpinned.')
    else showToast(json.error ?? 'Update failed.', false)
    await loadCourses()
    setProcessing(null)
  }

  const grouped = {
    pending:  courses.filter(c => c.approval_status === 'pending'),
    active:   courses.filter(c => c.approval_status === 'active'),
    rejected: courses.filter(c => c.approval_status === 'rejected'),
    archived: courses.filter(c => c.approval_status === 'archived'),
  }
  const filtered = grouped[filter]

  // Pinning is capped the same way pinned announcements are; the server is the
  // authority, this just stops the button offering a pin that would be refused.
  const pinnedCount = grouped.active.filter(c => c.pinned).length
  const pinMaxed = pinnedCount >= MAX_PINNED_COURSES

  function startReorder() {
    setReorderList([...grouped.active])
    setReordering(true)
  }

  function cancelReorder() {
    setReordering(false)
    setReorderList([])
  }

  function moveCourse(index: number, dir: -1 | 1) {
    setReorderList(list => {
      const target = index + dir
      if (target < 0 || target >= list.length) return list
      const next = [...list]
      const [moved] = next.splice(index, 1)
      if (!moved) return list
      next.splice(target, 0, moved)
      return next
    })
  }

  async function saveOrder() {
    setSavingOrder(true)
    const res = await fetch('/api/admin/courses/reorder', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderedIds: reorderList.map(c => c.id) }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok) {
      showToast('Course order saved.')
      setReordering(false)
      setReorderList([])
      await loadCourses()
    } else {
      showToast(json.error ?? 'Failed to save order.', false)
    }
    setSavingOrder(false)
  }

  return (
    <div className="p-4 sm:p-8">
      <div className="flex items-start justify-between gap-4 mb-6">
        <AdminPageHeader
          title="Courses"
          description="Manage bookable golf courses and their GHL calendars"
        />
        <button
          onClick={() => { setEditingCourse(null); setShowCreate(true) }}
          className="flex-shrink-0 px-4 py-2 rounded-xl bg-green-900 text-white text-sm font-semibold hover:bg-green-800 transition-colors"
        >
          + Add Course
        </button>
      </div>

      {toast && (
        <div className={`fixed top-6 right-6 z-50 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${
          toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'
        }`}>
          {toast.msg}
        </div>
      )}

      {!loading && (
        <div className="grid grid-cols-4 gap-3 mb-6">
          <StatCard label="Pending"  value={grouped.pending.length}  sub="Awaiting approval" colour="blue" />
          <StatCard label="Active"   value={grouped.active.length}   sub="Bookable"           colour="green" />
          <StatCard label="Rejected" value={grouped.rejected.length} sub="Declined"           colour="gray" />
          <StatCard label="Archived" value={grouped.archived.length} sub="Closed"             colour="gray" />
        </div>
      )}

      <div className="flex gap-1.5 mb-5 flex-wrap">
        {(Object.keys(FILTER_LABELS) as FilterTab[]).map(tab => (
          <button
            key={tab}
            onClick={() => { setFilter(tab); cancelReorder() }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === tab
                ? 'bg-green-900 text-white'
                : 'bg-white border border-gray-200 text-gray-600 hover:bg-gray-50'
            }`}
          >
            {FILTER_LABELS[tab]}
            {grouped[tab].length > 0 && (
              <span className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${
                filter === tab ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-500'
              }`}>
                {grouped[tab].length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Reorder controls — Active tab only. The saved order is what members
          see on the Book ("select an event") screen. */}
      {filter === 'active' && !loading && grouped.active.length > 1 && (
        <div className="flex items-center justify-between gap-3 mb-4">
          <p className="text-xs text-gray-500">
            {reordering
              ? 'Use the arrows to reorder, then save. This is the order members see when booking.'
              : <>
                  Set the order courses appear to members on the booking screen. Pin one to dock it
                  above the month agenda — <span className="font-medium text-gray-600">{pinnedCount} / {MAX_PINNED_COURSES} pinned</span>.
                </>}
          </p>
          {reordering ? (
            <div className="flex items-center gap-2 flex-shrink-0">
              <button
                onClick={cancelReorder}
                disabled={savingOrder}
                className="px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={saveOrder}
                disabled={savingOrder}
                className="px-3 py-1.5 rounded-lg bg-green-900 text-white text-xs font-semibold hover:bg-green-800 disabled:opacity-50"
              >
                {savingOrder ? 'Saving…' : 'Save order'}
              </button>
            </div>
          ) : (
            <button
              onClick={startReorder}
              className="flex-shrink-0 px-3 py-1.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-600 hover:bg-gray-50"
            >
              Reorder
            </button>
          )}
        </div>
      )}

      {reordering ? (
        <div className="card">
          {reorderList.map((course, i) => (
            <div
              key={course.id}
              className="flex items-center gap-3 px-4 py-3"
              style={{ borderBottom: i < reorderList.length - 1 ? '1px solid rgba(0,38,105,0.06)' : 'none' }}
            >
              <span className="text-xs font-semibold text-gray-400 w-5 text-center flex-shrink-0">{i + 1}</span>
              <div
                className="relative w-10 h-10 rounded-lg overflow-hidden flex-shrink-0"
                style={{ background: 'rgba(0,38,105,0.03)' }}
              >
                <Image src={course.logo_url} alt="" fill unoptimized className="object-contain" />
              </div>
              <h3 className="flex-1 min-w-0 font-medium text-sm text-gray-900 truncate">{course.name}</h3>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  onClick={() => moveCourse(i, -1)}
                  disabled={i === 0 || savingOrder}
                  aria-label="Move up"
                  className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 15l7-7 7 7" />
                  </svg>
                </button>
                <button
                  onClick={() => moveCourse(i, 1)}
                  disabled={i === reorderList.length - 1 || savingOrder}
                  aria-label="Move down"
                  className="w-8 h-8 flex items-center justify-center rounded-lg border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : loading ? (
        <div className="space-y-4">{[1,2,3].map(i => <div key={i} className="h-32 bg-gray-100 rounded-xl animate-pulse" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20">
          <p className="text-4xl mb-3">⛳</p>
          <p className="text-lg font-semibold text-gray-700 mb-1">No {FILTER_LABELS[filter].toLowerCase()} courses</p>
          <p className="text-sm text-gray-400">{filter === 'pending' ? 'Nothing awaiting review.' : 'None yet.'}</p>
          {filter === 'active' && (
            <button onClick={() => { setEditingCourse(null); setShowCreate(true) }} className="mt-4 px-4 py-2 rounded-xl bg-green-900 text-white text-sm font-semibold hover:bg-green-800">
              Add your first course
            </button>
          )}
        </div>
      ) : (
        <div className="card">
          {filtered.map((course, i) => {
            const sm = STATUS_META[course.approval_status]
            const isProcessing = processing === course.id
            const isRejecting = rejectingId === course.id

            return (
              <div
                key={course.id}
                className="flex items-start gap-3 px-4 py-4"
                style={{ borderBottom: i < filtered.length - 1 ? '1px solid rgba(0,38,105,0.06)' : 'none' }}
              >
                {/* Venue logo — fixed square, pinned to the top like the
                    member booking card, so it never stretches with content. */}
                <div
                  className="relative w-24 h-24 aspect-square self-start rounded-xl overflow-hidden flex-shrink-0"
                  style={{ background: 'rgba(0,38,105,0.03)' }}
                >
                  <Image src={course.logo_url} alt="" fill unoptimized className="object-contain" />
                </div>

                <div className="flex-1 min-w-0 flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="font-semibold text-gray-900 truncate min-w-0">
                        {course.booking_url ? (
                          <a
                            href={course.booking_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={e => e.stopPropagation()}
                            className="hover:text-blue-700 hover:underline"
                          >
                            {course.name}
                          </a>
                        ) : course.name}
                      </h3>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {course.approval_status !== 'active' && (
                          <Badge label={sm.label} colour={sm.colour} />
                        )}
                        {course.ghl_calendar_id && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">Calendar ✓</span>
                        )}
                        {course.ghl_group_id && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 font-medium">Group ✓</span>
                        )}
                        {course.custom_slots_enabled && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 font-medium">Custom slots</span>
                        )}
                        {course.pinned && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-yellow-50 text-yellow-800 font-medium">📌 Pinned</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      {course.map_link && (
                        <a
                          href={course.map_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={e => e.stopPropagation()}
                          aria-label="View on map"
                          className="flex items-center justify-center w-6 h-6 text-gray-400 hover:text-blue-600 transition-colors"
                        >
                          <MapIcon className="w-4 h-4" />
                        </a>
                      )}
                      {course.booking_url && (
                        <a
                          href={course.booking_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={e => e.stopPropagation()}
                          aria-label="Visit website"
                          className="flex items-center justify-center w-6 h-6 text-gray-400 hover:text-blue-600 transition-colors"
                        >
                          <GlobeIcon className="w-4 h-4" />
                        </a>
                      )}

                      {/* Mobile-only 3-dot actions menu — portaled so it can't
                          be clipped by the .card container's overflow-hidden */}
                      <CourseActionsMenu>
                      {(closeMenu) => (
                        <>
                          {course.approval_status === 'pending' && !isRejecting && (
                            <>
                              <CourseMenuItem label={isProcessing ? 'Approving…' : 'Approve'} disabled={isProcessing} onClick={() => { setApprovingId(course.id); closeMenu() }} />
                              <CourseMenuItem label="Reject" danger disabled={isProcessing} onClick={() => { setRejectingId(course.id); setRejectReason(''); closeMenu() }} />
                            </>
                          )}
                          {course.approval_status === 'active' && (
                            <CourseMenuItem
                              label={course.pinned ? 'Unpin' : 'Pin to booking'}
                              disabled={isProcessing || (!course.pinned && pinMaxed)}
                              onClick={() => { togglePinned(course, !course.pinned); closeMenu() }}
                            />
                          )}
                          {course.approval_status === 'active' && (
                            <CourseMenuItem label={isProcessing ? '…' : 'Archive'} disabled={isProcessing} onClick={() => { toggleActive(course, true); closeMenu() }} />
                          )}
                          {course.approval_status === 'archived' && (
                            <CourseMenuItem label={isProcessing ? '…' : 'Reactivate'} disabled={isProcessing} onClick={() => { toggleActive(course, false); closeMenu() }} />
                          )}
                          {course.approval_status === 'active' && course.custom_slots_enabled && (
                            <CourseMenuItem label="Manage slots" disabled={isProcessing} onClick={() => { setManagingSlots(course); closeMenu() }} />
                          )}
                          {course.approval_status === 'active' && (
                            <CourseMenuItem label="Open days" disabled={isProcessing} onClick={() => { setOpeningDays(course); closeMenu() }} />
                          )}
                          <CourseMenuItem label="Edit" disabled={isProcessing} onClick={() => { setEditingCourse(course); setShowCreate(true); closeMenu() }} />
                          <CourseMenuItem label="Delete" danger disabled={isProcessing} onClick={() => { setDeletingId(course.id); closeMenu() }} />
                        </>
                      )}
                    </CourseActionsMenu>
                    </div>
                  </div>

                  {(course.city || course.state || course.address) && (
                    <p className="text-xs text-gray-500 flex items-center gap-1">
                      {course.map_link ? (
                        <a
                          href={course.map_link}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={e => e.stopPropagation()}
                          aria-label="View on map"
                          className="flex-shrink-0 text-gray-400 hover:text-blue-600 transition-colors"
                        >
                          <MapPinIcon className="w-3.5 h-3.5" />
                        </a>
                      ) : (
                        <MapPinIcon className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                      )}
                      <span>
                        {[course.city, course.state].filter(Boolean).join(', ')}
                        {course.address ? ` - ${course.address}` : ''}
                      </span>
                    </p>
                  )}

                  {course.cost_per_player != null && (
                    <p className="text-xs font-bold text-gray-700">${course.cost_per_player}/player</p>
                  )}

                  {/* GHL access tags */}
                  <div className="flex flex-wrap gap-1">
                    {(course.required_tags ?? []).length > 0
                      ? (course.required_tags ?? []).map(t => (
                          <span key={t} className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-green-50 text-green-700">
                            {t}
                          </span>
                        ))
                      : <span className="text-[10px] text-gray-400 italic">No access tags</span>
                    }
                  </div>

                  {course.approval_status === 'active' && !course.payment_url && offersPayNow(course) && (
                    <p className="text-xs text-amber-600 bg-amber-50 rounded-lg px-3 py-1.5">
                      ⚠️ No payment link — this course is hidden from members until one is set. Edit the course to add it.
                    </p>
                  )}

                  {/* Said before Approve is pressed, not after. A host-proposed
                      course arrives with no payment link and the placeholder
                      logo, and approving it without those produced a course
                      that was live, calendared and invisible. Not said at all
                      for a pay-at-club venue, which needs no link — and which is
                      what a host's proposed club is created as. */}
                  {course.approval_status === 'pending' && !course.payment_url && offersPayNow(course) && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-1.5">
                      ⚠️ Needs a payment link before it can be approved — members
                      can&apos;t pay for a booking without one. Edit the course to add it.
                    </p>
                  )}

                  {course.approval_status === 'pending' && course.logo_url === PLACEHOLDER_LOGO && (
                    <p className="text-xs text-gray-500 bg-gray-50 rounded-lg px-3 py-1.5">
                      Still on the placeholder logo — members will see it as-is unless one is uploaded.
                    </p>
                  )}

                  {course.requester && (
                    <p className="text-xs text-gray-400">
                      Requested by <span className="font-medium text-gray-600">{course.requester.first_name} {course.requester.last_name}</span>
                    </p>
                  )}

                  {course.rejection_reason && (
                    <p className="text-xs text-red-600 bg-red-50 rounded-lg px-3 py-2">Reason: {course.rejection_reason}</p>
                  )}

                  {isRejecting && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Rejection reason (required)"
                        value={rejectReason}
                        onChange={e => setRejectReason(e.target.value)}
                        className="flex-1 text-sm px-3 py-2 rounded-lg border border-gray-200 outline-none focus:border-red-300"
                      />
                      <button onClick={() => rejectCourse(course)} disabled={isProcessing || !rejectReason.trim()} className="px-3 py-2 rounded-lg bg-red-600 text-white text-xs font-medium disabled:opacity-50">
                        {isProcessing ? '…' : 'Confirm'}
                      </button>
                      <button onClick={() => { setRejectingId(null); setRejectReason('') }} className="px-3 py-2 rounded-lg border border-gray-200 text-xs text-gray-600">Cancel</button>
                    </div>
                  )}

                  {/* Actions — desktop only; mobile uses the 3-dot menu above */}
                  <div className="hidden sm:flex items-center justify-end gap-1.5 flex-wrap pt-1">
                    {course.approval_status === 'pending' && !isRejecting && (
                      <>
                        <AdminButton label={isProcessing ? 'Approving…' : 'Approve'} onClick={() => setApprovingId(course.id)} variant="primary" size="sm" disabled={isProcessing} />
                        <AdminButton label="Reject" onClick={() => { setRejectingId(course.id); setRejectReason('') }} variant="danger" size="sm" disabled={isProcessing} />
                      </>
                    )}
                    {course.approval_status === 'active' && (
                      <AdminButton
                        label={course.pinned ? 'Unpin' : 'Pin to booking'}
                        onClick={() => togglePinned(course, !course.pinned)}
                        variant={course.pinned ? 'gold' : 'ghost'}
                        size="sm"
                        disabled={isProcessing || (!course.pinned && pinMaxed)}
                      />
                    )}
                    {course.approval_status === 'active' && (
                      <AdminButton label={isProcessing ? '…' : 'Archive'} onClick={() => toggleActive(course, true)} variant="ghost" size="sm" disabled={isProcessing} />
                    )}
                    {course.approval_status === 'archived' && (
                      <AdminButton label={isProcessing ? '…' : 'Reactivate'} onClick={() => toggleActive(course, false)} variant="ghost" size="sm" disabled={isProcessing} />
                    )}
                    {course.approval_status === 'active' && course.custom_slots_enabled && (
                      <AdminButton label="Manage slots" onClick={() => setManagingSlots(course)} variant="ghost" size="sm" disabled={isProcessing} />
                    )}
                    {course.approval_status === 'active' && (
                      <AdminButton label="Open days" onClick={() => setOpeningDays(course)} variant="ghost" size="sm" disabled={isProcessing} />
                    )}
                    <AdminButton label="Edit" onClick={() => { setEditingCourse(course); setShowCreate(true) }} variant="ghost" size="sm" disabled={isProcessing} />
                    <AdminButton label="Delete" onClick={() => setDeletingId(course.id)} variant="danger" size="sm" disabled={isProcessing} />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {showCreate && (
        <CreateCourseDrawer
          editingCourse={editingCourse}
          onClose={() => { setShowCreate(false); setEditingCourse(null) }}
          onCreated={() => { setShowCreate(false); setEditingCourse(null); loadCourses(); showToast(editingCourse ? 'Course updated successfully.' : 'Course added successfully.') }}
          onError={(msg) => showToast(msg, false)}
          onManageSlots={(course) => { setShowCreate(false); setEditingCourse(null); setManagingSlots(course) }}
        />
      )}

      {approvingId && (
        <ApproveCourseModal
          course={courses.find(c => c.id === approvingId) ?? null}
          processing={!!processing}
          onConfirm={() => {
            const course = courses.find(c => c.id === approvingId)
            if (course) approveCourse(course)
          }}
          onClose={() => setApprovingId(null)}
        />
      )}

      {deletingId && (
        <DeleteCourseModal
          course={courses.find(c => c.id === deletingId) ?? null}
          processing={!!processing}
          onConfirm={(reason) => {
            const course = courses.find(c => c.id === deletingId)
            if (course) deleteCourse(course, reason)
          }}
          onClose={() => setDeletingId(null)}
        />
      )}

      {managingSlots && (
        <ManageSlotsDrawer
          course={managingSlots}
          onClose={() => setManagingSlots(null)}
          onToast={showToast}
        />
      )}

      {openingDays && (
        <OpenDaysModal
          course={openingDays}
          onClose={() => setOpeningDays(null)}
          onToast={showToast}
        />
      )}
    </div>
  )
}

// ---- Approve confirmation modal -----------------------------

/**
 * The stop before a course goes live.
 *
 * Approving publishes the venue to members. Since 2026-12-12 it sets nothing up
 * in GHL (no calendar, no workflows): rounds run on the community calendar.
 * What's left to check is that the club isn't a duplicate — a host can propose
 * a club by name that's already active — and that its details are right.
 */
function ApproveCourseModal({
  course,
  processing,
  onConfirm,
  onClose,
}: {
  course: CourseRow | null
  processing: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  if (!course) return null
  return (
    <div className="popup-layer fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />

      <div
        className="popup-panel relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-6"
        role="dialog"
        aria-modal="true"
        aria-label={`Approve ${course.name}`}
      >
        <div className="w-12 h-12 rounded-full bg-green-50 flex items-center justify-center mb-4 mx-auto">
          <svg className="w-6 h-6 text-green-700" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
          </svg>
        </div>

        <h2 className="text-lg font-bold text-gray-900 text-center mb-2">Approve Course</h2>
        <p className="text-sm text-gray-500 text-center mb-1">
          You&apos;re about to publish
        </p>
        <p className="text-sm font-semibold text-gray-800 text-center mb-4">
          &ldquo;{course.name}&rdquo;
        </p>

        <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 mb-6">
          <p className="text-xs text-amber-700 font-medium mb-1">Before approving, check:</p>
          <ul className="text-xs text-amber-600 space-y-1 list-disc list-inside">
            <li>This club isn&apos;t already on the Active tab</li>
            <li>Its name, address and price are right</li>
          </ul>
          <p className="text-[11px] text-amber-500 mt-2">
            Approving makes this venue active, so it can be chosen for calendar
            events. Nothing is set up in GHL.
          </p>
        </div>

        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
          >
            Not yet
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={processing}
            className="flex-1 py-2.5 rounded-xl bg-green-800 text-white text-sm font-semibold hover:bg-green-900 disabled:opacity-50 transition-colors"
          >
            {processing ? 'Approving…' : 'Approve Course'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---- Delete confirmation modal ------------------------------

function DeleteCourseModal({
  course,
  processing,
  onConfirm,
  onClose,
}: {
  course: CourseRow | null
  processing: boolean
  onConfirm: (reason: string) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  if (!course) return null
  return (
    <div className="popup-layer fixed inset-0 z-50 flex items-center justify-center p-4">
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />

      {/* Dialog */}
      <div className="popup-panel relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
        {/* Icon */}
        <div className="w-12 h-12 rounded-full bg-red-50 flex items-center justify-center mb-4 mx-auto">
          <svg className="w-6 h-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        </div>

        <h2 className="text-lg font-bold text-gray-900 text-center mb-2">Delete Course</h2>
        <p className="text-sm text-gray-500 text-center mb-1">
          You&apos;re about to permanently delete
        </p>
        <p className="text-sm font-semibold text-gray-800 text-center mb-4">
          &ldquo;{course.name}&rdquo;
        </p>

        <div className="bg-amber-50 border border-amber-100 rounded-xl px-4 py-3 mb-6">
          <p className="text-xs text-amber-700 font-medium mb-1">Before deleting, ensure:</p>
          <ul className="text-xs text-amber-600 space-y-1 list-disc list-inside">
            <li>No pending or past bookings exist for this course</li>
            <li>No members have this as their home course</li>
          </ul>
          <p className="text-[11px] text-amber-500 mt-2">If the course has any booking history, deletion will be blocked — use Archive instead.</p>
        </div>

        {/* The row disappears; this note is what's left. It goes to the audit
            log with a snapshot of the course, and it's the only thing a future
            admin will have to explain where the course went. */}
        <div className="mb-6">
          <label htmlFor="delete-reason" className="block text-xs font-medium text-gray-600 mb-1.5">
            Why is it being deleted?
          </label>
          <input
            id="delete-reason"
            className="input text-sm"
            placeholder="e.g. Duplicate of Aviara — created in error"
            value={reason}
            maxLength={300}
            onChange={e => setReason(e.target.value)}
          />
          <p className="text-[11px] text-gray-400 mt-1.5">
            Saved to the audit log with the course details.
          </p>
        </div>

        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(reason.trim())}
            disabled={processing || !reason.trim()}
            className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-semibold hover:bg-red-700 disabled:opacity-50 transition-colors"
          >
            {processing ? 'Deleting…' : 'Delete Course'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---- Force a day open inside the join-only window -----------

interface OpenDay {
  date: string
  bookedSpots: number
  openTeeTimes: number
  forcedOpen: boolean
}

/**
 * The venue's next few days, and a switch on each to open it to members.
 *
 * Inside the window (src/lib/bookings/lead-time.ts) a day nobody has booked is
 * closed — members can join a round but not start one. Opening a day here lifts
 * that for this venue on that day. A day with a booking is open already, so its
 * switch is shown on but does nothing until the bookings go away; the row says
 * which reason is keeping it open.
 */
function OpenDaysModal({ course, onClose, onToast }: {
  course: Course
  onClose: () => void
  onToast: (msg: string, ok?: boolean) => void
}) {
  const [days, setDays] = useState<OpenDay[] | null>(null)
  const [windowDays, setWindowDays] = useState(3)
  const [today, setToday] = useState('')
  const [saving, setSaving] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/courses/${course.id}/open-days`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { onToast(json.error ?? 'Failed to load days.', false); setDays([]); return }
    setDays(json.days ?? [])
    setWindowDays(json.windowDays ?? 3)
    setToday(json.today ?? '')
  }, [course.id, onToast])

  useEffect(() => { load() }, [load])

  async function toggle(day: OpenDay) {
    const open = !day.forcedOpen
    setSaving(day.date)
    try {
      const res = await fetch(`/api/admin/courses/${course.id}/open-days`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: day.date, open }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { onToast(json.error ?? 'Failed to update day.', false); return }
      setDays(ds => (ds ?? []).map(d => d.date === day.date ? { ...d, forcedOpen: open } : d))
      onToast(open ? `${dayLabel(day.date, today)} is open for booking.` : `${dayLabel(day.date, today)} is back to the normal rule.`)
    } catch {
      onToast('Network error. Check your connection and try again.', false)
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="popup-layer fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={onClose} />

      <div className="popup-panel relative bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
        <h2 className="text-lg font-bold text-gray-900 mb-1">Open days</h2>
        <p className="text-sm text-gray-500 mb-4">
          Within {windowDays} days, members can only join a day at <span className="font-medium text-gray-700">{course.name}</span> that
          someone has already booked. Open a day to let them start a round on it too.
        </p>

        {days === null ? (
          <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
        ) : days.length === 0 ? (
          <p className="text-sm text-gray-400 py-6 text-center">Nothing to show.</p>
        ) : (
          <ul className="divide-y divide-gray-100 border border-gray-100 rounded-xl mb-5">
            {days.map(day => {
              const isOpen = day.forcedOpen || day.bookedSpots > 0
              const status = day.bookedSpots > 0
                ? `Open — ${day.bookedSpots} booked`
                : day.forcedOpen ? 'Open — opened by an admin' : 'Closed — nobody booked yet'
              return (
                <li key={day.date} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-gray-900">{dayLabel(day.date, today)}</p>
                    <p className={`text-xs ${isOpen ? 'text-green-700' : 'text-gray-500'}`}>{status}</p>
                    {day.forcedOpen && day.openTeeTimes === 0 && (
                      <p className="text-xs text-amber-600 mt-0.5">The calendar has no tee times open this day, so members still won&apos;t see it.</p>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={day.forcedOpen}
                    aria-label={`Force ${dayLabel(day.date, today)} open`}
                    disabled={saving === day.date}
                    onClick={() => toggle(day)}
                    className={`relative inline-flex h-6 w-11 flex-shrink-0 rounded-full transition-colors disabled:opacity-50 ${day.forcedOpen ? 'bg-green-700' : 'bg-gray-200'}`}
                  >
                    <span className={`inline-block h-5 w-5 mt-0.5 rounded-full bg-white shadow transition-transform ${day.forcedOpen ? 'translate-x-[22px]' : 'translate-x-0.5'}`} />
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full py-2.5 rounded-xl border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
        >
          Done
        </button>
      </div>
    </div>
  )
}

/** "Today", "Tomorrow", else "Sat, Oct 17" — for a 'YYYY-MM-DD' at the venue. */
function dayLabel(date: string, today: string): string {
  const diff = today ? daysUntil(date, today) : Number.NaN
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

// ---- Booking rule display helpers ---------------------------
// GHL sends each booking rule as a number and its own unit (allowBookingFor: 6,
// allowBookingForUnit: 'months'). Nothing converts between units — see
// GHL_CALENDAR_RULES — so the pair is displayed as it comes, and reading the
// number on its own would report six months as six minutes.
const UNIT_LABELS: Record<string, string> = {
  mins: 'min', hours: 'hr', days: 'day', weeks: 'week', months: 'month',
}
function formatRule(value: number | null, unit: string | null): string {
  if (!value) return '—'
  const label = UNIT_LABELS[unit ?? ''] ?? unit ?? ''
  return `${value} ${label}${label && value !== 1 ? 's' : ''}`.trim()
}

type CourseFormValues = {
  name: string
  short_name: string  // blank = worked out from the name
  slug: string        // hidden — auto-generated from name
  logo_url: string
  city: string        // stores full one-line location
  address: string
  phone: string
  map_link: string
  timezone: string
  ghl_calendar_id: string
  cost_per_player: number | ''
  max_players_per_day: number | ''
  booking_rules: string
  booking_url: string
  payment_url: string
  payment_options: PaymentOption[]
  required_tags: string[]
  custom_slots_enabled: boolean
  allow_non_member_guests: boolean
  max_non_member_guests: number
  slot_release_notice_enabled: boolean
  slot_release_notice_to: string
  slot_release_notice_cc: string
  slot_release_notice_hours: number
  slot_release_notice_min_players: number
  slot_release_notice_body: string
  lead_host_member_id: string
  tee_sheet_synced: boolean
}

function CreateCourseDrawer({ editingCourse, onClose, onCreated, onError, onManageSlots }: {
  editingCourse?: CourseRow | null
  onClose: () => void
  onCreated: () => void
  onError: (msg: string) => void
  onManageSlots?: (course: CourseRow) => void
}) {
  const isEdit = !!editingCourse

  const {
    register,
    control,
    handleSubmit,
    setValue,
    watch,
    trigger,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<CourseFormValues>({
    defaultValues: {
      name: editingCourse?.name ?? '',
      short_name: editingCourse?.short_name ?? '',
      slug: editingCourse?.slug ?? '',
      logo_url: editingCourse?.logo_url ?? '',
      city: editingCourse?.city ?? '',
      address: editingCourse?.address ?? '',
      phone: editingCourse?.phone ?? '',
      map_link: editingCourse?.map_link ?? '',
      timezone: editingCourse?.timezone ?? 'America/Los_Angeles',
      ghl_calendar_id: editingCourse?.ghl_calendar_id ?? '',
      cost_per_player: editingCourse?.cost_per_player ?? '',
      max_players_per_day: editingCourse?.max_players_per_day ?? '',
      booking_rules: editingCourse?.booking_rules ?? '',
      booking_url: editingCourse?.booking_url ?? '',
      payment_url: editingCourse?.payment_url ?? '',
      // A new course starts on the default (Pay on App), like every existing one.
      payment_options: coursePaymentOptions(editingCourse),
      required_tags: editingCourse?.required_tags ?? [],
      custom_slots_enabled: editingCourse?.custom_slots_enabled ?? false,
      // Off unless an admin turns it on — see src/lib/bookings/guest-policy.ts.
      allow_non_member_guests: editingCourse?.allow_non_member_guests ?? false,
      max_non_member_guests: maxNonMemberGuests(editingCourse),
      slot_release_notice_enabled: editingCourse?.slot_release_notice_enabled ?? false,
      slot_release_notice_to: editingCourse?.slot_release_notice_to ?? '',
      slot_release_notice_cc: editingCourse?.slot_release_notice_cc ?? '',
      slot_release_notice_hours: editingCourse?.slot_release_notice_hours ?? DEFAULT_NOTICE_HOURS,
      slot_release_notice_min_players: editingCourse?.slot_release_notice_min_players ?? DEFAULT_NOTICE_MIN_PLAYERS,
      // The saved wording, or the default to start from.
      slot_release_notice_body: editingCourse?.slot_release_notice_body || DEFAULT_NOTICE_BODY,
      lead_host_member_id: editingCourse?.lead_host_member_id ?? '',
      tee_sheet_synced: editingCourse?.tee_sheet_synced ?? false,
    },
  })

  const watchedName = watch('name')
  const watchedCalendarId = watch('ghl_calendar_id')
  const watchCustomSlots = watch('custom_slots_enabled')
  const watchAllowNonMembers = watch('allow_non_member_guests')
  const watchSlotNotice = watch('slot_release_notice_enabled')
  // Whether the payment link is required — it is only the Pay on App checkout
  // that needs one. Watched rather than read at submit so the label, the hint
  // and the rule all change the moment the option is ticked.
  const needsPaymentUrl = requiresPaymentUrl({ payment_options: watch('payment_options') })

  // Auto-generate slug from course name in create mode
  useEffect(() => {
    if (!isEdit) setValue('slug', toSlug(watchedName), { shouldValidate: !!watchedName })
  }, [watchedName, isEdit, setValue])

  // GHL data
  type GHLCal = {
    id: string; name: string; calendarType: string
    slotInterval: number | null;      slotIntervalUnit: string | null
    slotDuration: number | null;      slotDurationUnit: string | null
    preBuffer: number | null;         preBufferUnit: string | null
    slotBuffer: number | null;        slotBufferUnit: string | null
    appoinmentPerSlot: number | null
    allowBookingAfter: number | null; allowBookingAfterUnit: string | null
    allowBookingFor: number | null;   allowBookingForUnit: string | null
  }
  const [ghlTags, setGhlTags] = useState<{ id: string; name: string }[]>([])
  const [ghlCalendars, setGhlCalendars] = useState<GHLCal[]>([])
  const [tagsLoading, setTagsLoading] = useState(true)
  const [calsLoading, setCalsLoading] = useState(true)
  const [tagSearch, setTagSearch] = useState('')

  useEffect(() => {
    fetch('/api/admin/ghl/tags').then(r => r.json()).then(d => setGhlTags(d.tags ?? [])).catch(() => setGhlTags([])).finally(() => setTagsLoading(false))
    const calParams = new URLSearchParams()
    if (editingCourse?.ghl_group_id) calParams.set('groupId', editingCourse.ghl_group_id)
    if (editingCourse?.id) calParams.set('excludeCourseId', editingCourse.id)
    const calUrl = `/api/admin/ghl/calendars${calParams.toString() ? `?${calParams}` : ''}`
    fetch(calUrl).then(r => r.json()).then(d => setGhlCalendars(d.calendars ?? [])).catch(() => setGhlCalendars([])).finally(() => setCalsLoading(false))
  }, [editingCourse?.ghl_group_id, editingCourse?.id])

  // Who may be the venue's lead host: its approved hosts (edit only).
  const [leadOptions, setLeadOptions] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (!editingCourse?.id) return
    fetch(`/api/admin/courses/${editingCourse.id}/hosts`).then(r => r.json()).then(d => setLeadOptions(d.hosts ?? [])).catch(() => setLeadOptions([]))
  }, [editingCourse?.id])
  // The select is registered before its options arrive, so the browser falls
  // back to "No lead host" and saving the form would clear the lead host.
  // Re-apply the saved one once it is in the list.
  const savedLead = editingCourse?.lead_host_member_id ?? ''
  useEffect(() => {
    if (savedLead && leadOptions.some(h => h.id === savedLead)) setValue('lead_host_member_id', savedLead)
  }, [leadOptions, savedLead, setValue])

  const selectedCalendar = ghlCalendars.find(c => c.id === watchedCalendarId) ?? null

  const filteredTags = tagSearch.trim()
    ? ghlTags.filter(t => t.name.toLowerCase().includes(tagSearch.toLowerCase()))
    : ghlTags

  async function onSubmit(data: CourseFormValues) {
    const url = isEdit ? `/api/admin/courses/${editingCourse!.id}` : '/api/admin/courses'
    try {
      const res = await fetch(url, {
        method: isEdit ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...data,
          cost_per_player: data.cost_per_player === '' ? null : Number(data.cost_per_player),
          max_players_per_day: data.max_players_per_day === '' ? undefined : Number(data.max_players_per_day),
          // Hidden while non-members are off, when an emptied field isn't an
          // answer: left out, so the venue keeps (or starts on) its number.
          max_non_member_guests: Number.isInteger(data.max_non_member_guests)
            ? data.max_non_member_guests
            : undefined,
          // Left out when emptied (only possible while switched off), so the
          // venue keeps its number.
          slot_release_notice_hours: Number.isInteger(data.slot_release_notice_hours)
            ? data.slot_release_notice_hours
            : undefined,
          slot_release_notice_min_players: Number.isInteger(data.slot_release_notice_min_players)
            ? data.slot_release_notice_min_players
            : undefined,
          // The default wording is stored as null, so it isn't frozen into the row.
          slot_release_notice_body:
            data.slot_release_notice_body.trim() === DEFAULT_NOTICE_BODY.trim() ? null : data.slot_release_notice_body,
          createCalendar: false,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) onCreated()
      else onError(json.error ?? (isEdit ? 'Failed to update course' : 'Failed to create course'))
    } catch {
      onError('Network error. Check your connection and try again.')
    }
  }

  // Input styling helpers
  const field = (hasError: boolean) =>
    `w-full px-3 py-2 text-sm rounded-xl border outline-none transition-colors bg-white ${hasError ? 'border-red-400 focus:border-red-500' : 'border-gray-200 focus:border-green-700'}`
  const triggerCls = (hasError: boolean) =>
    `${field(hasError)} flex items-center justify-between gap-2`
  const labelCls = "block text-xs font-medium text-gray-600 mb-1"
  const errMsg = "text-xs text-red-500 mt-1"
  const infoText = "text-[11px] text-gray-400 mt-1"

  return (
    <div className="popup-layer fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white w-full max-w-xl h-full overflow-y-auto shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-5 border-b border-gray-100 flex-shrink-0">
          <h2 className="text-lg font-bold text-gray-900">{isEdit ? 'Edit Course' : 'Add Course'}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="flex-1 overflow-y-auto px-6 py-6 space-y-6" noValidate>

          {/* ---- Course Info ---- */}
          <section>
            <h3 className="text-sm font-semibold text-gray-700 mb-4 pb-2 border-b border-gray-100">Course Info</h3>
            <div className="space-y-4">

              <Controller
                name="logo_url"
                control={control}
                rules={{ validate: v => !!v || 'A venue logo is required' }}
                render={({ field: f }) => (
                  <div>
                    <MediaUpload
                      label="Venue Logo *"
                      value={f.value || null}
                      onChange={url => f.onChange(url ?? '')}
                      mediaType="image"
                      folder="course-logos"
                      hasError={!!errors.logo_url}
                    />
                    {errors.logo_url && <p className={errMsg}>{errors.logo_url.message}</p>}
                  </div>
                )}
              />

              <div>
                <label htmlFor="course-name" className={labelCls}>Course Name *</label>
                <input
                  id="course-name"
                  className={field(!!errors.name)}
                  placeholder="Country Club of Rancho Bernardo"
                  {...register('name', { required: 'Course name is required' })}
                />
                {errors.name && <p className={errMsg}>{errors.name.message}</p>}
              </div>

              <div>
                <label htmlFor="course-short-name" className={labelCls}>Short name</label>
                <input
                  id="course-short-name"
                  className={field(false)}
                  maxLength={SHORT_NAME_MAX_LENGTH}
                  placeholder={autoShortName(watchedName ?? '')}
                  {...register('short_name')}
                />
                <p className={infoText}>
                  Shown in the calendar’s month squares, where the full name doesn’t fit. Leave blank to use the
                  automatic one{watchedName?.trim() ? <>: <strong>{autoShortName(watchedName)}</strong></> : null}.
                </p>
              </div>

              {/* Slug is auto-generated from name — not shown to admin */}
              <input type="hidden" {...register('slug')} />

              <div>
                <label htmlFor="course-city" className={labelCls}>Location *</label>
                <input
                  id="course-city"
                  className={field(!!errors.city)}
                  placeholder="7447 Batiquitos Dr, Carlsbad, CA 92011"
                  {...register('city', { required: 'Location is required' })}
                />
                {errors.city && <p className={errMsg}>{errors.city.message}</p>}
              </div>

              <div>
                <label htmlFor="course-address" className={labelCls}>Address</label>
                <input
                  id="course-address"
                  className={field(false)}
                  placeholder="Street address"
                  {...register('address')}
                />
              </div>

              <div>
                <label htmlFor="course-phone" className={labelCls}>Phone</label>
                <input
                  id="course-phone"
                  type="tel"
                  className={field(false)}
                  placeholder="(760) 555-0100"
                  {...register('phone')}
                />
              </div>

              <div>
                <label htmlFor="course-map-link" className={labelCls}>Map Link</label>
                <input
                  id="course-map-link"
                  type="url"
                  className={field(!!errors.map_link)}
                  placeholder="https://maps.google.com/…"
                  {...register('map_link', {
                    validate: v => !v || /^https?:\/\/.+/.test(v) || 'Must be a valid URL (https://…)',
                  })}
                />
                {errors.map_link && <p className={errMsg}>{errors.map_link.message}</p>}
              </div>

              <div>
                <label htmlFor="course-timezone" className={labelCls}>Timezone</label>
                <Controller
                  name="timezone"
                  control={control}
                  render={({ field: f }) => (
                    <Select
                      id="course-timezone"
                      options={TIMEZONES.map(tz => ({ value: tz, label: tz }))}
                      value={f.value}
                      onChange={f.onChange}
                      placeholder="Select timezone…"
                      searchPlaceholder="Search timezones…"
                      triggerClassName={triggerCls(false)}
                    />
                  )}
                />
              </div>
            </div>
          </section>

          {/* ---- Access & Pricing ---- */}
          <section>
            <h3 className="text-sm font-semibold text-gray-700 mb-4 pb-2 border-b border-gray-100">Access &amp; Pricing</h3>
            <div className="space-y-4">

              {/* GHL Access Tags — Controller-managed array with min-1 validation */}
              <Controller
                name="required_tags"
                control={control}
                rules={{ validate: v => v.length > 0 || 'At least one GHL access tag is required' }}
                render={({ field: f }) => (
                  <div>
                    {/* Not a native <label> — this heads a checkbox group, not
                        a single control, so it can't be associated via htmlFor. */}
                    <p className={labelCls}>GHL Access Tags *</p>
                    <p className={`${infoText} mb-2`}>Members with at least one of these tags can access and book this course.</p>

                    {f.value.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-2">
                        {f.value.map((t: string) => (
                          <span key={t} className="flex items-center gap-1 text-xs px-2.5 py-1 rounded-full bg-green-50 text-green-800 font-medium">
                            {t}
                            <button type="button"
                              onClick={() => f.onChange(f.value.filter((x: string) => x !== t))}
                              className="text-green-600 hover:text-red-500 ml-0.5">✕</button>
                          </span>
                        ))}
                      </div>
                    )}

                    {tagsLoading ? (
                      <div className="h-24 bg-gray-100 rounded-xl animate-pulse" />
                    ) : ghlTags.length === 0 ? (
                      <p className="text-xs text-gray-400">No tags found in GHL.</p>
                    ) : (
                      <div className={`border rounded-xl overflow-hidden ${errors.required_tags ? 'border-red-400' : 'border-gray-200'}`}>
                        <input
                          type="text"
                          placeholder="Search tags…"
                          value={tagSearch}
                          onChange={e => setTagSearch(e.target.value)}
                          className="w-full px-3 py-2 text-sm border-b border-gray-200 outline-none focus:border-green-700"
                        />
                        <div className="max-h-44 overflow-y-auto">
                          {filteredTags.length === 0
                            ? <p className="px-3 py-2 text-xs text-gray-400">No matches</p>
                            : filteredTags.map(t => (
                                <label key={t.id} className="flex items-center gap-2.5 px-3 py-2 cursor-pointer hover:bg-gray-50 transition-colors">
                                  <input
                                    type="checkbox"
                                    checked={f.value.includes(t.name)}
                                    onChange={() => f.onChange(
                                      f.value.includes(t.name)
                                        ? f.value.filter((x: string) => x !== t.name)
                                        : [...f.value, t.name]
                                    )}
                                    className="rounded text-green-700"
                                  />
                                  <span className="text-sm text-gray-700">{t.name}</span>
                                </label>
                              ))
                          }
                        </div>
                      </div>
                    )}
                    {errors.required_tags && <p className={errMsg}>{errors.required_tags.message as string}</p>}
                  </div>
                )}
              />

              <div>
                <label htmlFor="course-cost-per-player" className={labelCls}>Cost per player (USD) *</label>
                <input
                  id="course-cost-per-player"
                  type="number"
                  min="0"
                  step="0.01"
                  className={field(!!errors.cost_per_player)}
                  placeholder="160"
                  {...register('cost_per_player', {
                    required: 'Cost per player is required',
                    min: { value: 0, message: 'Must be 0 or more' },
                  })}
                />
                {errors.cost_per_player && <p className={errMsg}>{errors.cost_per_player.message}</p>}
              </div>

              <div>
                <label htmlFor="course-max-players-per-day" className={labelCls}>Max players per day</label>
                <input
                  id="course-max-players-per-day"
                  type="number"
                  min="1"
                  step="1"
                  className={field(!!errors.max_players_per_day)}
                  placeholder="15"
                  {...register('max_players_per_day', {
                    min: { value: 1, message: 'Must be at least 1' },
                  })}
                />
                <p className="mt-1 text-xs text-gray-500">Total bookings allowed at this course per date (across all tee times). Defaults to 15.</p>
                {errors.max_players_per_day && <p className={errMsg}>{errors.max_players_per_day.message}</p>}
              </div>

              <div>
                <label htmlFor="course-booking-rules" className={labelCls}>Club rules</label>
                <textarea
                  id="course-booking-rules"
                  className={`${field(!!errors.booking_rules)} min-h-[100px] resize-y`}
                  placeholder={'No mobile phones in the clubhouse\nNo hats indoors\nNo golf shoes in the parking lot'}
                  {...register('booking_rules', {
                    maxLength: { value: CLUB_RULES_MAX_LENGTH, message: CLUB_RULES_TOO_LONG_MESSAGE },
                  })}
                />
                {errors.booking_rules && <p className={errMsg}>{errors.booking_rules.message}</p>}
                <p className="mt-1 text-xs text-gray-500">
                  One per line. Members see these on the calendar before joining. The venue&rsquo;s hosts can edit them too, on Host &rarr; My Venues.
                </p>
              </div>

              <div>
                <label htmlFor="course-booking-url" className={labelCls}>Website</label>
                <input
                  id="course-booking-url"
                  type="url"
                  className={field(!!errors.booking_url)}
                  placeholder="https://your-booking-site.com/event"
                  {...register('booking_url', {
                    validate: v => !v || /^https?:\/\/.+/.test(v) || 'Must be a valid URL (https://…)',
                  })}
                />
                {errors.booking_url
                  ? <p className={errMsg}>{errors.booking_url.message}</p>
                  : <p className={infoText}>Optional website link shown to members (opens in new tab).</p>
                }
              </div>

              <div>
                {/* A span: the control is a pair of checkboxes with their own labels. */}
                <span className={labelCls}>Payment options *</span>
                <Controller
                  name="payment_options"
                  control={control}
                  render={({ field: f }) => (
                    <PaymentOptionsPicker
                      value={f.value}
                      onChange={next => {
                        f.onChange(next)
                        // Turning Pay on App off has to clear the "link
                        // required" error a previous submit left behind, and
                        // turning it back on has to re-apply it.
                        void trigger('payment_url')
                      }}
                      idPrefix="course-payment-option"
                    />
                  )}
                />
                <p className={infoText}>
                  The ways members can pay for a round here. Credit can only be
                  spent through Pay on App, which is also the only one that needs
                  a payment link.
                </p>
              </div>

              <div>
                <label htmlFor="payment_url" className={labelCls}>
                  Payment Link {needsPaymentUrl ? '*' : '(optional)'}
                </label>
                <input
                  id="payment_url"
                  type="url"
                  className={field(!!errors.payment_url)}
                  placeholder="https://linkupgolf-services.com/event-checkout-page"
                  {...register('payment_url', {
                    validate: v => {
                      // Read off the live value rather than the watched copy:
                      // whichever field changed last, both are current here.
                      if (!v?.trim()) {
                        return requiresPaymentUrl({ payment_options: getValues('payment_options') })
                          ? 'Payment link is required while this venue takes payment on the app'
                          : true
                      }
                      return /^https?:\/\/.+/.test(v) || 'Must be a valid URL (https://…)'
                    },
                  })}
                />
                {errors.payment_url
                  ? <p className={errMsg}>{errors.payment_url.message}</p>
                  : <p className={infoText}>
                      {needsPaymentUrl
                        ? 'Members are sent here to pay for confirmed bookings.'
                        : 'Not needed while members settle at the club. Add one if you turn Pay on App back on.'}
                    </p>
                }
              </div>
            </div>
          </section>

          {/* ---- GHL Calendar ---- */}
          <section>
            <h3 className="text-sm font-semibold text-gray-700 mb-4 pb-2 border-b border-gray-100">GHL Calendar (optional)</h3>
            {!isEdit ? (
              <div className="mb-4 rounded-xl bg-gray-50 border border-gray-100 px-4 py-3">
                <p className="text-xs font-semibold text-gray-700 mb-0.5">Optional — leave blank</p>
                <p className="text-[11px] text-gray-500">Rounds now run on the community calendar, so a new venue doesn&apos;t need a GHL calendar.</p>
              </div>
            ) : editingCourse?.ghl_group_id ? (
              <div className="mb-4 rounded-xl bg-green-50 border border-green-100 px-4 py-3">
                <p className="text-xs font-semibold text-green-700 mb-0.5">Calendars filtered to this course&apos;s GHL group</p>
                <p className="text-[11px] text-green-600">Showing only calendars in this course&apos;s GHL Calendar Group.</p>
              </div>
            ) : (
              <p className={`${infoText} mb-3`}>Select the GHL calendar to use for this course. Booking rules are read from the calendar settings in GHL.</p>
            )}

            {calsLoading ? (
              <div className="h-9 bg-gray-100 rounded-xl animate-pulse" />
            ) : ghlCalendars.length === 0 ? (
              <div className="rounded-xl bg-amber-50 border border-amber-100 px-4 py-3">
                <p className="text-xs font-semibold text-amber-700">
                  {isEdit && editingCourse?.ghl_calendar_id
                    ? '⚠️ Assigned calendar not found in GHL'
                    : 'No class booking calendars found in GHL'}
                </p>
                <p className="text-[11px] text-amber-600 mt-0.5">
                  {isEdit && editingCourse?.ghl_calendar_id
                    ? 'The previously assigned calendar may have been deleted. Edit and save to clear it, then assign a new one — members cannot book until this is fixed.'
                    : 'No Class Booking type calendars exist yet. Create one in GHL first.'}
                </p>
              </div>
            ) : (
              <Controller
                name="ghl_calendar_id"
                control={control}
                render={({ field: f }) => (
                  <>
                    <div className="flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <Select
                          options={ghlCalendars.map(c => ({ value: c.id, label: `${c.name} (${c.calendarType})` }))}
                          value={f.value}
                          onChange={f.onChange}
                          placeholder="Select a GHL calendar…"
                          searchPlaceholder="Search calendars…"
                          triggerClassName={triggerCls(!!errors.ghl_calendar_id)}
                        />
                      </div>
                      {f.value && (
                        <button
                          type="button"
                          onClick={() => f.onChange('')}
                          className="flex-shrink-0 text-xs text-gray-400 hover:text-red-500 px-2 py-2"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    {errors.ghl_calendar_id && <p className={errMsg}>{errors.ghl_calendar_id.message}</p>}
                  </>
                )}
              />
            )}

            {selectedCalendar && (
              <div className="mt-4 rounded-xl border border-gray-100 overflow-hidden">
                <p className="text-xs font-semibold text-gray-500 px-4 pt-3 pb-2 bg-gray-50 border-b border-gray-100">
                  Booking Rules — from GHL
                </p>
                <div className="grid grid-cols-2 divide-x divide-y divide-gray-100">
                  {[
                    { label: 'Meeting interval',      value: formatRule(selectedCalendar.slotInterval, selectedCalendar.slotIntervalUnit) },
                    { label: 'Meeting duration',      value: formatRule(selectedCalendar.slotDuration, selectedCalendar.slotDurationUnit) },
                    { label: 'Min scheduling notice', value: formatRule(selectedCalendar.allowBookingAfter, selectedCalendar.allowBookingAfterUnit) },
                    { label: 'Date range',            value: formatRule(selectedCalendar.allowBookingFor, selectedCalendar.allowBookingForUnit) },
                    { label: 'Pre-buffer',            value: formatRule(selectedCalendar.preBuffer, selectedCalendar.preBufferUnit) },
                    { label: 'Post-buffer',           value: formatRule(selectedCalendar.slotBuffer, selectedCalendar.slotBufferUnit) },
                    { label: 'Spots per class',       value: selectedCalendar.appoinmentPerSlot ? `${selectedCalendar.appoinmentPerSlot}` : 'Unlimited' },
                  ].map(({ label, value }) => (
                    <div key={label} className="px-4 py-2.5">
                      <p className="text-[10px] uppercase tracking-wider text-gray-400 mb-0.5">{label}</p>
                      <p className="text-sm font-medium text-gray-700">{value}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Non-member guests. Adding a fellow member is always allowed;
                adding someone without an account is this venue's call. */}
            <label className="mt-4 flex items-start gap-3 rounded-xl border border-gray-100 px-4 py-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-700 focus:ring-green-600"
                {...register('allow_non_member_guests')}
              />
              <span>
                <span className="block text-sm font-medium text-gray-700">Allow non-member guests</span>
                <span className={infoText}>
                  When on, members booking here can add players who aren&rsquo;t LinkUp members.
                  When off, they can only add fellow members.
                </span>
              </span>
            </label>

            {/* How many per booking — only while they're allowed at all. Kept
                when the switch goes off, for when it comes back on. */}
            {watchAllowNonMembers && (
              <div className="mt-2 rounded-xl border border-gray-100 px-4 py-3">
                <label htmlFor="course-max-non-member-guests" className="block text-sm font-medium text-gray-700">
                  Non-member guests per booking
                </label>
                <div className="mt-2 w-32">
                  <input
                    id="course-max-non-member-guests"
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    className={field(!!errors.max_non_member_guests)}
                    placeholder="1"
                    {...register('max_non_member_guests', {
                      valueAsNumber: true,
                      // Asked only while the field is showing.
                      validate: v =>
                        !getValues('allow_non_member_guests') ||
                        (Number.isInteger(v) && v >= 1) ||
                        'Must be a whole number, 1 or more',
                    })}
                  />
                </div>
                {errors.max_non_member_guests && <p className={errMsg}>{errors.max_non_member_guests.message}</p>}
                <p className={infoText}>
                  The most one booking can bring. Everyone else added has to be a LinkUp member.
                </p>
              </div>
            )}

            {/* Custom (admin-curated) tee times. When on, members see only the
                slots the admin curates per date (in the "Manage dates & slots"
                editor) instead of the full GHL calendar. */}
            <label className="mt-4 flex items-start gap-3 rounded-xl border border-gray-100 px-4 py-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-700 focus:ring-green-600"
                {...register('custom_slots_enabled')}
              />
              <span>
                <span className="block text-sm font-medium text-gray-700">Curate tee times manually</span>
                <span className={infoText}>
                  On the specific dates you curate, members see your tee times instead of GHL&rsquo;s.
                  All other dates keep their normal GHL availability.
                </span>
              </span>
            </label>

            {/* Bridge to the per-date slot editor. It needs the toggle saved
                first (the API only curates custom-enabled courses), so show a
                live button once saved, otherwise a "save first" hint. */}
            {isEdit && watchCustomSlots && (
              editingCourse?.custom_slots_enabled ? (
                <button
                  type="button"
                  onClick={() => onManageSlots?.(editingCourse)}
                  className="mt-3 w-full py-2.5 rounded-xl border border-green-700 text-green-800 text-sm font-semibold hover:bg-green-50 transition-colors"
                >
                  Manage dates &amp; slots →
                </button>
              ) : (
                <p className="mt-3 text-[11px] text-amber-600 bg-amber-50 rounded-lg px-3 py-2">
                  Save changes to enable the date &amp; slot editor for this course.
                </p>
              )
            )}

            {/* Lead host and tee sheet (20261206000001). Edit only, like the notice below. */}
            {isEdit && (
              <div className="mt-4 rounded-xl border border-gray-100 px-4 py-3 space-y-3">
                <div>
                  <label htmlFor="lead-host" className={labelCls}>Lead host</label>
                  <select id="lead-host" className={field(false)} {...register('lead_host_member_id')}>
                    <option value="">No lead host</option>
                    {leadOptions.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </select>
                  <p className={infoText}>
                    New events here start with them as host, and they’re warned about events the club hasn’t confirmed.
                    Only hosts approved at this venue (Admin → Hosts) are listed.
                  </p>
                </div>
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-700 focus:ring-green-600"
                    {...register('tee_sheet_synced')}
                  />
                  <span>
                    <span className="block text-sm font-medium text-gray-700">LinkUp keeps this club’s tee sheet</span>
                    <span className={infoText}>
                      Aviara: the tee sheet sync (Admin → Tee Sheet) enters players, with the lead host in slot 1, and
                      admins rather than the event’s host are told when players join or cancel. Only one venue can have it.
                    </span>
                  </span>
                </label>
              </div>
            )}

            {/* Slot-release notice — see src/lib/venues/slot-release-notice.ts.
                Edit only: the create route doesn't take these. */}
            {isEdit && (
              <>
                <label className="mt-4 flex items-start gap-3 rounded-xl border border-gray-100 px-4 py-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-green-700 focus:ring-green-600"
                    {...register('slot_release_notice_enabled')}
                  />
                  <span>
                    <span className="block text-sm font-medium text-gray-700">Email the club about open slots</span>
                    <span className={infoText}>
                      Before each tee time booked here, if fewer players than the number below are signed up,
                      the club is emailed so it can release the open slots. Sent once per tee time.
                    </span>
                  </span>
                </label>

                {watchSlotNotice && (
                  <div className="mt-2 rounded-xl border border-gray-100 px-4 py-3 space-y-3">
                    <div>
                      <label htmlFor="course-notice-to" className="block text-sm font-medium text-gray-700">Club email</label>
                      <input
                        id="course-notice-to"
                        type="text"
                        className={`mt-1 ${field(!!errors.slot_release_notice_to)}`}
                        placeholder="golfshop@club.com"
                        {...register('slot_release_notice_to', {
                          validate: v => {
                            if (!getValues('slot_release_notice_enabled')) return true
                            if (!v.trim()) return 'Enter the club’s email address'
                            const bad = invalidEmails(v)
                            return bad.length === 0 || `Not an email address: ${bad.join(', ')}`
                          },
                        })}
                      />
                      {errors.slot_release_notice_to && <p className={errMsg}>{errors.slot_release_notice_to.message}</p>}
                    </div>
                    <div>
                      <label htmlFor="course-notice-cc" className="block text-sm font-medium text-gray-700">Copy to</label>
                      <input
                        id="course-notice-cc"
                        type="text"
                        className={`mt-1 ${field(!!errors.slot_release_notice_cc)}`}
                        placeholder="you@linkup.golf"
                        {...register('slot_release_notice_cc', {
                          validate: v => {
                            const bad = invalidEmails(v)
                            return bad.length === 0 || `Not an email address: ${bad.join(', ')}`
                          },
                        })}
                      />
                      {errors.slot_release_notice_cc && <p className={errMsg}>{errors.slot_release_notice_cc.message}</p>}
                      <p className={infoText}>
                        Separate several addresses with commas. The club&rsquo;s replies go to these addresses.
                        Test copies of the app (staging) email only these, never the club.
                      </p>
                    </div>
                    <div className="flex gap-3">
                      <div className="w-1/2">
                        <label htmlFor="course-notice-hours" className="block text-sm font-medium text-gray-700">Hours before</label>
                        <input
                          id="course-notice-hours"
                          type="number"
                          min="1"
                          max="720"
                          step="1"
                          inputMode="numeric"
                          className={`mt-1 ${field(!!errors.slot_release_notice_hours)}`}
                          {...register('slot_release_notice_hours', {
                            valueAsNumber: true,
                            validate: v =>
                              !getValues('slot_release_notice_enabled') ||
                              (Number.isInteger(v) && v >= 1 && v <= 720) ||
                              'A whole number from 1 to 720',
                          })}
                        />
                        {errors.slot_release_notice_hours && <p className={errMsg}>{errors.slot_release_notice_hours.message}</p>}
                      </div>
                      <div className="w-1/2">
                        <label htmlFor="course-notice-min" className="block text-sm font-medium text-gray-700">When fewer than</label>
                        <input
                          id="course-notice-min"
                          type="number"
                          min="1"
                          max="100"
                          step="1"
                          inputMode="numeric"
                          className={`mt-1 ${field(!!errors.slot_release_notice_min_players)}`}
                          {...register('slot_release_notice_min_players', {
                            valueAsNumber: true,
                            validate: v =>
                              !getValues('slot_release_notice_enabled') ||
                              (Number.isInteger(v) && v >= 1 && v <= 100) ||
                              'A whole number from 1 to 100',
                          })}
                        />
                        {errors.slot_release_notice_min_players && <p className={errMsg}>{errors.slot_release_notice_min_players.message}</p>}
                        <p className={infoText}>players, the host included</p>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="course-notice-body" className="block text-sm font-medium text-gray-700">Email text</label>
                      <textarea
                        id="course-notice-body"
                        rows={9}
                        className={`mt-1 ${field(false)}`}
                        {...register('slot_release_notice_body')}
                      />
                      <p className={infoText}>
                        Filled in for each tee time: {NOTICE_PLACEHOLDERS.join(', ')}.
                      </p>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>

          <button type="submit" disabled={isSubmitting} className="w-full py-3 rounded-xl bg-green-900 text-white font-semibold hover:bg-green-800 disabled:opacity-50 transition-colors">
            {isSubmitting ? (isEdit ? 'Saving…' : 'Adding course…') : (isEdit ? 'Save Changes' : 'Add Course')}
          </button>
        </form>
      </div>
    </div>
  )
}

// ---- Manage custom slots drawer -----------------------------
// Per-specific-date curation for a custom course. Picks a date, shows that
// date's live GHL tee times (the source of truth) plus any already-saved
// curation, lets the admin choose which to offer + set seats, and add extra
// custom times. Saving replaces the whole day's curation.

function localDateStr(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// Wall-clock 'HH:mm' straight off the offset-bearing ISO GHL returns.
function isoToHHmm(iso: string): string {
  return iso.slice(11, 16)
}

function hhmmLabel(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(':')
  const h = Number(hStr)
  const period = h >= 12 ? 'PM' : 'AM'
  const hr = h % 12 === 0 ? 12 : h % 12
  return `${hr}:${(mStr ?? '00').padStart(2, '0')} ${period}`
}

type GhlRow = { teeTime: string; seats: number; offered: boolean }
type CustomRow = { key: string; teeTime: string; seats: number }
type SavedSlot = { id: string; slot_date: string; tee_time: string; seats: number; source: 'ghl' | 'custom' }

// A slot's seats must sit within [floor, ceil]: ceil = calendar capacity (never
// oversell beyond what GHL allows; Infinity when unlimited), floor = players
// already booked + 1 (never lower a slot into "already full"), capped at ceil.
function seatBounds(bookedHere: number, calendarSeats: number | null): { floor: number; ceil: number } {
  const ceil = calendarSeats ?? Number.MAX_SAFE_INTEGER
  const floor = Math.min(bookedHere + 1, ceil)
  return { floor, ceil }
}
function clampSeats(seats: number, bookedHere: number, calendarSeats: number | null): number {
  const { floor, ceil } = seatBounds(bookedHere, calendarSeats)
  if (!Number.isFinite(seats)) return floor
  return Math.max(floor, Math.min(seats, ceil))
}

function ManageSlotsDrawer({ course, onClose, onToast }: {
  course: Course
  onClose: () => void
  onToast: (msg: string, ok?: boolean) => void
}) {
  const [date, setDate] = useState(localDateStr())
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [ghlRows, setGhlRows] = useState<GhlRow[]>([])
  const [customRows, setCustomRows] = useState<CustomRow[]>([])
  // Players already booked per 'HH:mm' on the selected date (active rows only).
  const [booked, setBooked] = useState<Record<string, number>>({})
  // The GHL calendar's per-slot capacity — the seat ceiling. null = unlimited.
  const [calendarSeats, setCalendarSeats] = useState<number | null>(null)

  const loadDate = useCallback(async (d: string) => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/courses/${course.id}/slots?date=${d}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { onToast(json.error ?? 'Failed to load slots.', false); setGhlRows([]); setCustomRows([]); setBooked({}); return }

      const bookedMap = (json.booked ?? {}) as Record<string, number>
      const calSeats = (typeof json.calendarSeats === 'number' ? json.calendarSeats : null) as number | null
      setBooked(bookedMap)
      setCalendarSeats(calSeats)

      const ghlSlots = (json.ghlSlots ?? []) as Array<{ startTime: string; spotsOpen?: number }>
      const saved = (json.savedSlots ?? []) as SavedSlot[]
      // Saved rows keyed by 'HH:mm' for matching against GHL times.
      const savedByTime = new Map<string, number>()
      for (const s of saved) savedByTime.set(s.tee_time.slice(0, 5), s.seats)

      const rows: GhlRow[] = ghlSlots.map(s => {
        const t = isoToHHmm(s.startTime)
        const savedSeats = savedByTime.get(t)
        const want = savedSeats ?? s.spotsOpen ?? course.seats_per_class ?? 4
        return {
          teeTime: t,
          seats: clampSeats(want, bookedMap[t] ?? 0, calSeats),
          offered: savedSeats !== undefined,
        }
      })
      const ghlTimes = new Set(rows.map(r => r.teeTime))
      // Saved rows with no matching GHL slot are admin-added custom times.
      const customs: CustomRow[] = saved
        .filter(s => !ghlTimes.has(s.tee_time.slice(0, 5)))
        .map((s, i) => {
          const t = s.tee_time.slice(0, 5)
          return { key: `saved-${i}-${s.tee_time}`, teeTime: t, seats: clampSeats(s.seats, bookedMap[t] ?? 0, calSeats) }
        })

      setGhlRows(rows)
      setCustomRows(customs)
    } finally {
      setLoading(false)
    }
  }, [course.id, course.seats_per_class, onToast])

  useEffect(() => { loadDate(date) }, [date, loadDate])

  function updateGhlRow(i: number, patch: Partial<GhlRow>) {
    setGhlRows(rows => rows.map((r, idx) => idx === i ? { ...r, ...patch } : r))
  }
  function updateCustomRow(key: string, patch: Partial<CustomRow>) {
    setCustomRows(rows => rows.map(r => r.key === key ? { ...r, ...patch } : r))
  }
  function addCustomRow() {
    setCustomRows(rows => [...rows, { key: `new-${Date.now()}-${rows.length}`, teeTime: '', seats: course.seats_per_class ?? 4 }])
  }
  function removeCustomRow(key: string) {
    setCustomRows(rows => rows.filter(r => r.key !== key))
  }

  async function save() {
    const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/
    const slots: Array<{ tee_time: string; seats: number; source: 'ghl' | 'custom' }> = []

    const checkSeats = (teeTime: string, seats: number): string | null => {
      if (!Number.isInteger(seats) || seats < 1) return `Spots for ${hhmmLabel(teeTime)} must be a whole number ≥ 1.`
      const { floor, ceil } = seatBounds(booked[teeTime] ?? 0, calendarSeats)
      if (seats > ceil) return `Spots for ${hhmmLabel(teeTime)} can't exceed the calendar capacity of ${ceil}.`
      if (seats < floor) return `${booked[teeTime] ?? 0} already booked at ${hhmmLabel(teeTime)} — spots must be at least ${floor}.`
      return null
    }

    for (const r of ghlRows) {
      if (!r.offered) continue
      const err = checkSeats(r.teeTime, r.seats)
      if (err) { onToast(err, false); return }
      slots.push({ tee_time: r.teeTime, seats: r.seats, source: 'ghl' })
    }
    for (const r of customRows) {
      if (!timeRe.test(r.teeTime)) { onToast('Every custom slot needs a valid time (HH:mm).', false); return }
      const err = checkSeats(r.teeTime, r.seats)
      if (err) { onToast(err, false); return }
      slots.push({ tee_time: r.teeTime, seats: r.seats, source: 'custom' })
    }

    setSaving(true)
    try {
      const res = await fetch(`/api/admin/courses/${course.id}/slots?date=${date}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slots }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) {
        onToast(slots.length ? `Saved ${slots.length} slot${slots.length !== 1 ? 's' : ''} for ${date}.` : `Cleared your custom slots for ${date} — it now uses normal GHL availability.`)
        await loadDate(date)
      } else {
        onToast(json.error ?? 'Failed to save slots.', false)
      }
    } catch {
      onToast('Network error. Check your connection and try again.', false)
    } finally {
      setSaving(false)
    }
  }

  const offeredCount = ghlRows.filter(r => r.offered).length + customRows.length
  const seatInput = "w-16 px-2 py-1 text-sm rounded-lg border border-gray-200 outline-none focus:border-green-700"

  return (
    <div className="popup-layer fixed inset-0 z-50 flex justify-end">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white w-full max-w-lg h-full overflow-y-auto shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-5 border-b border-gray-100 flex-shrink-0">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-gray-900 truncate">Manage slots</h2>
            <p className="text-xs text-gray-500 truncate">{course.name}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">✕</button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          <div>
            <label htmlFor="slot-date" className="block text-xs font-medium text-gray-600 mb-1">Date</label>
            <input
              id="slot-date"
              type="date"
              min={localDateStr()}
              value={date}
              onChange={e => setDate(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-xl border border-gray-200 outline-none focus:border-green-700 bg-white"
            />
            <p className="text-[11px] text-gray-400 mt-1">Only the dates you curate here are overridden. Every other date keeps its normal GHL availability.</p>
          </div>

          {loading ? (
            <div className="space-y-2">
              {[0, 1, 2].map(i => <div key={i} className="h-10 bg-gray-100 rounded-xl animate-pulse" />)}
            </div>
          ) : (
            <>
              <section>
                <h3 className="text-sm font-semibold text-gray-700 mb-3 pb-2 border-b border-gray-100">
                  GHL tee times {ghlRows.length > 0 && <span className="text-gray-400 font-normal">({ghlRows.length})</span>}
                  {calendarSeats != null && <span className="ml-2 text-[11px] font-normal text-gray-400">calendar capacity: {calendarSeats}/slot</span>}
                </h3>
                {ghlRows.length === 0 ? (
                  <p className="text-xs text-gray-400 italic">No GHL tee times for this date. Add custom slots below.</p>
                ) : (
                  <div className="space-y-1.5">
                    {ghlRows.map((r, i) => {
                      const b = booked[r.teeTime] ?? 0
                      const { floor, ceil } = seatBounds(b, calendarSeats)
                      const bad = r.offered && (r.seats < floor || r.seats > ceil)
                      return (
                        <div key={r.teeTime} className={`rounded-xl border px-3 py-2 ${bad ? 'border-amber-300 bg-amber-50/60' : 'border-gray-100'}`}>
                          <label className="flex items-center gap-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={r.offered}
                              onChange={e => updateGhlRow(i, { offered: e.target.checked })}
                              className="h-4 w-4 rounded border-gray-300 text-green-700 focus:ring-green-600"
                            />
                            <span className="flex-1 text-sm font-medium text-gray-700">
                              {hhmmLabel(r.teeTime)}
                              {b > 0 && <span className="ml-2 text-[11px] font-normal text-gray-400">{b} booked</span>}
                            </span>
                            <span className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={floor}
                                max={calendarSeats ?? undefined}
                                step={1}
                                value={r.seats}
                                disabled={!r.offered}
                                onChange={e => updateGhlRow(i, { seats: Number(e.target.value) })}
                                className={`${seatInput} disabled:opacity-40`}
                              />
                              <span className="text-[11px] text-gray-400">spots</span>
                            </span>
                          </label>
                          {bad && (
                            <p className="mt-1.5 text-[11px] text-amber-700">
                              {r.seats > ceil
                                ? `Max ${ceil} (calendar capacity).`
                                : `At least ${floor} required${b > 0 ? ` — ${b} already booked` : ''}.`}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              <section>
                <div className="flex items-center justify-between mb-3 pb-2 border-b border-gray-100">
                  <h3 className="text-sm font-semibold text-gray-700">Custom slots</h3>
                  <button type="button" onClick={addCustomRow} className="text-xs font-semibold text-green-800 hover:text-green-700">+ Add custom slot</button>
                </div>
                {customRows.length === 0 ? (
                  <p className="text-xs text-gray-400 italic">No custom slots. Add times GHL doesn&apos;t offer.</p>
                ) : (
                  <div className="space-y-1.5">
                    {customRows.map(r => {
                      const b = booked[r.teeTime] ?? 0
                      const { floor, ceil } = seatBounds(b, calendarSeats)
                      const bad = r.seats < floor || r.seats > ceil
                      return (
                        <div key={r.key} className={`rounded-xl border px-3 py-2 ${bad ? 'border-amber-300 bg-amber-50/70' : 'border-amber-100 bg-amber-50/40'}`}>
                          <div className="flex items-center gap-2">
                            <input
                              type="time"
                              value={r.teeTime}
                              onChange={e => updateCustomRow(r.key, { teeTime: e.target.value })}
                              className="px-2 py-1 text-sm rounded-lg border border-gray-200 outline-none focus:border-green-700 bg-white"
                            />
                            {b > 0 && <span className="text-[11px] text-gray-400">{b} booked</span>}
                            <span className="flex-1" />
                            <input
                              type="number"
                              min={floor}
                              max={calendarSeats ?? undefined}
                              step={1}
                              value={r.seats}
                              onChange={e => updateCustomRow(r.key, { seats: Number(e.target.value) })}
                              className={seatInput}
                            />
                            <span className="text-[11px] text-gray-400">spots</span>
                            <button type="button" onClick={() => removeCustomRow(r.key)} aria-label="Remove slot" className="text-gray-400 hover:text-red-500 text-lg leading-none px-1">✕</button>
                          </div>
                          {bad && (
                            <p className="mt-1.5 text-[11px] text-amber-700">
                              {r.seats > ceil
                                ? `Max ${ceil} (calendar capacity).`
                                : `At least ${floor} required${b > 0 ? ` — ${b} already booked` : ''}.`}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-gray-100 flex-shrink-0">
          <p className="text-xs text-gray-500">{offeredCount} slot{offeredCount !== 1 ? 's' : ''} offered on {date}</p>
          <button
            onClick={save}
            disabled={saving || loading}
            className="px-5 py-2.5 rounded-xl bg-green-900 text-white text-sm font-semibold hover:bg-green-800 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving…' : 'Save slots'}
          </button>
        </div>
      </div>
    </div>
  )
}
