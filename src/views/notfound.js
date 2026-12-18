export function renderNotFound(root) {
  root.innerHTML = `
  <section class="wrap section">
    <div class="error-box">
      <div class="eyebrow">404</div>
      <h2>That page isn’t sealed here.</h2>
      <p>The link may be wrong, or the request expired.</p>
      <a class="btn btn-dark" href="#/">Back to home</a>
    </div>
  </section>`;
}
