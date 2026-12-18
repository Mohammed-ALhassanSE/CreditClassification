// ---------- setup ----------
let D;                 // all data from model_data.json
let mode = "approved"; // approved | rejected | custom
let decided = false;   // true after the user pressed Apply
const $ = (id) => document.getElementById(id);

const CHOICES = {
  person_home_ownership: { RENT: "Rent", OWN: "Own", MORTGAGE: "Mortgage", OTHER: "Other" },
  loan_intent: { EDUCATION: "Education", MEDICAL: "Medical", VENTURE: "Business venture",
                 PERSONAL: "Personal", DEBTCONSOLIDATION: "Debt consolidation", HOMEIMPROVEMENT: "Home improvement" },
  loan_grade: { A: "A", B: "B", C: "C", D: "D", E: "E", F: "F", G: "G" },
  cb_person_default_on_file: { N: "No", Y: "Yes" },
};

const FIELDS = [
  { id: "person_age", label: "Age", min: 18, max: 100, step: 1 },
  { id: "person_income", label: "Yearly income ($)", min: 1, step: 1 },
  { id: "person_home_ownership", label: "Home ownership" },
  { id: "person_emp_length", label: "Years employed", min: 0, max: 60, step: 1 },
  { id: "loan_intent", label: "Loan purpose" },
  { id: "loan_grade", label: "Loan grade" },
  { id: "loan_amnt", label: "Loan amount ($)", min: 1, step: 1 },
  { id: "loan_int_rate", label: "Interest rate (%)", min: 0, max: 100, step: 0.01 },
  { id: "cb_person_default_on_file", label: "Past default on file" },
  { id: "cb_person_cred_hist_length", label: "Credit history (years)", min: 0, step: 1 },
];

fetch("model_data.json")
  .then((r) => r.json())
  .then(init)
  .catch(() => {
    $("result").innerHTML = '<p class="error">Could not load model_data.json. Deploy the site, or run a local server (python -m http.server).</p>';
  });

function init(data) {
  D = data;
  $("demo-note").hidden = !D.demo;
  buildForm();

  for (const name of Object.keys(D.models)) {
    $("model").add(new Option(name, name));
  }
  $("model").value = D.best_model;

  $("modes").addEventListener("click", (e) => {
    if (e.target.dataset.mode) setMode(e.target.dataset.mode);
  });
  $("apply").addEventListener("click", apply);
  $("model").addEventListener("change", () => {
    drawImportance();
    if (decided) apply();
  });
  $("fields").addEventListener("input", updatePercent);

  setMode("approved");

  watchResults();
}

