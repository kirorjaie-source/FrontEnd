"use strict";

/* ===========================================================================
   host-gamenn.js — شاشة المدرّس أثناء اللعب (Kokquiz).
   السيرفر (GameService) هو اللي بيتحكم في الأسئلة والوقت والنقاط، والصفحة بتعرض
   الأحداث بس: Question → AnswerCount → Reveal → ... → GameFinished
   =========================================================================== */

const ADMIN_PAGE = "adminn.html";
const LOBBY_PAGE = "lobbyn.html";
const LOGIN_PAGE = "loginn.html";
const PODIUM_PAGE = "podium.html";   // صفحة المنصة النهائية — غيّر الاسم لو ملفك اسمه مختلف
const SHAPES = ["▲", "◆", "●", "■"];
const RESULTS_SECONDS = 3500; // نعرض الرسم البياني، وبعدها الترتيب لحد السؤال الجاي
const TOP_N = 5;              // عدد المراكز في شاشة الترتيب (والباقي في "Show all")

const $ = (id) => document.getElementById(id);
const escapeHTML = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[c]);
const formatTime = (secs) => (secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : String(secs));
const asArray = (v) => (Array.isArray(v) ? v : v?.items || v?.$values || []);
// يقرا حقل بأي حالة حروف (name / Name / NAME) وبأكتر من اسم محتمل
const pick = (o, ...names) => {
  for (const n of names) {
    const k = Object.keys(o || {}).find((key) => key.toLowerCase() === n.toLowerCase());
    if (k !== undefined) return o[k];
  }
  return undefined;
};

// السيرفر بيخزّن key (زي "fox") — هنا بنحوّله لإيموجي (مش بيعتمد على avatars.js)
const AVATAR_MAP = {
  fox: "🦊", lamb: "🐼", dove: "🕊️", lion: "🦁", fish: "🐊", tiger: "🐯", cat: "🐱",
  dog: "🐶", owl: "🦉", frog: "🐸", rabbit: "🐰", monkey: "🐵", penguin: "🐧",
  katkot: "🐥", unicorn: "🦄", gorilla: "🦧", butterfly: "🦋", koala: "🐨", bear: "🐻"
};
const avatarOf = (s) => {
  const v = String(pick(s, "avatar") ?? "").trim();
  return window.Kok?.avatarEmoji?.(v) || AVATAR_MAP[v] || (/[^\x00-\x7F]/.test(v) ? v : "");
};

// ارتفاع الشاشة الفعلي (للتابلت): نحسبه بالـ JS عشان vh بيغلط مع شريط المتصفح
function syncViewportVars() {
  const root = document.documentElement.style;
  const vh = window.visualViewport?.height || window.innerHeight;
  root.setProperty("--app-h", `${Math.round(vh)}px`);
  const hdr = document.querySelector(".game-header");
  if (hdr) root.setProperty("--hdr-h", `${hdr.offsetHeight}px`);
}
syncViewportVars();
window.addEventListener("DOMContentLoaded", syncViewportVars);
window.addEventListener("load", syncViewportVars);
window.addEventListener("resize", syncViewportVars);
window.addEventListener("orientationchange", () => setTimeout(syncViewportVars, 250));
window.visualViewport?.addEventListener("resize", syncViewportVars);

let session = null;
let currentChoices = [];   // [{ id, index, text }] للسؤال الحالي
let currentText = "";
let currentHasImage = false;
let currentType = "";       // questionType بتاع السؤال الحالي
let lastAnswered = 0;       // آخر عدد إجابات وصل من AnswerCount

let timerId = null;
let revealTimer = null;
let endAt = 0;
let countdownId = null;
let isLastQuestion = false;
let lastStandings = [];    // آخر ترتيب وصل (لشاشة الترتيب و"Show all")
let finalBoard = [];       // الترتيب النهائي
let leavingToAdmin = false; // المدرّس داس "إنهاء الجلسة": منروحش للمنصة، نرجع للوحة التحكم

/* ---------------- الشاشات ---------------- */

function showScreen(id) {
  document.querySelectorAll(".game-container > section").forEach((s) => {
    const on = s.id === id;
    s.classList.toggle("hidden", !on);
    s.classList.toggle("active", on);
  });

  // زرار Next: يظهر أثناء السؤال (Skip) والنتيجة والترتيب
  const next = $("btn-next");
  if (next) {
    next.style.display = ["screen-active-question", "screen-results", "screen-leaderboard"].includes(id) ? "" : "none";
    next.textContent = id === "screen-active-question" ? "Skip ⏭" : isLastQuestion ? "Finish 🏆" : "Next ▶";
  }
}

