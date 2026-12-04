import { LitElement, html } from 'lit';
import '@material/web/button/filled-tonal-button.js';
import { sharedStyles } from './styles/shared-styles.js';
import './components/tq-icon.js';
import { navigate } from './router.js';

export class View404 extends LitElement {
  static styles = [sharedStyles];

  render() {
    return html`
      <div class="page">
        <div class="card">
          <div class="empty-state">
            <tq-icon name="error"></tq-icon>
            <div class="empty-state-title">Page not found</div>
            <p class="supporting-text">The page you requested does not exist.</p>
            <md-filled-tonal-button @click="${() => navigate('browse')}">
              <tq-icon slot="icon" name="home"></tq-icon>
              Back to Browse
            </md-filled-tonal-button>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define('tq-view404', View404);