// draw all three charts together each time the second screen comes into view
function watchResults() {
  const draw = () => { drawModelChart(); drawImportance(); drawGradeChart(); };
  if (!("IntersectionObserver" in window)) return draw();
  let shown = false;
  const io = new IntersectionObserver((entries) => {
    const e = entries[0];
    const seen = e.intersectionRect.height / Math.min(e.boundingClientRect.height, window.innerHeight);
    if (seen >= 0.6 && !shown) { shown = true; draw(); }
    if (e.intersectionRatio === 0) shown = false;
  }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
  io.observe($("model-results"));
}

// ---------- form ----------
function buildForm() {
  let html = "";
  for (const f of FIELDS) {
    html += `<div class="field"><label for="${f.id}">${f.label}</label>`;
    if (CHOICES[f.id]) {
      html += `<select id="${f.id}">`;
      for (const [value, text] of Object.entries(CHOICES[f.id])) {
        html += `<option value="${value}">${text}</option>`;
      }
      html += "</select>";
    } else {
      const max = f.max !== undefined ? ` max="${f.max}"` : "";
      html += `<input type="number" id="${f.id}" min="${f.min}"${max} step="${f.step}">`;
    }
    html += "</div>";
  }
  html += '<div class="field"><label for="pct">Loan as % of income</label><input id="pct" readonly></div>';
  html += '<div class="field"><label for="model">Model</label><select id="model"></select></div>';
  $("fields").innerHTML = html;
}

function fillForm(a) {
  for (const f of FIELDS) $(f.id).value = a[f.id];
  updatePercent();
}

function updatePercent() {
  const income = parseFloat($("person_income").value);
  const amount = parseFloat($("loan_amnt").value);
  $("pct").value = income > 0 && amount > 0 ? ((amount / income) * 100).toFixed(1) + "%" : "";
}

function setMode(m) {
  mode = m;
  decided = false;
  for (const b of $("modes").children) b.classList.toggle("active", b.dataset.mode === m);
  if (m !== "custom") fillForm(D.examples[m]);
  for (const f of FIELDS) $(f.id).disabled = m !== "custom";
  $("result").className = "card result";
  $("result").innerHTML = headHTML() + '<p class="empty">Choose an applicant and a model, then press Apply for loan.</p>';
}

function readForm() {
  const a = {};
  const errors = [];
  for (const f of FIELDS) {
    const el = $(f.id);
    if (CHOICES[f.id]) { a[f.id] = el.value; continue; }
    const v = parseFloat(el.value);
    if (isNaN(v)) { errors.push(f.label + " is required."); continue; }
    if (v < f.min || (f.max !== undefined && v > f.max)) {
      const range = f.max !== undefined ? `between ${f.min} and ${f.max}` : `at least ${f.min}`;
      errors.push(`${f.label} must be ${range}.`);
    }
    a[f.id] = v;
  }
  return { a, errors };
}

// ---------- prediction (same steps as the notebook) ----------
function buildVector(a) {
  const L = D.limits;
  const num = {
    person_age: a.person_age,
    person_income: Math.min(Math.max(a.person_income, L.income_lower), L.income_upper), // cap income
    person_emp_length: a.person_emp_length,
    loan_grade: D.grade_map[a.loan_grade],                 // letter to number
    loan_amnt: a.loan_amnt,
    loan_int_rate: a.loan_int_rate,
    loan_percent_income: Math.round((a.loan_amnt / a.person_income) * 100) / 100,
    cb_person_default_on_file: a.cb_person_default_on_file === "Y" ? 1 : 0,
    cb_person_cred_hist_length: a.cb_person_cred_hist_length,
  };
  return D.columns.map((col, i) => {
    let v = 0;
    if (col in num) v = num[col];
    else if (col.startsWith("person_home_ownership_")) v = col === "person_home_ownership_" + a.person_home_ownership ? 1 : 0;
    else if (col.startsWith("loan_intent_")) v = col === "loan_intent_" + a.loan_intent ? 1 : 0;
    return (v - D.scaler.mean[i]) / D.scaler.scale[i];      // scale like the notebook
  });
}

function predict(model, x) {
  if (model.type === "linear") {
    let z = model.intercept;
    for (let i = 0; i < x.length; i++) z += model.coef[i] * x[i];
    return 1 / (1 + Math.exp(-z));
  }
  let total = 0;
  for (const t of model.trees) {
    let n = 0;
    while (t.left[n] !== -1) n = x[t.feature[n]] <= t.threshold[n] ? t.left[n] : t.right[n];
    total += t.prob[n];
  }
  return total / model.trees.length;
}

// ---------- result ----------
function headHTML() {
  return '<div class="head"><div class="title"><svg class="ico big" viewBox="0 0 24 24"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/></svg><h2>Decision</h2></div></div>';
}

function apply() {
  const { a, errors } = readForm();
  $("result").className = "card result";
  if (errors.length) {
    $("result").innerHTML = headHTML() + '<p class="error">Please fix these fields:</p><ul class="error-list">' +
      errors.map((e) => `<li>${e}</li>`).join("") + "</ul>";
    return;
  }
  $("result").innerHTML = headHTML() + '<p class="empty">Reviewing application...</p>';
  setTimeout(() => showResult(a), 400);
}

function showResult(a) {
  decided = true;
  const name = $("model").value;
  const risk = predict(D.models[name], buildVector(a));
  const approved = risk < 0.5;
  const cls = approved ? "approved" : "rejected";
  const pct = Math.round(risk * 100);
  const symbol = approved
    ? '<path class="mark" pathLength="1" d="M38 62 L54 78 L84 44"/>'
    : '<path class="mark" pathLength="1" d="M42 42 L78 78 M78 42 L42 78"/>';
  $("result").className = "card result " + cls;
  $("result").innerHTML = headHTML() + `
    <div class="verdict">
      <svg class="badge" viewBox="0 0 120 120">
        <circle class="ring-bg" cx="60" cy="60" r="52"/>
        <circle class="ring" pathLength="1" cx="60" cy="60" r="52"/>
        ${symbol}
      </svg>
      <p class="decision">${approved ? "Loan Approved" : "Loan Rejected"}</p>
      <p class="sub">${approved ? "Based on the selected model, this applicant is likely to be approved."
                                : "Based on the selected model, this applicant is likely to default."}</p>
      <div class="score-block">
        <p class="score">Default risk score: <strong>${pct}%</strong></p>
        <div class="meter"><div class="fill" style="width:${pct}%"></div><div class="mark50"></div></div>
        <div class="meter-labels"><span>0%</span><span>Rejected at 50% or more</span><span>100%</span></div>
      </div>
      <p class="model-note">Model used: ${name}</p>
    </div>`;
}

// ---------- charts ----------
const COLORS = ["#0b2f6e", "#3b73dc", "#7fb0f5"];

function barChart(series, groups, max, fmt, W, H) {
  const left = 36, bottom = 26, top = 16;
  const plotH = H - bottom - top, gw = (W - left) / groups.length;
  const bw = series.length === 1 ? Math.min(70, gw * 0.5) : Math.min(34, (gw - 16) / series.length);
  const showValues = !(series.length > 1 && W < 420);
  let s = `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img">`;
  for (const f of [0, 0.5, 1]) {
    const y = top + plotH * (1 - f);
    s += `<line x1="${left}" x2="${W}" y1="${y}" y2="${y}" stroke="#e2e9f5"/>`;
    s += `<text x="${left - 6}" y="${y + 4}" font-size="11" text-anchor="end">${Math.round(f * max * 100)}%</text>`;
  }
  groups.forEach((g, gi) => {
    const x0 = left + gi * gw + (gw - bw * series.length) / 2;
    g.values.forEach((v, si) => {
      const h = plotH * (v / max), x = x0 + si * bw, y = top + plotH - h;
      const delay = (gi * series.length + si) * 0.06;
      s += `<rect class="b" x="${x}" y="${y}" width="${bw - 2}" height="${h}" rx="3" fill="${COLORS[si % 3]}" style="animation-delay:${delay}s"><title>${series[si]}: ${fmt(v)}</title></rect>`;
      if (showValues) s += `<text class="v" x="${x + (bw - 2) / 2}" y="${y - 5}" font-size="10" text-anchor="middle" style="animation-delay:${delay + 0.5}s">${fmt(v)}</text>`;
    });
    s += `<text x="${left + gi * gw + gw / 2}" y="${H - 8}" font-size="12" text-anchor="middle">${g.label}</text>`;
  });
  return s + "</svg>";
}

function chartWidth(id) {
  return Math.max(300, $(id).clientWidth);
}

function drawModelChart() {
  const names = Object.keys(D.results);
  const metrics = Object.keys(D.results[names[0]]);
  const groups = metrics.map((m) => ({ label: m, values: names.map((n) => D.results[n][m]) }));
  const legend = names.map((n, i) => `<span style="--c:${COLORS[i % 3]}">${n}</span>`).join("");
  $("chart-models").innerHTML = `<div class="legend">${legend}</div>` +
    barChart(names, groups, 1, (v) => Math.round(v * 100) + "%", chartWidth("chart-models"), window.innerHeight < 720 ? 175 : 215);
}

function drawGradeChart() {
  const grades = Object.keys(D.grade_rate).sort();
  const groups = grades.map((g) => ({ label: g, values: [D.grade_rate[g]] }));
  $("chart-grade").innerHTML = barChart(["Default rate"], groups, 1, (v) => Math.round(v * 100) + "%", chartWidth("chart-grade"), window.innerHeight < 720 ? 135 : 165);
}

function prettyName(col) {
  if (col.startsWith("person_home_ownership_")) return "Home: " + col.split("_").pop().toLowerCase();
  if (col.startsWith("loan_intent_")) return "Purpose: " + col.replace("loan_intent_", "").toLowerCase();
  const names = {
    person_age: "Age", person_income: "Income", person_emp_length: "Years employed",
    loan_grade: "Loan grade", loan_amnt: "Loan amount", loan_int_rate: "Interest rate",
    loan_percent_income: "Loan % of income", cb_person_default_on_file: "Past default",
    cb_person_cred_hist_length: "Credit history",
  };
  return names[col] || col;
}

function drawImportance() {
  const name = $("model").value;
  $("imp-hint").textContent = "Top features for " + name + ".";
  const top = Object.entries(D.importance[name]).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const max = top[0][1];
  $("chart-importance").innerHTML = top.map(([col, v], i) =>
    `<div class="hbar"><span>${prettyName(col)}</span>` +
    `<div class="track"><div class="bar" style="width:${(v / max) * 100}%;animation-delay:${i * 0.06}s"></div></div>` +
    `<span class="val">${Math.round(v * 100)}%</span></div>`).join("");
}