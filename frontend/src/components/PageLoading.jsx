import { tr } from '../lib/i18n.jsx';
import './PageLoading.css';

// Shown for the moment a screen is being downloaded (lib/lazyPage.js):
// a quiet spinner, after a short pause so a fast load shows nothing at all.
export default function PageLoading() {
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span className="page-loading-ring" aria-hidden="true" />
      <span className="sr-only">{tr('Loading…')}</span>
    </div>
  );
}
