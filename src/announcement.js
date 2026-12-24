// A small bar that tells about new features. It stays until the person closes it or opens
// one of them. For the next news, change `news`: a new id shows the bar to everyone again.
import { escapeHtml, icon } from "./ui.js";

export const news = {
  id: "2026-12-office",
  text: "Word, Excel ve PowerPoint dosyalarınızı artık PDF’ye dönüştürebilirsiniz.",
  links: [
    { label: "Word", route: "donustur", kind: "word" },
    { label: "Excel", route: "donustur", kind: "excel" },
    { label: "PowerPoint", route: "donustur", kind: "powerpoint" },
  ],
};
const storageKey = "pdfbrennt-duyuru";

// Private windows and strict settings can refuse storage. The bar then returns with the next visit.
function seenId() {
  try {
    return localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

function remember(id) {
  try {
    localStorage.setItem(storageKey, id);
  } catch {
    // Only the reminder is lost.
  }
}

// `open` receives the link that was chosen.
export function showAnnouncement(bar, open) {
  if (seenId() === news.id) return;
  bar.innerHTML = `<div class="shell announcement-inner">
      <p><strong>Yeni</strong> ${escapeHtml(news.text)}</p>
      <span class="announcement-links">${news.links.map(({ label, route }, index) =>
        `<a href="#${route}" data-news="${index}">${escapeHtml(label)}</a>`).join("")}</span>
      <button type="button" class="icon-button" aria-label="Duyuruyu kapat" title="Kapat">${icon("close", 17)}</button>
    </div>`;
  bar.hidden = false;
  bar.addEventListener("click", event => {
    const link = event.target.closest("[data-news]");
    if (!link && !event.target.closest("button")) return;
    remember(news.id);
    bar.hidden = true;
    if (link) open(news.links[Number(link.dataset.news)]);
    else document.querySelector("#app").focus({ preventScroll: true });
  });
}
