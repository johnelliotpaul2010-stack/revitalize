// Functions injected into the page Cobalt is working on. Each must be self-contained (Chrome serialises them).

/** The page as text: address, title, errors, numbered interactive elements, then visible text. */
export function snapshot() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return (r.width > 0 || r.height > 0) && st.visibility !== "hidden" && st.display !== "none";
  };
  const secret = (el) => el.type === "password" || /^cc-/.test(el.autocomplete || "") || /pass|card.?num|cvv|cvc|ssn/i.test((el.name || "") + " " + (el.id || ""));
  const labelOf = (el) => {
    const byFor = el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    const t = el.getAttribute("aria-label") || (byFor && byFor.innerText) || (el.closest("label") && el.closest("label").innerText) || el.innerText || el.getAttribute("title") || el.getAttribute("alt") || "";
    return t.replace(/\s+/g, " ").trim().slice(0, 80);
  };
  document.querySelectorAll("[data-cobalt-id]").forEach((el) => el.removeAttribute("data-cobalt-id"));
  const sel = "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [contenteditable=true]";
  const items = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    if (!visible(el) || n >= 150) continue;
    n++;
    el.setAttribute("data-cobalt-id", String(n));
    const tag = el.tagName.toLowerCase();
    const kind = tag === "input" ? `input(${el.type || "text"})` : tag === "a" ? "link" : el.getAttribute("role") || tag;
    let d = `[${n}] ${kind}`;
    const label = labelOf(el);
    if (label) d += ` "${label}"`;
    if (el.placeholder) d += ` placeholder="${el.placeholder.slice(0, 60)}"`;
    if ((tag === "input" || tag === "textarea") && el.value && !secret(el) && !["submit", "button"].includes(el.type)) d += ` value="${el.value.slice(0, 60)}"`;
    if (secret(el)) d += " (private field: Cobalt won't type here)";
    if (el.type === "checkbox" || el.type === "radio") d += el.checked ? " (checked)" : " (not checked)";
    if (tag === "select") d += ` value="${(el.options[el.selectedIndex] || {}).text || ""}"`;
    if (el.disabled) d += " (disabled)";
    if (tag === "a") d += ` → ${el.getAttribute("href").slice(0, 80)}`;
    items.push(d);
  }
  const text = (document.body ? document.body.innerText : "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const errors = window.__cobaltErrors || [];
  return [
    `Address: ${location.href}`,
    `Title: ${document.title || "(none)"}`,
    `JavaScript errors: ${errors.length ? "\n- " + errors.join("\n- ") : "none seen"}`,
    `Interactive elements (${items.length}):`,
    items.join("\n") || "(none)",
    `Visible text:`,
    text.length > 8000 ? text.slice(0, 8000) + "\n… (more below; scroll down and read again)" : text || "(empty page)",
  ].join("\n");
}

export function clickElement(n) {
  const el = document.querySelector(`[data-cobalt-id="${n}"]`);
  if (!el) return `No element [${n}] on this page any more. Read the page again to get fresh numbers.`;
  el.scrollIntoView({ block: "center" });
  el.focus && el.focus();
  el.click();
  return "ok";
}

export function typeInto(n, text, submit) {
  const el = document.querySelector(`[data-cobalt-id="${n}"]`);
  if (!el) return `No element [${n}] on this page any more. Read the page again to get fresh numbers.`;
  if (el.type === "password" || /^cc-/.test(el.autocomplete || "") || /pass|card.?num|cvv|cvc|ssn/i.test((el.name || "") + " " + (el.id || ""))) {
    return "Refused: that's a password or payment field. Cobalt never types there; the person has to.";
  }
  el.scrollIntoView({ block: "center" });
  el.focus();
  if (el.isContentEditable) {
    el.textContent = text;
  } else {
    // Use the native setter so frameworks like React notice the change.
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  if (submit) {
    const opts = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
    el.dispatchEvent(new KeyboardEvent("keydown", opts));
    el.dispatchEvent(new KeyboardEvent("keypress", opts));
    el.dispatchEvent(new KeyboardEvent("keyup", opts));
    if (el.form && typeof el.form.requestSubmit === "function") el.form.requestSubmit();
  }
  return "ok";
}

export function scrollPage(direction) {
  window.scrollBy({ top: (direction === "up" ? -1 : 1) * window.innerHeight * 0.85 });
  return "ok";
}
