import { useState } from 'react';
import { api } from '../api/client';
import { tr } from '../lib/i18n.jsx';
import './MarketingRecommendations.css';
import '../pages/UsersPage.css'; // styles it uses (the page is loaded on its own)

// Shared by MarketingDashboardPage and SocialTrackerPage — both call the
// same GET /api/marketing/recommendations (marketing.service.js), which
// ranks this account's own real post/channel numbers (top/bottom
// performing posts, channels with no recent activity) and hands that
// snapshot to the AI Assistant's same Anthropic call to turn into a short
// written brief. Generated on demand (a button, not on page load) since
// it's an LLM call, not a free query — and its result (recommendation +
// basedOn) is handed back to the parent page via onGenerated so it can be
// folded into that page's CSV/PDF export.
// company: which company's tracker ('BPL' when left out).
export default function MarketingRecommendations({ onGenerated, company }) {
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  async function generate() {
    setLoading(true);
    setError(null);
    try {
      const r = await api.get('/marketing/recommendations' + (company ? '?company=' + encodeURIComponent(company) : ''));
      setResult(r);
      if (onGenerated) onGenerated(r);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mkt-reco">
      <div className="mkt-reco-header">
        <h2 className="mkt-reco-title">{tr('Content recommendations')}</h2>
        <button type="button" className="btn btn-secondary" disabled={loading} onClick={generate}>
          {loading ? tr('Thinking…') : result ? tr('Regenerate') : tr('Generate recommendations')}
        </button>
      </div>
      <p className="field-hint">
        {tr('Based on this account\'s own post and channel numbers from the last 90 days — what to post more of, and which channel or campaign needs a promotional push.')}
      </p>
      {error && <div className="error-banner">{error}</div>}
      {result && <p className="mkt-reco-text">{result.recommendation}</p>}
      {!result && !loading && !error && <p className="table-empty">{tr('Not generated yet for this session.')}</p>}
    </div>
  );
}
