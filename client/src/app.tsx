import { Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { lazyWithRetry } from '@client/src/lib/lazy-with-retry';
import Layout from './components/Layout';
import NotFound from './pages/NotFound/NotFound';

const TestBench = lazyWithRetry(() => import('./pages/TestBench/TestBench'));
const ResultsPage = lazyWithRetry(
  () => import('./pages/TestBench/ResultsPage'),
);
const CaseLibraryPage = lazyWithRetry(
  () => import('./pages/TestBench/CaseLibraryPage'),
);
const CaseHistoryPage = lazyWithRetry(
  () => import('./pages/TestBench/CaseHistoryPage'),
);
const ReportsPage = lazyWithRetry(
  () => import('./pages/TestBench/ReportsPage'),
);
const GoldenPage = lazyWithRetry(() => import('./pages/TestBench/GoldenPage'));
const SettingsPage = lazyWithRetry(
  () => import('./pages/TestBench/SettingsPage'),
);
const BaselinePage = lazyWithRetry(
  () => import('./pages/TestBench/BaselinePage'),
);
const TestBatchDetail = lazyWithRetry(
  () => import('./pages/TestBench/TestBatchDetail'),
);
const PlanPage = lazyWithRetry(() => import('./pages/TestBench/PlanPage'));
const ComparePage = lazyWithRetry(
  () => import('./pages/TestBench/ComparePage'),
);
const TestRunDetail = lazyWithRetry(
  () => import('./pages/TestBench/TestRunDetail'),
);

const PageFallback = () => (
  <div className="space-y-3 p-6">
    <Skeleton className="h-8 w-1/3" />
    <Skeleton className="h-4 w-2/3" />
    <Skeleton className="h-40 w-full" />
  </div>
);

const page = (node: ReactNode) => (
  <Suspense fallback={<PageFallback />}>{node}</Suspense>
);

const RoutesComponent = () => (
  <Routes>
    <Route element={<Layout />}>
      <Route index element={page(<TestBench />)} />
      <Route path="console" element={<Navigate to="/" replace />} />
      <Route path="console/golden" element={<Navigate to="/golden" replace />} />
      <Route path="results" element={page(<ResultsPage />)} />
      <Route path="cases" element={page(<CaseLibraryPage />)} />
      <Route path="cases/:seq" element={page(<CaseHistoryPage />)} />
      <Route path="reports" element={page(<ReportsPage />)} />
      <Route path="golden" element={page(<GoldenPage />)} />
      <Route path="settings" element={page(<SettingsPage />)} />
      <Route path="baseline" element={page(<BaselinePage />)} />
      <Route path="batches/:id" element={page(<TestBatchDetail />)} />
      <Route path="plans/:id" element={page(<PlanPage />)} />
      <Route path="compare" element={page(<ComparePage />)} />
      <Route path="test-runs/:id" element={page(<TestRunDetail />)} />
    </Route>
    <Route path="*" element={<NotFound />} />
  </Routes>
);

export default RoutesComponent;
