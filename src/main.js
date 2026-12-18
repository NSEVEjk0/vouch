import '@fontsource/fraunces/400.css';
import '@fontsource/fraunces/500.css';
import '@fontsource/fraunces/600.css';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './style.css';
import { renderHome } from './views/home.js';
import { renderAsk } from './views/ask.js';
import { renderRequest } from './views/request.js';
import { renderProof } from './views/proof.js';
import { renderHow } from './views/how.js';
import { renderNewExpert } from './views/newExpert.js';
import { renderNotFound } from './views/notfound.js';

const app = document.getElementById('app');
let cleanup = null;

function navHtml(active) {
  return `
  <header class="nav">
    <a class="brand" href="#/" aria-label="Vouch home">
      <svg viewBox="0 0 64 64" width="30" height="30" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#14161c"/><path d="M32 10l18 7v13c0 11-7.4 19.5-18 24-10.6-4.5-18-13-18-24V17l18-7z" fill="#f5f0e6"/><path d="M23 32.5l6.4 6.4L42 26" fill="none" stroke="#145a4a" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      <span>Vouch</span>
    </a>
    <nav class="nav-links" aria-label="Primary">
      <a href="#/how" class="${active === 'how' ? 'active' : ''}">How it works</a>
      <a href="#/proof" class="${active === 'proof' ? 'active' : ''}">Live proof</a>
      <a href="#/new" class="${active === 'new' ? 'active' : ''}">Create your page</a>
    </nav>
    <div class="nav-right">
      <span class="net-chip"><i class="dot"></i>Pudge testnet · Fibt</span>
      <a class="btn btn-dark btn-sm" href="#/ask/nadia">Ask an expert</a>
    </div>
  </header>`;
}

function footerHtml() {
  return `
  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-brand">
        <strong>Vouch</strong>
        <span>Paid replies, guaranteed by the payment itself.</span>
      </div>
      <div class="footer-links">
        <a href="#/how">Protocol</a>
        <a href="#/proof">Live proof</a>
        <a href="#/new">Create your page</a>
        <a href="#/ask/nadia">Demo expert</a>
      </div>
      <p class="footer-note">Testnet demo on CKB Pudge · Fibt tokens have no real-money value · The bond pays from a real operator-backed testnet reserve (not yet a trustless CKB cell script).</p>
    </div>
  </footer>`;
}

function parseRoute() {
  const raw = (location.hash || '#/').replace(/^#/, '') || '/';
  const path = raw.split('?')[0];
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return { name: 'home' };
  if (parts[0] === 'ask' && parts[1]) return { name: 'ask', handle: decodeURIComponent(parts[1]) };
  if (parts[0] === 'r' && parts[1]) {
    if (parts[2] === 'expert') return { name: 'expert', id: decodeURIComponent(parts[1]) };
    return { name: 'request', id: decodeURIComponent(parts[1]) };
  }
  if (parts[0] === 'proof') return { name: 'proof' };
  if (parts[0] === 'how') return { name: 'how' };
  if (parts[0] === 'new') return { name: 'new' };
  return { name: 'notfound' };
}

async function render() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const route = parseRoute();
  let active = '';
  if (route.name === 'how') active = 'how';
  if (route.name === 'proof') active = 'proof';
  if (route.name === 'new') active = 'new';
  app.innerHTML = `${navHtml(active)}<main id="view" class="view"></main>${footerHtml()}`;
  const root = document.getElementById('view');
  try {
    switch (route.name) {
      case 'home': await renderHome(root); break;
      case 'ask': await renderAsk(root, route.handle); break;
      case 'request': cleanup = await renderRequest(root, route.id, false); break;
      case 'expert': cleanup = await renderRequest(root, route.id, true); break;
      case 'proof': await renderProof(root); break;
      case 'how': await renderHow(root); break;
      case 'new': await renderNewExpert(root); break;
      default: renderNotFound(root);
    }
  } catch (err) {
    console.error(err);
    root.innerHTML = `<section class="wrap section"><div class="error-box"><h2>Something went wrong</h2><p>${String(err?.message || err)}</p><a class="btn btn-dark" href="#/">Back to home</a></div></section>`;
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', render);
render();