function stopTimer() {
  clearInterval(timerId);
  timerId = null;
}

function startTimer(seconds) {
  stopTimer();
  endAt = Date.now() + seconds * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    if ($("q-timer")) $("q-timer").textContent = formatTime(left);
    if (left <= 0) stopTimer();
  };
  tick();
  timerId = setInterval(tick, 250);
}

function updateHeaderPlayers(count) {
  if ($("header-players")) $("header-players").textContent = count;
}

/* ---------------- أحداث السيرفر ---------------- */

// GetReady: { seconds } — عدّ تنازلي 3..2..1 قبل كل سؤال
function onGetReady(d) {
  console.log("[host] GetReady", d);
  closeAllOverlay();
  const nb = $("btn-next");
  if (nb) nb.style.display = "none";   // مفيش Next أثناء العدّ
  // الشاشة المشتركة (countdown.js): دايرة منقطة + الرقم في النص
  Countdown.start(Number(d?.seconds ?? d?.secondsLeft ?? 3) || 3, { number: d?.number });
}

// HostChoiceDto(AnswerId, Index, Text): بنقرا بأي اسم، وبنرجع لترتيب القيم لو الاسم غريب
function parseHostChoice(c, i) {
  const vals = Object.values(c ?? {});
  return {
    id: c?.id ?? c?.answerId ?? c?.choiceId ?? c?.optionId ?? vals[0],
    index: c?.index ?? c?.slot ?? c?.order ?? c?.position ?? i,
    text: c?.text ?? c?.answerText ?? c?.title ?? vals.find((v) => typeof v === "string") ?? ""
  };
}

// HostQuestionDto: number, total, text, imageUrl, questionType, timeLimit, secondsLeft, choices[{id,index,text}]
function onQuestion(d) {
  console.log("[host] Question", d);
  isLastQuestion = false;
  Countdown.stop();
  closeAllOverlay();
  clearInterval(countdownId);
  clearTimeout(revealTimer);

  currentChoices = asArray(d.choices ?? d.answers ?? d.options)
    .map(parseHostChoice)
    .sort((a, b) => a.index - b.index);

  currentText = String(d.text ?? d.questionText ?? d.title ?? "").trim();
  currentType = String(d.questionType ?? d.type ?? "").toLowerCase();
  lastAnswered = 0;

  const qTextEl = $("active-q-text");
  if (qTextEl) {
    qTextEl.textContent = currentText;
    qTextEl.style.setProperty("display", "inline-block", "important");
    qTextEl.style.setProperty("visibility", "visible", "important");
    qTextEl.style.setProperty("opacity", "1", "important");
  }

  // سؤال بصورة أو بدون صورة: نص السؤال يفضل ظاهر دايماً
  currentHasImage = !!d.imageUrl;
  $("screen-active-question")?.classList.toggle("has-image", currentHasImage);

  const qHeader = qTextEl ? qTextEl.closest(".q-header") : document.querySelector("#screen-active-question .q-header");
  if (qHeader) {
    qHeader.style.setProperty("display", "block", "important");
    qHeader.style.setProperty("visibility", "visible", "important");
    qHeader.style.setProperty("opacity", "1", "important");
  }

  const img = $("q-image");
  const placeholder = $("q-placeholder");
  if (d.imageUrl && img) {
    img.src = d.imageUrl;
    img.style.setProperty("display", "block", "important");
    if (placeholder) placeholder.style.setProperty("display", "none", "important");
  } else {
    if (img) img.style.setProperty("display", "none", "important");
    if (placeholder) placeholder.style.removeProperty("display");
  }

  for (let i = 0; i < 4; i++) {
    const c = currentChoices[i];
    const label = $(`ans-${i}`);
    if (!label) continue;
    const box = label.closest(".ans-box");
    if (box) box.style.display = c ? "" : "none";
    label.textContent = c ? c.text : "";
    const stat = $(`stat-${i}`);
    if (stat) stat.textContent = "";
  }

  if ($("q-answers-count")) $("q-answers-count").textContent = "0";
  showScreen("screen-active-question");
  startTimer(Number(d.secondsLeft ?? d.timeLimit) || 20);
}

