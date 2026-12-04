const VALID_PAGES = new Set(['browse', 'setup', 'queue']);

export function parseLocation() {
  const rawHash = window.location.hash || '';
  const stripped = rawHash.replace(/^#\/?/, '');
  const [pagePart, hashQuery] = stripped.split('?');
  const page = pagePart || 'browse';

  const params = {};
  const searchParams = new URLSearchParams(window.location.search);
  for (const [k, v] of searchParams.entries()) {
    params[k] = v;
  }
  if (hashQuery) {
    const hParams = new URLSearchParams(hashQuery);
    for (const [k, v] of hParams.entries()) {
      params[k] = v;
    }
  }

  return {
    page: VALID_PAGES.has(page) ? page : 'view404',
    hasExplicitHash: Boolean(pagePart),
    params,
  };
}

export function navigate(page, params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const query = entries.length > 0 ? `?${new URLSearchParams(entries).toString()}` : '';
  const target = `/${query}#/${page}`;
  window.history.pushState({}, '', target);
  window.dispatchEvent(new CustomEvent('tq-route-changed'));
}
