/* NestWorth · frontend logic
   Talks to the existing Flask API:
     GET  /api/options  -> dropdown values taken from the trained model
     POST /predict      -> { predicted_price }  (₹ Lakh)
*/
(() => {
  "use strict";

  // ---------- Config ----------
  const LIMITS = {
    total_sqft: { min: 300, max: 10000, label: "Total area" },
    bhk:        { min: 1,   max: 10,    label: "BHK" },
    bath:       { min: 1,   max: 10,    label: "Bathrooms" },
    balcony:    { min: 0,   max: 3,     label: "Balconies" },
  };
  const HISTORY_KEY = "nestworth.history.v1";
  const HISTORY_MAX = 5;
  const MIN_LOADING_MS = 600; // so the loading animation is visible on fast responses

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const form = $("predict-form");
  const btn = $("predict-btn");
  const resetBtn = $("reset-btn");
  const areaGroup = $("area-type-group");
  const locInput = $("location-input");
  const locList = $("location-list");
  const locClear = $("location-clear");
  const softWarn = $("soft-warning");
  const resultCard = $("result-card");
  const states = {
    empty: $("state-empty"),
    loading: $("state-loading"),
    error: $("state-error"),
    result: $("state-result"),
  };

  // ---------- State ----------
  let options = null;
  let selectedLocation = null; // { value, label, count, median_pps } | { value, label, other:true }
  let activeIndex = -1;
  let visibleItems = [];
  let lastPayloadMeta = null;

  // ---------- Helpers ----------
  const fmtInt = new Intl.NumberFormat("en-IN");
  const fmtRupees = (n) => "₹" + fmtInt.format(Math.round(n));

  function showState(name) {
    Object.entries(states).forEach(([k, el]) => { el.hidden = k !== name; });
    resultCard.setAttribute("aria-busy", name === "loading" ? "true" : "false");
  }

  function fieldOf(el) { return el.closest(".field"); }

  function setError(fieldId, message) {
    const field = $(fieldId);
    if (!field) return;
    const p = field.querySelector(".error");
    field.classList.toggle("invalid", Boolean(message));
    if (p) p.textContent = message || "";
  }

  function clearErrors() {
    document.querySelectorAll(".field").forEach((f) => {
      f.classList.remove("invalid");
      const p = f.querySelector(".error");
      if (p) p.textContent = "";
    });
  }

  function selectedAreaType() {
    const checked = form.querySelector('input[name="area_type"]:checked');
    return checked ? { value: checked.value, label: checked.dataset.label } : null;
  }

  // ---------- Load options ----------
  async function init() {
    try {
      const res = await fetch("/api/options");
      if (!res.ok) throw new Error("options " + res.status);
      options = await res.json();
    } catch (err) {
      areaGroup.innerHTML = "";
      setError("field-area_type", "Could not load options from the server. Is Flask running?");
      return;
    }
    buildAreaTypes(options.area_types);
    locInput.disabled = false;
    btn.disabled = false;
    fillStats(options);
    renderHistory();
  }

  function fillStats(o) {
    const set = (id, text) => {
      const el = $(id);
      el.querySelector("strong").textContent = text;
      el.hidden = false;
    };
    if (o.meta && o.meta.listings) set("stat-listings", fmtInt.format(o.meta.listings));
    if (o.locations && o.locations.length) set("stat-locs", fmtInt.format(o.locations.length));
    if (o.meta && o.meta.k) set("stat-k", "k = " + o.meta.k);
  }

  function buildAreaTypes(list) {
    areaGroup.innerHTML = "";
    list.forEach((a) => {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "area_type";
      input.value = a.value;            // exact string the model was trained on
      input.dataset.label = a.label;
      input.addEventListener("change", () => setError("field-area_type", ""));
      const dot = document.createElement("span");
      dot.className = "dot";
      const text = document.createElement("span");
      text.textContent = a.label;
      label.append(input, dot, text);
      areaGroup.appendChild(label);
    });
  }

  // ---------- Location combobox ----------
  function matchLocations(q) {
    const query = q.trim().toLowerCase();
    let list = options.locations;
    if (query) {
      const starts = [], contains = [];
      list.forEach((l) => {
        const lab = l.label.toLowerCase();
        if (lab.startsWith(query)) starts.push(l);
        else if (lab.includes(query)) contains.push(l);
      });
      list = starts.concat(contains);
    }
    return list.slice(0, 80);
  }

  function openList() {
    if (!options) return;
    const matches = matchLocations(locInput.value);
    visibleItems = matches.slice();
    locList.innerHTML = "";

    matches.forEach((l, i) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.id = "loc-opt-" + i;
      const name = document.createElement("span");
      name.textContent = l.label;
      li.appendChild(name);
      if (l.median_pps) {
        const small = document.createElement("small");
        small.textContent = "~" + fmtRupees(l.median_pps) + "/sq ft";
        li.appendChild(small);
      }
      li.addEventListener("mousedown", (e) => { e.preventDefault(); chooseLocation(l); });
      locList.appendChild(li);
    });

    if (!matches.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No locality matches “" + locInput.value.trim() + "”";
      locList.appendChild(li);
    }

    const other = { value: options.fallback_location, label: "Other locality (not listed)", other: true };
    const li = document.createElement("li");
    li.className = "other";
    li.setAttribute("role", "option");
    li.id = "loc-opt-other";
    li.textContent = other.label;
    li.addEventListener("mousedown", (e) => { e.preventDefault(); chooseLocation(other); });
    locList.appendChild(li);
    visibleItems.push(other);

    activeIndex = -1;
    locList.hidden = false;
    locInput.setAttribute("aria-expanded", "true");
  }

  function closeList() {
    locList.hidden = true;
    locInput.setAttribute("aria-expanded", "false");
    locInput.removeAttribute("aria-activedescendant");
    activeIndex = -1;
  }

  function highlight(index) {
    const opts = locList.querySelectorAll('[role="option"]');
    opts.forEach((o) => o.setAttribute("aria-selected", "false"));
    if (index < 0 || index >= opts.length) return;
    activeIndex = index;
    const el = opts[index];
    el.setAttribute("aria-selected", "true");
    locInput.setAttribute("aria-activedescendant", el.id);
    el.scrollIntoView({ block: "nearest" });
  }

  function chooseLocation(loc) {
    selectedLocation = loc;
    locInput.value = loc.label;
    locClear.hidden = false;
    setError("field-location", "");
    closeList();
  }

  locInput.addEventListener("focus", openList);
  locInput.addEventListener("input", () => {
    selectedLocation = null;            // typing invalidates the earlier pick
    setError("field-location", "");
    locClear.hidden = !locInput.value;
    openList();
  });
  locInput.addEventListener("keydown", (e) => {
    const count = locList.querySelectorAll('[role="option"]').length;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (locList.hidden) openList();
      highlight(Math.min(activeIndex + 1, count - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(Math.max(activeIndex - 1, 0));
    } else if (e.key === "Enter") {
      if (!locList.hidden && activeIndex >= 0) {
        e.preventDefault();
        const pick = visibleItems[activeIndex];
        if (pick) chooseLocation(pick);
      }
    } else if (e.key === "Escape") {
      closeList();
    }
  });
  locInput.addEventListener("blur", () => {
    // Accept an exact typed match even if the user never clicked it.
    if (!selectedLocation && options) {
      const typed = locInput.value.trim().toLowerCase();
      const exact = options.locations.find((l) => l.label.toLowerCase() === typed);
      if (exact) chooseLocation(exact);
    }
    closeList();
    if (!selectedLocation && locInput.value.trim()) {
      setError("field-location", "Pick a locality from the list (or “Other locality”).");
    }
  });
  locClear.addEventListener("click", () => {
    selectedLocation = null;
    locInput.value = "";
    locClear.hidden = true;
    locInput.focus();
  });

  // ---------- Steppers ----------
  document.querySelectorAll(".stepper").forEach((st) => {
    const input = st.querySelector("input");
    const min = Number(st.dataset.min), max = Number(st.dataset.max);
    const [minus, plus] = st.querySelectorAll(".step-btn");

    const sync = () => {
      const v = Number(input.value);
      minus.disabled = !(v > min);
      plus.disabled = !(v < max);
    };
    st.addEventListener("click", (e) => {
      const b = e.target.closest(".step-btn");
      if (!b || b.disabled) return;
      const cur = Number(input.value);
      const base = Number.isFinite(cur) && input.value !== "" ? cur : min;
      input.value = Math.min(max, Math.max(min, base + Number(b.dataset.dir)));
      setError(fieldOf(input).id, "");
      sync();
      softChecks();
    });
    input.addEventListener("input", () => { sync(); softChecks(); });
    input.addEventListener("blur", () => validateOne(input.name));
    st._sync = sync;
    sync();
  });

  $("total_sqft").addEventListener("input", () => { setError("field-total_sqft", ""); softChecks(); });
  $("total_sqft").addEventListener("blur", () => validateOne("total_sqft"));

  // ---------- Validation ----------
  function readNumber(name) {
    const raw = $(name).value.trim();
    if (raw === "") return { empty: true };
    const n = Number(raw);
    return { value: n, valid: Number.isFinite(n) };
  }

  function numberError(name) {
    const lim = LIMITS[name];
    const r = readNumber(name);
    if (r.empty) return lim.label + " is required.";
    if (!r.valid) return "Enter a valid number.";
    if (name !== "total_sqft" && !Number.isInteger(r.value)) return lim.label + " must be a whole number.";
    if (r.value < lim.min || r.value > lim.max) {
      return lim.label + " must be between " + fmtInt.format(lim.min) + " and " + fmtInt.format(lim.max) + ".";
    }
    return "";
  }

  function validateOne(name) {
    setError("field-" + name, numberError(name));
  }

  function validateAll() {
    let firstBad = null;
    const mark = (fieldId, msg, focusEl) => {
      setError(fieldId, msg);
      if (msg && !firstBad) firstBad = focusEl;
    };

    mark("field-area_type", selectedAreaType() ? "" : "Choose an area type.",
         areaGroup.querySelector("input"));

    // If the user typed something exactly matching a locality, accept it.
    if (!selectedLocation && options) {
      const typed = locInput.value.trim().toLowerCase();
      const exact = typed && options.locations.find((l) => l.label.toLowerCase() === typed);
      if (exact) chooseLocation(exact);
    }
    mark("field-location",
         selectedLocation ? "" : (locInput.value.trim()
           ? "Pick a locality from the list (or “Other locality”)."
           : "Choose a location."),
         locInput);

    ["total_sqft", "bhk", "bath", "balcony"].forEach((n) => mark("field-" + n, numberError(n), $(n)));

    if (firstBad) firstBad.focus();
    return !firstBad;
  }

  // Non-blocking hints for combinations that look odd
  function softChecks() {
    const sqft = readNumber("total_sqft"), bhk = readNumber("bhk"), bath = readNumber("bath");
    const msgs = [];
    if (sqft.valid && bhk.valid && bhk.value > 0 && sqft.value / bhk.value < 300) {
      msgs.push(fmtInt.format(sqft.value) + " sq ft for " + bhk.value + " BHK is unusually compact; the estimate may be less reliable.");
    }
    if (bath.valid && bhk.valid && bath.value > bhk.value + 2) {
      msgs.push(bath.value + " bathrooms for " + bhk.value + " BHK is unusual; double-check the numbers.");
    }
    softWarn.textContent = msgs.join(" ");
    softWarn.hidden = msgs.length === 0;
  }

  // ---------- Price formatting ----------
  function splitPrice(lakh) {
    return lakh >= 100
      ? { num: lakh / 100, unit: "Crore" }
      : { num: lakh, unit: "Lakh" };
  }

  function animateNumber(el, to, ms = 900) {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) { el.textContent = to.toFixed(2); return; }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = (to * eased).toFixed(2);
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ---------- Submit ----------
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (btn.classList.contains("loading")) return;
    if (!validateAll()) return;

    const area = selectedAreaType();
    const payload = {
      area_type: area.value,
      location: selectedLocation.value,
      total_sqft: Number($("total_sqft").value),
      bath: Number($("bath").value),
      balcony: Number($("balcony").value),
      bhk: Number($("bhk").value),
    };
    lastPayloadMeta = { area, loc: selectedLocation, payload };

    setLoading(true);
    showState("loading");
    scrollToResultOnMobile();

    try {
      const [res] = await Promise.all([
        fetch("/predict", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        new Promise((r) => setTimeout(r, MIN_LOADING_MS)),
      ]);
      let data = null;
      try { data = await res.json(); } catch (_) { /* non-JSON error page */ }
      if (!res.ok) throw new Error((data && data.error) || "The server returned an error (" + res.status + ").");
      if (!data || typeof data.predicted_price !== "number") throw new Error("Unexpected response from the server.");
      renderResult(data.predicted_price, lastPayloadMeta);
      saveHistory(data.predicted_price, lastPayloadMeta);
    } catch (err) {
      const offline = err instanceof TypeError;
      $("error-text").textContent = offline
        ? "Can't reach the prediction server. Make sure Flask is running on http://127.0.0.1:5000."
        : err.message;
      showState("error");
    } finally {
      setLoading(false);
    }
  });

  function setLoading(on) {
    btn.classList.toggle("loading", on);
    btn.disabled = on;
    btn.querySelector(".btn-label").textContent = on ? "Predicting…" : "Predict Price";
  }

  function scrollToResultOnMobile() {
    if (window.matchMedia("(max-width: 980px)").matches) {
      resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  $("retry-btn").addEventListener("click", () => form.requestSubmit());

  // ---------- Render result ----------
  function renderResult(lakh, meta) {
    const { payload, area, loc } = meta;
    const { num, unit } = splitPrice(lakh);
    $("price-unit").textContent = unit;
    showState("result");
    animateNumber($("price-num"), num);

    const rupees = lakh * 100000;
    const pps = rupees / payload.total_sqft;
    $("price-sub").textContent = "≈ " + fmtRupees(rupees);

    const chips = $("chips");
    chips.innerHTML = "";
    const chip = (text, cls) => {
      const s = document.createElement("span");
      s.className = "chip" + (cls ? " " + cls : "");
      s.textContent = text;
      chips.appendChild(s);
    };
    chip(fmtRupees(pps) + " / sq ft", "teal");
    chip(payload.bhk + " BHK");
    chip(fmtInt.format(payload.total_sqft) + " sq ft");

    const summary = $("summary");
    summary.innerHTML = "";
    [
      ["Area type", area.label],
      ["Location", loc.label],
      ["Bathrooms", String(payload.bath)],
      ["Balconies", String(payload.balcony)],
    ].forEach(([k, v]) => {
      const d = document.createElement("div");
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = v;
      d.append(dt, dd);
      summary.appendChild(d);
    });

    renderContext(pps, loc);
  }

  function renderContext(pps, loc) {
    const ctx = $("context");
    if (!loc.median_pps) { ctx.hidden = true; return; }
    ctx.hidden = false;
    const med = loc.median_pps;
    const maxV = Math.max(pps, med) * 1.05;
    $("val-est").textContent = fmtRupees(pps) + "/sq ft";
    $("val-med").textContent = fmtRupees(med) + "/sq ft";
    const est = $("bar-est"), mb = $("bar-med");
    est.style.width = "0"; mb.style.width = "0";
    requestAnimationFrame(() => requestAnimationFrame(() => {
      est.style.width = (pps / maxV * 100).toFixed(1) + "%";
      mb.style.width = (med / maxV * 100).toFixed(1) + "%";
    }));
    const diff = (pps - med) / med * 100;
    const abs = Math.abs(diff);
    const dir = abs < 3 ? null : diff > 0 ? "above" : "below";
    $("context-note").textContent = (dir
      ? "About " + Math.round(abs) + "% " + dir + " the median asking price per sq ft in "
      : "In line with the median asking price per sq ft in ")
      + loc.label + " (" + loc.count + " listings in the dataset).";
  }

  // ---------- History ----------
  function loadHistory() {
    try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch (_) { return []; }
  }
  function storeHistory(list) {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch (_) { /* storage unavailable */ }
  }
  let historyMem = null;

  function saveHistory(lakh, meta) {
    const list = (historyMem || loadHistory());
    list.unshift({
      lakh,
      areaValue: meta.area.value, areaLabel: meta.area.label,
      locValue: meta.loc.value, locLabel: meta.loc.label, locOther: Boolean(meta.loc.other),
      sqft: meta.payload.total_sqft, bhk: meta.payload.bhk,
      bath: meta.payload.bath, balcony: meta.payload.balcony,
    });
    historyMem = list.slice(0, HISTORY_MAX);
    storeHistory(historyMem);
    renderHistory();
  }

  function renderHistory() {
    const list = historyMem || (historyMem = loadHistory());
    const card = $("history-card"), ul = $("history-list");
    card.hidden = list.length === 0;
    ul.innerHTML = "";
    list.forEach((h, i) => {
      const li = document.createElement("li");
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      li.setAttribute("aria-label", "Reload " + h.locLabel + " estimate");
      const main = document.createElement("div"); main.className = "h-main";
      const loc = document.createElement("div"); loc.className = "h-loc"; loc.textContent = h.locLabel;
      const meta = document.createElement("div"); meta.className = "h-meta";
      meta.textContent = h.bhk + " BHK · " + fmtInt.format(h.sqft) + " sq ft";
      main.append(loc, meta);
      const p = splitPrice(h.lakh);
      const price = document.createElement("div"); price.className = "h-price";
      price.textContent = "₹" + p.num.toFixed(2) + " " + (p.unit === "Crore" ? "Cr" : "L");
      li.append(main, price);
      const restore = () => restoreFromHistory(h);
      li.addEventListener("click", restore);
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); restore(); }
      });
      ul.appendChild(li);
    });
  }

  function restoreFromHistory(h) {
    const radio = [...form.querySelectorAll('input[name="area_type"]')].find((r) => r.value === h.areaValue);
    if (radio) radio.checked = true;
    const found = h.locOther ? null : options.locations.find((l) => l.value === h.locValue);
    selectedLocation = found || { value: options.fallback_location, label: "Other locality (not listed)", other: true };
    locInput.value = selectedLocation.label;
    locClear.hidden = false;
    $("total_sqft").value = h.sqft;
    ["bhk", "bath", "balcony"].forEach((n) => { $(n).value = h[n]; });
    document.querySelectorAll(".stepper").forEach((s) => s._sync());
    clearErrors();
    softChecks();
    window.scrollTo({ top: form.getBoundingClientRect().top + window.scrollY - 90, behavior: "smooth" });
  }

  $("history-clear").addEventListener("click", () => {
    historyMem = [];
    storeHistory([]);
    renderHistory();
  });

  // ---------- Reset ----------
  resetBtn.addEventListener("click", () => {
    form.reset();
    form.querySelectorAll('input[name="area_type"]').forEach((r) => { r.checked = false; });
    selectedLocation = null;
    locInput.value = "";
    locClear.hidden = true;
    $("bhk").value = 2; $("bath").value = 2; $("balcony").value = 1;
    $("total_sqft").value = "";
    document.querySelectorAll(".stepper").forEach((s) => s._sync());
    clearErrors();
    softWarn.hidden = true;
    showState("empty");
  });

  // Close dropdown when clicking elsewhere
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".combo")) closeList();
  });

  init();
})();