// AnswerCountDto: answered, total
function onAnswerCount(d) {
  console.log("[host] AnswerCount", d);
  const answered = d.answered ?? d.count ?? 0;
  lastAnswered = Number(answered) || 0;
  const total = d.total ?? d.players;
  if ($("q-answers-count")) $("q-answers-count").textContent = answered;
  if (total != null) updateHeaderPlayers(total);
}

// أعداد الإجابات: object { answerId: count } (Dictionary<int,int>) أو array — بأي اسم حقل
function extractCounts(d) {
  if (d.counts && typeof d.counts === "object") return d.counts;
  for (const v of Object.values(d)) {
    if (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).length
        && Object.values(v).every((n) => typeof n === "number")) return v;
  }
  return {};
}

// الترتيب: array فيه rank أو totalScore — بأي اسم حقل
function extractStandings(d) {
  if (Array.isArray(d.standings)) return d.standings;
  for (const v of Object.values(d)) {
    if (Array.isArray(v) && v.length && typeof v[0] === "object" && ("rank" in v[0] || "totalScore" in v[0])) return v;
  }
  return [];
}

// لغة الموقع: من إعدادات الموقع لو موجودة، وإلا من حروف نص السؤال (عربي/إنجليزي)
function siteLang() {
  try {
    const k = window.Kok;
    const fromApi = (typeof k?.lang === "function" ? k.lang() : k?.lang) || (typeof k?.getLang === "function" ? k.getLang() : "");
    const fromStore = ["lang", "language", "siteLang", "kokLang", "kok_lang", "churchQuizLang"]
      .map((key) => localStorage.getItem(key)).find(Boolean);
    const v = String(fromApi || fromStore || "").toLowerCase();
    if (v.startsWith("ar")) return "ar";
    if (v.startsWith("en")) return "en";
  } catch (_) { /* تجاهل */ }
  return /[\u0600-\u06FF]/.test(currentText) ? "ar" : "en";
}

const ORDER_LABELS = {
  ar: ["صحيحة", "خاطئة"],
  en: ["Correct", "Wrong"]
};
const ORDER_COLORS = ["#1f9d4a", "#d6263b"];
const ORDER_MARKS = ["✓", "✗"];

// HostRevealDto: number, total, correctAnswerId, counts{answerId:count}, standings[], isLast
function onReveal(d) {
  console.log("[host] Reveal", d);
  Countdown.stop();
  stopTimer();
  isLastQuestion = !!(d.isLast ?? d.last);

  const standings = extractStandings(d);
  const correctId = d.correctAnswerId ?? d.correctId ?? d.correct;
  const counts = extractCounts(d);
  let perSlot = [0, 1, 2, 3].map((i) => Number(counts[currentChoices[i]?.id] ?? 0));

  // أسئلة الترتيب: عمودين (صح / غلط) بدل أعمدة الاختيارات
  const isOrdering = /order|sort|arrange|sequence|رتب/i.test(currentType)
    || (perSlot.every((n) => n === 0) && lastAnswered > 0);
  let labels = [], marks = [], colors = [], visible = 4;

  if (isOrdering) {
    const num = (v) => (v === undefined || v === null || typeof v === "object" ? undefined : Number(v));
    let correct = num(pick(d, "correctCount", "correctAnswers", "correctPlayers", "numCorrect", "rightCount", "correctPlayersCount"));
    let wrong = num(pick(d, "wrongCount", "incorrectCount", "wrongAnswers", "incorrectAnswers", "wrongPlayers"));
    if (correct === undefined) correct = standings.filter((s) => Number(pick(s, "pointsEarned")) > 0).length;
    const total = Number(pick(d, "answeredCount", "totalAnswers", "answered")) || lastAnswered || (correct + (wrong || 0));
    if (wrong === undefined) wrong = Math.max(0, total - correct);
    perSlot = [correct, wrong, 0, 0];
    labels = ORDER_LABELS[siteLang()];
    marks = ORDER_MARKS;
    colors = ORDER_COLORS;
    visible = 2;
  }

  const max = Math.max(1, ...perSlot.slice(0, visible));
  const maxBar = Math.max(110, Math.min(Math.round(window.innerHeight * 0.4), 380));

  if ($("result-q-text")) {
    $("result-q-text").textContent = currentText;
    $("result-q-text").style.display = "";
  }

  const bars = [];
  for (let i = 0; i < 4; i++) {
    const bar = $(`bar-${i}`);
    if (!bar) continue;
    const wrap = bar.closest(".bar-wrapper");
    const choice = currentChoices[i];
    const show = isOrdering ? i < visible : !!choice;
    const isCorrect = isOrdering ? i === 0 : !!choice && choice.id === correctId;

    if (wrap) {
      wrap.style.display = show ? "" : "none";
      wrap.style.opacity = isOrdering || isCorrect ? "1" : "0.4";
      const base = wrap.querySelector(".bar-base");
      if (base) base.textContent = isOrdering ? marks[i] || "" : SHAPES[i] + (isCorrect ? " ✓" : "");
      let lab = wrap.querySelector(".bar-label");
      if (!lab) { lab = document.createElement("div"); lab.className = "bar-label"; wrap.appendChild(lab); }
      lab.textContent = isOrdering ? labels[i] || "" : (choice ? choice.text : "");
    }
    // لون العمود: ألوان الترتيب أو الألوان الأصلية بتاعة الاختيارات
    bar.style.background = isOrdering ? colors[i] || "" : "";
    if ($(`count-${i}`)) $(`count-${i}`).textContent = perSlot[i];

    bar.style.height = "8px";   // نبدأ من تحت عشان العمود يطلع بأنيميشن
    bars.push({ bar, h: Math.max(8, Math.round((perSlot[i] / max) * maxBar)) });
  }

  showScreen("screen-results");
  void document.body.offsetHeight;   // reflow: يخلّي الـ transition يشتغل بعد ما الشاشة تظهر
  requestAnimationFrame(() => requestAnimationFrame(() => {
    bars.forEach(({ bar, h }) => { bar.style.height = `${h}px`; });
  }));

  clearTimeout(revealTimer);
  revealTimer = setTimeout(() => {
    renderLeaderboard(standings);
    showScreen("screen-leaderboard");
  }, RESULTS_SECONDS);
}

