// Relative path: works wherever the app is served from (localhost or deployed).
const API = "/scrape";

const btn = document.querySelector(".search-btn");
const urlInput = document.querySelector("#url");

function showAlert(type, html) {
  document.querySelectorAll(".result-alert").forEach((el) => el.remove());
  const el = document.createElement("div");
  el.className = `result-alert alert alert-${type} alert-dismissible fade show mt-3`;
  el.setAttribute("role", "alert");
  el.innerHTML = `${html}
    <button type="button" class="btn-close" data-bs-dismiss="alert" aria-label="Close"></button>`;
  document.querySelector(".input-group").after(el);
}

function triggerDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  // Keep the element and object URL alive briefly; removing them immediately
  // cancels the download in some browsers. The URL is also reused by the
  // manual fallback link below, so revoke well after that.
  setTimeout(() => {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  }, 1000);
  return objectUrl;
}

async function scrape() {
  const url = (urlInput.value || "").trim();
  if (!url) {
    showAlert("warning", "Please enter a URL first.");
    return;
  }

  const maxPages = document.querySelector("#maxPages")?.value || 80;
  const maxDepth = document.querySelector("#maxDepth")?.value || 2;

  btn.textContent = "Searching…";
  btn.classList.add("disabled");

  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, maxPages, maxDepth }),
    });

    if (!res.ok) {
      const { error } = await res.json().catch(() => ({ error: `Request failed (${res.status})` }));
      showAlert("danger", error);
      return;
    }

    const count = res.headers.get("X-Email-Count") || "?";
    const pages = res.headers.get("X-Pages-Visited") || "?";
    const stoppedBy = res.headers.get("X-Stopped-By") || "";
    const engine = res.headers.get("X-Engine") || "";

    const blob = await res.blob();
    const dispo = res.headers.get("Content-Disposition") || "";
    const match = dispo.match(/filename="?([^"]+)"?/);
    const filename = match ? match[1] : "emails.txt";

    const objectUrl = triggerDownload(blob, filename);

    showAlert(
      count === "0" ? "warning" : "success",
      `Found <strong>${count}</strong> email(s) across <strong>${pages}</strong> page(s)
       (${stoppedBy}${engine ? `, ${engine} engine` : ""}).
       <a href="${objectUrl}" download="${filename}">Download ${filename}</a>
       (click here if it didn't start automatically).`
    );
  } catch (err) {
    showAlert("danger", `Could not reach the server. Is it running? (${err.message})`);
  } finally {
    btn.textContent = "Search";
    btn.classList.remove("disabled");
  }
}

btn.addEventListener("click", scrape);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") scrape();
});
