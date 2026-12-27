import "./document-links.css";

export default function DocumentLinks() {
  return (
    <nav className="document-links" aria-label="Documents">
      <a href="/docs.html">Docs</a>
      <a href="/privacy.html">Privacy Policy</a>
      <a href="/eula.html">EULA</a>
      <a href="/rules.html" data-testid="link-rules-footer">Rules Sheet</a>
    </nav>
  );
}
