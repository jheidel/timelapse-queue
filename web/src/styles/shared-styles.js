import { css } from 'lit';

export const sharedStyles = css`
  :host {
    display: block;
    color: var(--md-sys-color-on-surface);
    container-type: inline-size;
    container-name: page;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  [hidden] {
    display: none !important;
  }

  .page {
    max-width: 1120px;
    margin: 0 auto;
    padding: 24px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }

  .page-with-sidebar {
    max-width: 1340px;
    margin: 0 auto;
    padding: 24px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 320px;
    align-items: start;
    gap: 20px;
  }

  .sidebar-card {
    position: sticky;
    top: 84px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  @container page (max-width: 900px) {
    .page-with-sidebar {
      grid-template-columns: minmax(0, 1fr);
    }

    .sidebar-card {
      position: static;
    }
  }

  @media (max-width: 600px) {
    .page,
    .page-with-sidebar {
      padding: 16px;
      gap: 16px;
    }
  }

  .card {
    background-color: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--tq-radius-lg);
    padding: 24px;
  }

  @media (max-width: 600px) {
    .card {
      background-color: transparent;
      border: none;
      border-radius: 0;
      padding: 0;
    }

    .card.sidebar-card {
      background-color: var(--md-sys-color-surface-container-lowest);
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: var(--tq-radius-md);
      padding: 16px;
    }
  }

  .card-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 20px;
  }

  .card-title-group {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    min-width: 0;
  }

  .step-badge {
    width: 32px;
    height: 32px;
    margin-top: 1px;
    border-radius: var(--tq-radius-pill);
    background-color: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    font-size: 14px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 500;
    line-height: 28px;
    letter-spacing: 0;
    color: var(--md-sys-color-on-surface);
  }

  h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 500;
    line-height: 24px;
    color: var(--md-sys-color-on-surface);
  }

  .subtitle {
    margin: 2px 0 0 0;
    font-size: 13px;
    line-height: 18px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .supporting-text {
    font-size: 13px;
    line-height: 18px;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0;
  }

  .section-label {
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.4px;
    text-transform: uppercase;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 10px 0;
  }

  .info-surface {
    background-color: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--tq-radius-md);
    padding: 12px 16px;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    padding: 36px 20px;
    gap: 10px;
    color: var(--md-sys-color-on-surface-variant);
    background-color: var(--md-sys-color-surface-container-low);
    border-radius: var(--tq-radius-md);
  }

  .empty-state > tq-icon {
    --tq-icon-size: 36px;
    color: var(--md-sys-color-outline);
  }

  .empty-state-title {
    font-size: 15px;
    font-weight: 500;
    color: var(--md-sys-color-on-surface);
  }

  .empty-inline {
    font-size: 13px;
    color: var(--md-sys-color-on-surface-variant);
    padding: 8px 0;
  }

  .error-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    border-radius: var(--tq-radius-md);
    background-color: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    font-size: 13px;
    font-weight: 500;
  }

  .error-banner tq-icon {
    --tq-icon-size: 20px;
    color: var(--md-sys-color-error);
  }
`;
