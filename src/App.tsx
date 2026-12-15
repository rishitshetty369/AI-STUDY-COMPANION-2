import { useState } from 'react';
import { AuthProvider, useAuth } from '@/lib/auth';
import { AuthScreen } from '@/components/AuthScreen';
import { DashboardLayout, type PageKey } from '@/components/DashboardLayout';
import { ToastContainer, useToasts } from '@/components/Toasts';
import { Spinner } from '@/components/ui';
import { DashboardHome } from '@/pages/DashboardHome';
import { MyDocuments } from '@/pages/MyDocuments';
import { AiNotes } from '@/pages/AiNotes';
import { ChatWithDocuments } from '@/pages/ChatWithDocuments';
import { QuizGenerator } from '@/pages/QuizGenerator';
import { ExamPreparation } from '@/pages/ExamPreparation';
import { AudioLearning } from '@/pages/AudioLearning';

function Shell() {
  const { session, loading } = useAuth();
  const [page, setPage] = useState<PageKey>('dashboard');
  const { toasts, push, dismiss } = useToasts();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Spinner label="Loading your study space..." />
      </div>
    );
  }

  if (!session) {
    return <AuthScreen />;
  }

  const renderPage = () => {
    switch (page) {
      case 'dashboard':
        return <DashboardHome onNavigate={setPage} />;
      case 'documents':
        return <MyDocuments push={push} />;
      case 'notes':
        return <AiNotes push={push} />;
      case 'chat':
        return <ChatWithDocuments push={push} />;
      case 'quiz':
        return <QuizGenerator push={push} />;
      case 'exam':
        return <ExamPreparation push={push} />;
      case 'audio':
        return <AudioLearning push={push} />;
    }
  };

  return (
    <DashboardLayout activePage={page} onNavigate={setPage}>
      {renderPage()}
      <ToastContainer toasts={toasts} dismiss={dismiss} />
    </DashboardLayout>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Shell />
    </AuthProvider>
  );
}
