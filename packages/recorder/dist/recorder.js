"use strict";
(() => {
  // ../widget/src/finder.ts
  var HOST_TAG = "journey-agent-root";
  var TAG_ROLES = {
    BUTTON: "button",
    SELECT: "combobox",
    TEXTAREA: "textbox",
    H1: "heading",
    H2: "heading",
    H3: "heading",
    H4: "heading",
    H5: "heading",
    H6: "heading"
  };
  function roleOf(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\s+/)[0];
    if (el instanceof HTMLAnchorElement) return el.hasAttribute("href") ? "link" : null;
    if (el instanceof HTMLInputElement) {
      if (["button", "submit", "reset"].includes(el.type)) return "button";
      if (el.type === "checkbox" || el.type === "radio") return el.type;
      return "textbox";
    }
    return TAG_ROLES[el.tagName] ?? null;
  }
  var norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  function nameOf(el) {
    const label = el.getAttribute("aria-label");
    if (label) return norm(label);
    const ids = el.getAttribute("aria-labelledby");
    if (ids) return norm(ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent).join(" "));
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      if (el.labels?.length) return norm(el.labels[0].textContent);
      if (el instanceof HTMLInputElement && ["button", "submit", "reset"].includes(el.type)) return norm(el.value);
      return "";
    }
    return norm(el.textContent);
  }
  function query(selector) {
    const role = /^role=([\w-]+)(?:\[name="(.*)"\])?$/.exec(selector);
    if (role) {
      return [...document.querySelectorAll("body *")].filter(
        (el) => roleOf(el) === role[1] && (role[2] === void 0 || nameOf(el) === role[2])
      );
    }
    const text = /^text="(.*)"$/.exec(selector);
    if (text) {
      const all = [...document.querySelectorAll("body *")].filter((el) => norm(el.textContent) === text[1]);
      return all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
    }
    try {
      return [...document.querySelectorAll(selector)];
    } catch {
      return [];
    }
  }

  // src/selectors.ts
  var MAX_FALLBACKS = 3;
  var quote = (v) => v.replace(/["\\]/g, "\\$&");
  function actionable(target) {
    return target.closest("a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=option]") ?? target;
  }
  var generatedId = (id) => !/^[A-Za-z][\w-]*$/.test(id) || /\d{3,}|^(radix|headlessui|react|mui|ember|ext-gen)|^:r/i.test(id);
  function cssPath(el) {
    const parts = [];
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      if (node.id && !generatedId(node.id)) {
        parts.unshift(`#${CSS.escape(node.id)}`);
        break;
      }
      const tag = node.tagName.toLowerCase();
      const same = node.parentElement ? [...node.parentElement.children].filter((c) => c.tagName === node.tagName) : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(node) + 1})` : tag);
    }
    return parts.join(" > ");
  }
  function candidates(el) {
    const list = [];
    for (const attr of ["data-testid", "data-test", "data-cy"]) {
      const v = el.getAttribute(attr);
      if (v) list.push(`[${attr}="${quote(v)}"]`);
    }
    if (el.id && !generatedId(el.id)) list.push(`#${CSS.escape(el.id)}`);
    const role = roleOf(el);
    const name = nameOf(el);
    if (role && name && name.length <= 80) list.push(`role=${role}[name="${name}"]`);
    const text = norm(el.textContent);
    if (text && text.length <= 60) list.push(`text="${text}"`);
    const href = el.getAttribute("href");
    if (el instanceof HTMLAnchorElement && href && href.length <= 200) list.push(`a[href="${quote(href)}"]`);
    list.push(cssPath(el));
    return list;
  }
  function selectorsFor(el) {
    const unique = [...new Set(candidates(el))].filter((s) => {
      const matches = query(s);
      return matches.length === 1 && matches[0] === el;
    });
    if (!unique.length) return { selector: cssPath(el), fallbacks: [], unique: false };
    return { selector: unique[0], fallbacks: unique.slice(1, 1 + MAX_FALLBACKS), unique: true };
  }
  function looksDestructive(label) {
    return /\b(send|delete|remove|pay|purchase|buy|checkout|publish|confirm|reset|submit|unsubscribe|cancel)\b/i.test(label);
  }
  function urlPattern(pathname) {
    const pattern = pathname.split("/").map((seg) => /^\d+$|^[0-9a-f-]{16,}$|^[\w-]{24,}$/i.test(seg) ? "*" : seg).join("/");
    return pattern || "/";
  }
  function isSensitive(el) {
    const autocomplete = el.getAttribute("autocomplete") ?? "";
    return el instanceof HTMLInputElement && el.type === "password" || /^cc-|password/.test(autocomplete);
  }
  function labelOf(el) {
    return nameOf(el) || norm(el.textContent).slice(0, 60) || el.getAttribute("placeholder") || el.tagName.toLowerCase();
  }

  // src/page.ts
  var CSS2 = `
:host{all:initial}
*{box-sizing:border-box;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}
.bar{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:10px;background:#161a22;color:#fff;border-radius:999px;padding:6px 8px 6px 14px;box-shadow:0 6px 20px rgba(0,0,0,.3)}
.dot{width:9px;height:9px;border-radius:50%;background:#ff5a4e}
.paused .dot{background:#9aa2b2}
button{cursor:pointer;border:none;border-radius:999px;padding:5px 11px;background:#2e3441;color:#fff;font-weight:500}
button.finish{background:#3346d3}
button:focus-visible{outline:2px solid #8a98ff;outline-offset:2px}
.outline{position:fixed;z-index:2147483646;border:2px dashed #e89a00;border-radius:4px;pointer-events:none}
.tip{position:fixed;z-index:2147483647;max-width:min(520px,90vw);background:#161a22;color:#fff;border-radius:6px;padding:5px 8px;font:12px/1.35 ui-monospace,Menlo,monospace;pointer-events:none;overflow-wrap:anywhere}
.warn{color:#ffb52e}
.flash{position:fixed;z-index:2147483647;bottom:16px;left:50%;transform:translateX(-50%);background:#161a22;color:#fff;border-radius:8px;padding:8px 12px}
`;
  function h(tag, props = {}, ...kids) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...kids);
    return el;
  }
  function start() {
    const host = document.createElement("journey-recorder-root");
    const root = host.attachShadow({ mode: "open" });
    const label = h("span");
    const pause = h("button", { type: "button", textContent: "Pause" });
    const undo = h("button", { type: "button", textContent: "Undo last" });
    const finish = h("button", { type: "button", className: "finish", textContent: "Finish" });
    const bar = h("div", { className: "bar" }, h("span", { className: "dot" }), label, pause, undo, finish);
    const outline = h("div", { className: "outline", hidden: true });
    const tip = h("div", { className: "tip", hidden: true });
    const flash = h("div", { className: "flash", hidden: true });
    root.append(h("style", { textContent: `${CSS2}[hidden]{display:none!important}` }), bar, outline, tip, flash);
    document.documentElement.append(host);
    let state = { count: 0, paused: false, hideWidget: true };
    const hideWidget = new CSSStyleSheet();
    hideWidget.replaceSync(`html[data-ja-hide-widget] ${HOST_TAG}{display:none!important}`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, hideWidget];
    const show = (s) => {
      state = s;
      document.documentElement.toggleAttribute("data-ja-hide-widget", s.hideWidget);
      bar.classList.toggle("paused", s.paused);
      label.textContent = s.paused ? `Paused \xB7 ${s.count} steps` : `Recording \xB7 ${s.count} steps`;
      pause.textContent = s.paused ? "Resume" : "Pause";
    };
    let flashTimer = 0;
    const notify = (text) => {
      flash.textContent = text;
      flash.hidden = false;
      clearTimeout(flashTimer);
      flashTimer = window.setTimeout(() => flash.hidden = true, 2500);
    };
    window.__jaSync = () => void window.__jaState?.().then(show);
    window.__jaSync();
    pause.onclick = () => void window.__jaPause?.().then(show);
    undo.onclick = () => void window.__jaUndo?.().then((s) => (show(s), notify("Removed the last step")));
    finish.onclick = () => {
      label.textContent = "Saving\u2026";
      void window.__jaFinish?.();
    };
    const ours = (e) => e.composedPath().includes(host);
    const record = (step) => {
      if (state.paused) return;
      void window.__jaRecord?.({ ...step, locale: document.documentElement.lang || "en" }).then((s) => {
        show(s);
        notify(step.unique ? `Step ${s.count}: ${step.narration}` : `Step ${s.count} saved, but its selector is not unique: check it`);
      });
    };
    const base = (el) => {
      const sel = selectorsFor(el);
      return { selector: sel.selector, fallback_selectors: sel.fallbacks, url_pattern: urlPattern(location.pathname), unique: sel.unique };
    };
    const textLike = (el) => el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLInputElement && !["button", "submit", "reset", "checkbox", "radio", "file", "image"].includes(el.type);
    let hovered = null;
    document.addEventListener("mousemove", (e) => {
      if (ours(e) || state.paused) {
        outline.hidden = tip.hidden = true;
        hovered = null;
        return;
      }
      const el = actionable(e.target);
      const r = el.getBoundingClientRect();
      Object.assign(outline.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` });
      Object.assign(tip.style, { left: `${Math.max(4, r.left)}px`, top: `${r.bottom + 6 + 40 < innerHeight ? r.bottom + 6 : Math.max(4, r.top - 40)}px` });
      outline.hidden = tip.hidden = false;
      if (el === hovered) return;
      hovered = el;
      const sel = selectorsFor(el);
      tip.replaceChildren(
        sel.selector,
        sel.unique ? " \xB7 unique" : h("span", { className: "warn", textContent: " \xB7 not unique, check this step" }),
        isSensitive(el) ? h("span", { className: "warn", textContent: " \xB7 password/payment: never recorded" }) : ""
      );
    }, { capture: true, passive: true });
    document.addEventListener("click", (e) => {
      if (!e.isTrusted || ours(e)) return;
      const el = actionable(e.target);
      if (textLike(el)) return;
      const name = labelOf(el);
      record({ type: "click", ...base(el), narration: `Click ${name}.`, destructive: looksDestructive(name), value_source: { kind: "none" } });
    }, true);
    const recordedValue = /* @__PURE__ */ new WeakMap();
    const recordTyping = (el) => {
      if (el.value === recordedValue.get(el)) return;
      recordedValue.set(el, el.value);
      if (isSensitive(el)) return notify("Password and payment fields are never recorded");
      record({ type: "type", ...base(el), narration: `Fill in ${labelOf(el)}.`, destructive: false, value_source: { kind: "ask_visitor" } });
    };
    document.addEventListener("focusin", (e) => {
      const el = e.target;
      if (textLike(el)) recordedValue.set(el, el.value);
    }, true);
    document.addEventListener("change", (e) => {
      const el = e.target;
      if (e.isTrusted && !ours(e) && textLike(el)) recordTyping(el);
    }, true);
    document.addEventListener("keydown", (e) => {
      const el = e.target;
      if (!e.isTrusted || ours(e) || e.key !== "Enter" || !(el instanceof HTMLInputElement) || !textLike(el) || isSensitive(el)) return;
      recordTyping(el);
      record({ type: "press", ...base(el), key: "Enter", narration: "Press Enter.", destructive: false, value_source: { kind: "none" } });
    }, true);
  }
  if (window.top === window && !window.__jaRecorderLoaded) {
    window.__jaRecorderLoaded = true;
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
})();
