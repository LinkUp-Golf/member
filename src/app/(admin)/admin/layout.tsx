// The admin panel's chrome (sidebar, mobile drawer, admin check) lives in
// AdminShell so /insights, which sits outside /admin, can wear the same menu.
import AdminShell from '@/components/admin/AdminShell'

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <AdminShell>{children}</AdminShell>
}