/* ---------------- شاشة المراكز (Leaderboard) ---------------- */

// صف واحد في الترتيب: رقم المركز + الشخصية + الاسم + الصعود/النزول + streak + النقاط
function rowHTML(s, i, max, delayIndex = i) {
  const rank = Number(pick(s, "rank")) || i + 1;
  const rawName = String(pick(s, "name", "playerName", "nickname") ?? "Player");
  const score = Number(pick(s, "totalScore", "score", "points")) || 0;
  const earned = Number(pick(s, "pointsEarned")) || 0;
  const change = Number(pick(s, "rankChange")) || 0;
  const streak = Number(pick(s, "streak")) || 0;
  const pct = max > 0 ? Math.max(6, Math.round((score / max) * 100)) : 6;

  const arrow = change > 0 ? `<span class="lb2-chg up">▲ ${change}</span>`
    : change < 0 ? `<span class="lb2-chg down">▼ ${Math.abs(change)}</span>` : "";
  const fire = streak > 1 ? `<span class="lb2-streak">🔥 ${streak}</span>` : "";
  const crown = rank === 1 ? `<span class="lb2-crown">👑</span>` : "";
  const initial = escapeHTML(avatarOf(s) || ([...rawName.trim()][0] ?? "?"));

  return `
    <div class="lb2-row r${rank <= 3 ? rank : "x"}" style="--i:${delayIndex};--w:${pct}%">
      <span class="lb2-fill"></span>
      <span class="lb2-rank">${rank}</span>
      <span class="lb2-av">${initial}</span>
      <span class="lb2-name">${crown}${escapeHTML(rawName)}</span>
      ${arrow}${fire}
      <span class="lb2-pts"><b class="lb2-score" data-to="${score}" data-delay="${delayIndex * 110}">${score}</b>${earned ? `<small>+${earned}</small>` : ""}</span>
    </div>`;
}

