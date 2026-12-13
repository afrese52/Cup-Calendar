import { createRoot, hydrateRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { startWebVitalsTracking } from '@/lib/analytics';

import './index.css';

const root = document.getElementById('root')!;
startWebVitalsTracking();
const app = (
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
const rootOptions = {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error: unknown, errorInfo: { componentStack?: string | null }) => {
    console.error(error, errorInfo.componentStack);
  },
};

if (import.meta.env.DEV) {
  createRoot(root, rootOptions).render(app);
} else {
  hydrateRoot(root, app, rootOptions);
}
