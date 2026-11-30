"use strict";
/* ============================================================
   inactive-churches.js — الكنايس الممسوحة مؤقتاً (Not active) — للأدمن بس
   ضيفه في manage-roles.html:  <script src="../JS/inactive-churches.js" defer></script>
   بيحط زرار "Not active" في الصفحة، وبيفتح قايمة فيها: استرجاع / مسح نهائي.
   ============================================================ */
(function () {
  const AR = localStorage.getItem("kokLang") === "ar";
  const tr = (ar, en) => (AR ? ar : en);
  const API = (window.Api && Api.config && Api.config.API_BASE) || "https://localhost:7152/api";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[c]);

  function token() {
    return localStorage.getItem("token") || localStorage.getItem("churchQuizToken") || "";
  }

  function isAdmin() {
    try {
      const t = token();
      if (!t) return false;
      const p = JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      const role = p.role || p["http://schemas.microsoft.com/ws/2008/06/identity/claims/role"] || "";
      return [].concat(role).map((r) => String(r).toLowerCase()).includes("admin");
    } catch { return false; }
  }

  async function call(method, path) {
    const res = await fetch(API + path, { method, headers: { Authorization: "Bearer " + token() } });
    if (!res.ok) {
      let msg = "";
      try { const d = await res.json(); msg = d.message || d.title || ""; } catch { /* no body */ }
      if (res.status === 403) msg = tr("ليس لديك صلاحية.", "Not allowed.");
      throw new Error(msg || `Server error (${res.status})`);
    }
    if (res.status === 204) return null;
    try { return await res.json(); } catch { return null; }
  }

  function injectStyles() {
    if (document.getElementById("kq-inactive-css")) return;
    const st = document.createElement("style");
    st.id = "kq-inactive-css";
    st.textContent = `
.kq-ina-btn{display:inline-flex;align-items:center;gap:6px;padding:9px 16px;border-radius:12px;border:1.5px solid #cbd5e1;background:#fff;color:#0b1e36;font:inherit;font-weight:800;font-size:13.5px;cursor:pointer;margin:8px}
.kq-ina-btn:hover{background:#f1f5f9}
.kq-ina-ov{position:fixed;inset:0;background:rgba(10,22,38,.65);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px;z-index:10050}
.kq-ina-box{background:#fff;color:#0b1e36;border-radius:20px;max-width:520px;width:100%;max-height:85vh;overflow:auto;padding:22px;box-shadow:0 24px 60px rgba(0,0,0,.35);border:2px solid #F4B41A}
.kq-ina-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
.kq-ina-head h3{margin:0;font-size:18px;font-weight:800}
.kq-ina-x{background:none;border:none;font-size:20px;cursor:pointer;color:#64748b}
.kq-ina-sub{margin:0 0 14px;font-size:13px;color:#64748b}
.kq-ina-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:12px;border:1.5px solid #e2e8f0;border-radius:14px;margin-bottom:10px}
.kq-ina-name{font-weight:800}
.kq-ina-meta{font-size:12.5px;color:#64748b}
.kq-ina-acts{display:flex;gap:8px;flex-wrap:wrap}
.kq-ina-acts button{padding:8px 12px;border-radius:10px;border:none;font:inherit;font-weight:800;font-size:13px;cursor:pointer}
.kq-ina-restore{background:#16a34a;color:#fff}
.kq-ina-purge{background:#fee2e2;color:#b91c1c;border:1px solid #fecaca !important}
.kq-ina-confirm{flex:1 1 100%;display:flex;flex-direction:column;gap:8px}
.kq-ina-input{padding:10px 12px;border-radius:10px;border:1.5px solid #cbd5e1;font:inherit;width:100%;box-sizing:border-box}
.kq-ina-purge:disabled{opacity:.5;cursor:not-allowed}
.kq-ina-empty{text-align:center;padding:26px 10px;color:#64748b;font-weight:700}
.kq-ina-msg{margin:0 0 10px;font-size:13px;font-weight:700;color:#dc2626;min-height:0}
[data-theme="dark"] .kq-ina-box{background:#0F223D;color:#F8FAFC}
[data-theme="dark"] .kq-ina-row{border-color:#1e3a5f}
[data-theme="dark"] .kq-ina-btn{background:#102847;color:#f8fafc;border-color:#1e3a5f}`;
    document.head.appendChild(st);
  }

  async function openInactive() {
    injectStyles();
    document.getElementById("kq-ina-ov")?.remove();
    const ov = document.createElement("div");
    ov.id = "kq-ina-ov";
    ov.className = "kq-ina-ov";
    ov.innerHTML = `<div class="kq-ina-box" role="dialog" aria-modal="true">
      <div class="kq-ina-head"><h3>${tr("الكنايس غير النشطة", "Inactive churches")}</h3><button type="button" class="kq-ina-x" data-x>✕</button></div>
      <p class="kq-ina-sub">${tr("الكنايس اللي اتمسحت مؤقتاً. تقدر ترجّعها أو تمسحها نهائي.", "Temporarily deleted churches. Restore them or delete them forever.")}</p>
      <p class="kq-ina-msg" id="kq-ina-msg"></p>
      <div id="kq-ina-list"><div class="kq-ina-empty">${tr("جاري التحميل...", "Loading...")}</div></div>
    </div>`;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    const msg = (t) => { ov.querySelector("#kq-ina-msg").textContent = t || ""; };

    async function load() {
      const box = ov.querySelector("#kq-ina-list");
      try {
        const list = (await call("GET", "/Churches/inactive")) || [];
        if (!list.length) { box.innerHTML = `<div class="kq-ina-empty">✔ ${tr("مفيش كنايس غير نشطة.", "No inactive churches.")}</div>`; return; }
        box.innerHTML = list.map((c) => `
          <div class="kq-ina-row" data-id="${c.id}" data-name="${esc(c.name)}">
            <div><div class="kq-ina-name">⛪ ${esc(c.name)}</div><div class="kq-ina-meta">👥 ${c.membersCount}</div></div>
            <div class="kq-ina-acts">
              <button type="button" class="kq-ina-restore" data-restore>↩ ${tr("استرجاع", "Restore")}</button>
              <button type="button" class="kq-ina-purge" data-purge>🗑 ${tr("مسح نهائي", "Delete forever")}</button>
            </div>
          </div>`).join("");
      } catch (e) { box.innerHTML = `<div class="kq-ina-empty">${esc(e.message)}</div>`; }
    }

    ov.addEventListener("click", async (e) => {
      if (e.target === ov || e.target.closest("[data-x]")) return close();
      const row = e.target.closest(".kq-ina-row");
      if (!row) return;
      const id = row.dataset.id, name = row.dataset.name;
      const btn = e.target.closest("button");
      if (!btn) return;
      msg("");
      try {
        if (btn.hasAttribute("data-restore")) {
          btn.disabled = true;
          await call("POST", `/Churches/${id}/restore`);
          await load();
        } else if (btn.hasAttribute("data-purge")) {
          // خانة تأكيد جوه نفس الصف (من غير نوافذ تانية)
          let box = row.querySelector(".kq-ina-confirm");
          if (!box) {
            box = document.createElement("div");
            box.className = "kq-ina-confirm";
            box.innerHTML = `<div class="kq-ina-meta">${tr("للتأكيد اكتب اسم الكنيسة بالظبط (بيتمسح كل حاجة ومينفعش يرجع):", "Type the church name to confirm (everything is erased for good):")}</div>
              <input type="text" class="kq-ina-input" autocomplete="off" placeholder="${esc(name)}">
              <button type="button" class="kq-ina-purge" data-purge-go disabled>🗑 ${tr("تأكيد المسح النهائي", "Confirm delete")}</button>`;
            row.appendChild(box);
            box.querySelector("input").addEventListener("input", (ev) => {
              box.querySelector("[data-purge-go]").disabled = ev.target.value.trim() !== String(name).trim();
            });
            box.querySelector("input").focus();
          }
        } else if (btn.hasAttribute("data-purge-go")) {
          btn.disabled = true;
          await call("DELETE", `/Churches/${id}/permanent`);
          await load();
        }
      } catch (err) { msg(err.message); btn.disabled = false; }
    });
    load();
  }

  function mount() {
    injectStyles();
    const existing = document.getElementById("kq-ina-btn");   // لو الزرار مكتوب في الـ HTML نربطه بس
    if (existing) {
      if (!existing.dataset.bound) { existing.dataset.bound = "1"; existing.addEventListener("click", openInactive); }
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "kq-ina-btn";
    btn.textContent = "🗂 Not active";
    btn.addEventListener("click", openInactive);
    // الأفضل: جنب زرار "إضافة كنيسة" في صفحة Manage Roles (والسيرفر هو اللي بيرفض لو مش أدمن)
    const addBtn = document.getElementById("openAddChurchBtn");
    if (addBtn) {
      btn.className = addBtn.className;
      addBtn.parentNode.insertBefore(btn, addBtn);
      return;
    }
    if (!isAdmin()) return;
    btn.className = "kq-ina-btn";
    const host = document.querySelector("[data-inactive-slot]") || document.querySelector(".top-actions") || document.querySelector("header") || document.querySelector("main") || document.body;
    host.prepend(btn);
  }

  window.KokInactive = { open: openInactive, mount };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
