import { useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  FileText,
  NotebookPen,
  MessageSquareText,
  ListChecks,
  Headphones,
  GraduationCap,
  Menu,
  X,
  LogOut,
  BookMarked,
  ClipboardCheck,
} from 'lucide-react';
import { useAuth } from '@/lib/auth';

export type PageKey =
  | 'dashboard'
  | 'documents'
  | 'notes'
  | 'chat'
  | 'quiz'
  | 'exam'
  | 'audio';

interface NavItem {
  key: PageKey;
  label: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'documents', label: 'My Documents', icon: FileText },
  { key: 'notes', label: 'AI Notes', icon: NotebookPen },
  { key: 'chat', label: 'Chat with Documents', icon: MessageSquareText },
  { key: 'quiz', label: 'Quiz Generator', icon: ListChecks },
  { key: 'exam', label: 'Exam Preparation', icon: ClipboardCheck },
  { key: 'audio', label: 'Audio Learning', icon: Headphones },
];

interface DashboardLayoutProps {
  activePage: PageKey;
  onNavigate: (page: PageKey) => void;
  children: ReactNode;
}

export function DashboardLayout({ activePage, onNavigate, children }: DashboardLayoutProps) {
  const { user, signOut } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const sidebar = (
    <div className="flex flex-col h-full bg-navy-950 text-navy-100">
      <div className="flex items-center gap-3 px-5 h-16 border-b border-navy-800/60">
        <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-700">
          <GraduationCap size={20} className="text-white" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-bold text-white truncate">AI Study Companion</p>
          <p className="text-[11px] text-navy-300">Study smarter, not harder</p>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activePage === item.key;
          return (
            <button
              key={item.key}
              onClick={() => {
                onNavigate(item.key);
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                active
                  ? 'bg-navy-700 text-white'
                  : 'text-navy-200 hover:bg-navy-800/70 hover:text-white'
              }`}
            >
              <Icon size={18} className={active ? 'text-white' : 'text-navy-300'} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-navy-800/60 p-3">
        <div className="flex items-center gap-3 px-2 py-2">
          <div className="flex items-center justify-center w-8 h-8 rounded-full bg-navy-700 text-white text-xs font-bold shrink-0">
            {(user?.email ?? '?').slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-white truncate">{user?.email}</p>
            <p className="text-[10px] text-navy-300">Student</p>
          </div>
          <button
            onClick={() => signOut()}
            title="Sign out"
            className="p-2 rounded-lg text-navy-300 hover:text-white hover:bg-navy-800 transition-colors"
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Desktop sidebar */}
      <aside className="hidden md:block fixed inset-y-0 left-0 w-64 z-30">
        {sidebar}
      </aside>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-navy-950/60 backdrop-blur-sm" onClick={() => setSidebarOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85%] shadow-2xl">
            {sidebar}
          </aside>
        </div>
      )}

      {/* Top bar (mobile) */}
      <header className="md:hidden sticky top-0 z-30 flex items-center gap-3 h-14 px-4 bg-navy-950 text-white shadow">
        <button onClick={() => setSidebarOpen(true)} className="p-1.5 -ml-1.5 rounded-lg hover:bg-navy-800">
          <Menu size={22} />
        </button>
        <div className="flex items-center gap-2 min-w-0">
          <BookMarked size={18} className="shrink-0" />
          <span className="font-bold text-sm truncate">
            {NAV_ITEMS.find((i) => i.key === activePage)?.label ?? 'AI Study Companion'}
          </span>
        </div>
      </header>

      <main className="md:pl-64">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 lg:py-10">{children}</div>
      </main>
    </div>
  );
}

export { NAV_ITEMS };
export { X as CloseIcon };
