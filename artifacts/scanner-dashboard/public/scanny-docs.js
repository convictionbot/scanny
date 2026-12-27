// Read the shared preference before the stylesheet loads to avoid a light flash.
(() => {
  const root = document.documentElement;
  try {
    if (localStorage.getItem("scanny-theme") === "dark") root.dataset.theme = "dark";
  } catch {
    // Storage can be unavailable in a private browser.
  }

  document.addEventListener("DOMContentLoaded", () => {
    const button = document.querySelector(".guide-header button.guide-icon-btn");
    function updateLabel() {
      const label = root.dataset.theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
      button.setAttribute("aria-label", label);
      button.title = label;
    }

    updateLabel();
    button.hidden = false;
    button.addEventListener("click", () => {
      root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
      updateLabel();
      try {
        localStorage.setItem("scanny-theme", root.dataset.theme);
      } catch {
        // The selected theme still applies on this page.
      }
    });
  });
})();