// عدّاد النقاط: من 0 للقيمة النهائية
function countUp(root) {
  root.querySelectorAll("[data-to]").forEach((el) => {
    const to = Number(el.dataset.to) || 0;
    const t0 = performance.now() + (Number(el.dataset.delay) || 0);
    const dur = 900;
    el.textContent = "0";
    const step = (now) => {
      const p = Math.min(1, Math.max(0, (now - t0) / dur));
      el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

const scoreOf = (s) => Number(pick(s, "totalScore", "score", "points")) || 0;

// StandingDto: playerId, name, totalScore, pointsEarned, rank, rankChange, streak, avatar
function renderLeaderboard(standings) {
  lastStandings = standings;
  const list = $("leaderboard-list");
  if (!list) return;

  const max = Math.max(1, ...standings.map(scoreOf));
  list.innerHTML = standings.length
    ? standings.slice(0, TOP_N).map((s, i) => rowHTML(s, i, max)).join("")
    : `<div class="lb2-empty">No standings yet</div>`;
  countUp(list);

  const more = $("btn-show-all");
  if (more) {
    more.classList.toggle("hidden", standings.length <= TOP_N);
    more.textContent = `Show all players (${standings.length})`;
  }
}

// نافذة كل المراكز
function openAllOverlay(board) {
  const overlay = $("all-overlay");
  const list = $("all-list");
  if (!overlay || !list) return;
  const max = Math.max(1, ...board.map(scoreOf));
  list.innerHTML = board.map((s, i) => rowHTML(s, i, max, Math.min(i, 10))).join("");
  if ($("all-sub")) $("all-sub").textContent = `${board.length} PLAYERS`;
  overlay.classList.remove("hidden");
  overlay.scrollTop = 0;
  countUp(list);
}

function closeAllOverlay() {
  $("all-overlay")?.classList.add("hidden");
}

// GameFinished: List<StandingDto>
function onFinished(board) {
  console.log("[host] GameFinished", board);
  if (leavingToAdmin) return;
  Countdown.stop();
  closeAllOverlay();
  stopTimer();
  clearTimeout(revealTimer);

  const top = asArray(board);
  finalBoard = top;

  try {
    localStorage.setItem("churchQuizFinalStandings", JSON.stringify(top.map((s, i) => ({
      name: pick(s, "name", "playerName", "nickname") ?? "Player",
      score: scoreOf(s),
      avatar: avatarOf(s),
      rank: Number(pick(s, "rank")) || i + 1
    }))));
  } catch { /* ignore */ }

  window.location.replace(PODIUM_PAGE);
}

/* ---------------- التشغيل ---------------- */

function leave(message, page) {
  if (message) alert(message);
  window.location.href = page;
}

document.addEventListener("DOMContentLoaded", async () => {
  if (!Api.auth.requireLogin(LOGIN_PAGE)) return;

  session = Api.game.current();
  if (!session || !session.roomCode) return leave("No active session found.", ADMIN_PAGE);

  const pin = session.roomCode;
  updateHeaderPlayers((await Api.game.players()).length);
  showScreen("screen-get-ready");

  $("btn-return-admin")?.addEventListener("click", async () => {
    if (!confirm("إنهاء الجلسة للجميع؟\nEnd this session for everyone?")) return;
    const btn = $("btn-return-admin");
    if (btn) btn.disabled = true;
    leavingToAdmin = true;
    try {
      await Api.game.end();
    } catch (err) {
      leavingToAdmin = false;
      if (btn) btn.disabled = false;
      alert("Could not end the session: " + (err.message || err.code));
      return;
    }
    try { await Api.realtime.disconnect(); } catch { /* ignore */ }
    window.location.href = ADMIN_PAGE;
  });

  $("btn-show-all")?.addEventListener("click", () => openAllOverlay(lastStandings));
  $("btn-show-all-final")?.addEventListener("click", () => openAllOverlay(finalBoard));
  $("all-close")?.addEventListener("click", closeAllOverlay);
  $("all-overlay")?.addEventListener("click", (e) => { if (e.target === $("all-overlay")) closeAllOverlay(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAllOverlay(); });

  $("btn-next")?.addEventListener("click", async () => {
    const btn = $("btn-next");
    btn.disabled = true;
    try {
      await Api.realtime.invoke("NextPhase");
    } catch (err) {
      alert("Could not move on: " + (err.message || err.code));
    } finally {
      setTimeout(() => { btn.disabled = false; }, 800);
    }
  });

  Api.realtime.on("GetReady", onGetReady);
  Api.realtime.on("Question", onQuestion);
  Api.realtime.on("AnswerCount", onAnswerCount);
  Api.realtime.on("Reveal", onReveal);
  Api.realtime.on("GameFinished", onFinished);
  Api.realtime.on("PlayerJoined", async () => updateHeaderPlayers((await Api.game.players()).length));

  try {
    await Api.realtime.connect({ pin, role: "host" });
  } catch (err) {
    return leave("Could not connect to the live server: " + (err.message || err.code), LOBBY_PAGE);
  }

  if (session.status === "playing") {
    console.warn("اللعبة بدأت قبل كده — بنستنى السؤال أو النتيجة الجاية.");
    return;
  }

  try {
    await Api.game.start(pin);
  } catch (err) {
    leave("Could not start the game: " + (err.message || err.code), LOBBY_PAGE);
  }
});