const data = window.SITE_DATA;
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => document.querySelectorAll(selector);
const percent = (share) => `${Math.round(share * 100)}%`;
const count = (n) => Math.round(n).toLocaleString("en-US");

/* ---------- headline numbers ---------- */

const totals = { ...data.totals, matched: data.matched.treated };

$$("[data-stat='wffShare']").forEach((el) => (el.textContent = percent(totals.wff_charged_all / totals.cases)));
$$("[data-stat='cases']").forEach((el) => (el.textContent = count(totals.cases)));

$$("[data-funnel]").forEach((el) => {
  const value = totals[el.dataset.funnel];
  const share = value / totals.cases;
  // leave room for the number beside the longest bar
  el.parentElement.innerHTML = `<i style="width:${share * 70}%"></i><b>${count(value)}</b>`;
});

/* ---------- waffle: what happens to the charge ---------- */

const FATES = [
  ["retained", "Convicted of felony firearm"],
  ["dropped", "Dropped or dismissed"],
  ["acquitted", "Acquitted"],
  ["other", "Other or undecided"],
];

function renderWaffle() {
  const total = Object.values(data.fate).reduce((a, b) => a + b, 0);
  // largest-remainder rounding, so the squares always add to 100
  const exact = FATES.map(([key]) => ((data.fate[key] || 0) / total) * 100);
  const squares = exact.map(Math.floor);
  exact
    .map((value, i) => [value - squares[i], i])
    .sort((a, b) => b[0] - a[0])
    .slice(0, 100 - squares.reduce((a, b) => a + b, 0))
    .forEach(([, i]) => squares[i]++);

  const waffle = $("#waffle");
  waffle.innerHTML = FATES.map(([key], i) => `<i class="fate-${key}"></i>`.repeat(squares[i])).join("");
  waffle.setAttribute("aria-label", FATES.map(([, label], i) => `${label}: ${squares[i]} in 100`).join(". "));

  $("#waffle-legend").innerHTML = FATES.map(
    ([key, label], i) =>
      `<li><button type="button" data-fate="${key}"><span class="swatch fate-${key}"></span><strong>${squares[i]}%</strong>${label}</button></li>`
  ).join("");
  $("#waffle-note").textContent =
    `Counted per case: ${count(total)} finished cases with the charge. "Convicted" means at least one felony firearm count ended in a conviction.`;

  const highlight = (key) => {
    waffle.classList.toggle("focus", Boolean(key));
    waffle.querySelectorAll("i").forEach((s) => s.classList.toggle("lit", s.classList.contains(`fate-${key}`)));
  };
  $$("[data-fate]").forEach((button) => {
    ["mouseenter", "focus"].forEach((type) => button.addEventListener(type, () => highlight(button.dataset.fate)));
    ["mouseleave", "blur"].forEach((type) => button.addEventListener(type, () => highlight()));
  });
}

/* ---------- top 20 charges ---------- */

const PLAIN_NAMES = {
  "750/227": "Carrying a concealed weapon",
  "750/227B-A": "Felony firearm",
  "750/82": "Assault with a dangerous weapon",
  "750/224F": "Gun possession by a person with a felony",
  "750/84": "Assault with intent to do great bodily harm",
  "750/81D1": "Assaulting or resisting a police officer",
  "750/812": "Domestic violence",
  "333/74032A5": "Drug possession, under 25 grams",
  "750/224F6": "Ammunition possession by a person with a felony",
  "750/83": "Assault with intent to murder",
  "257/6251-A": "Operating while intoxicated",
  "750/5357": "Receiving a stolen motor vehicle",
  "780/12": "Fugitive from justice",
  "257/9041B": "Driving on a suspended license",
  "333/74012A4": "Drug delivery or manufacture, under 50 grams",
  "750232A": "Buying a pistol without a permit",
  "257/602A3-A": "Fleeing police, third degree",
  "257/6256D": "Drunk driving, third offense",
  "750/529": "Armed robbery",
  "750/81": "Assault or assault and battery",
};
const OUTCOMES = ["Convicted", "Dismissed in a plea reduction", "Dismissed", "Acquitted", "Other"];

function renderCharges(sort) {
  const rows = [...data.top].sort((a, b) =>
    sort === "convicted" ? b.shares[0] - a.shares[0] : b.cases - a.cases
  );
  $("#charges").innerHTML = rows
    .map((charge) => {
      const name = PLAIN_NAMES[charge.statute] || charge.name;
      const head = `${name} (${charge.statute})\n${count(charge.cases)} cases`;
      const segments = charge.shares
        .map((share, i) =>
          share > 0
            ? `<span class="o${i}" style="width:${share * 100}%" data-tip="${head}\n${OUTCOMES[i]}: ${percent(share)}"></span>`
            : ""
        )
        .join("");
      const summary = OUTCOMES.map((label, i) => `${label} ${percent(charge.shares[i])}`).join(", ");
      return `<div class="charge${charge.statute === "750/227B-A" ? " is-ff" : ""}">
        <div class="charge-name">${name}</div>
        <div class="stack" role="img" tabindex="0" aria-label="${name}: ${summary}" data-tip="${head}\n${summary.replaceAll(", ", "\n")}">${segments}</div>
        <div class="charge-rate">${percent(charge.shares[0])}</div>
      </div>`;
    })
    .join("");
}

/* ---------- guilty pleas by number of charges ---------- */

const PLEA_KINDS = [
  ["Pled as charged", "o0", "Pled as charged"],
  ["Pled down", "o1", "Pled down"],
  ["Pled (no detail)", "o2", "Pled, no detail recorded"],
];

function renderPleas() {
  $("#plea-legend").innerHTML = PLEA_KINDS.map(([, cls, label]) => `<li><span class="swatch ${cls}"></span>${label}</li>`).join("");
  const label = (row) => (row.bin === 5 ? "5 or more" : String(row.bin));
  const total = (row) => PLEA_KINDS.reduce((sum, [key]) => sum + row[key], 0) / row.n;
  const SCALE = 360; // pixels for 100%

  const columns = $("#plea-columns");
  columns.innerHTML = data.pleas
    .map((row) => {
      const parts = PLEA_KINDS.map(([key, cls, name]) => {
        const share = row[key] / row.n;
        return share
          ? `<span class="${cls}" style="height:${share * SCALE}px" data-tip="Charges filed: ${label(row)}\n${name}: ${percent(share)} (${count(row[key])} cases)"></span>`
          : "";
      }).join("");
      return `<div class="column" role="img" aria-label="${label(row)} charges: ${percent(total(row))} pled guilty">
        <div class="column-total">${percent(total(row))}</div><div class="column-stack">${parts}</div></div>`;
    })
    .join("");
  // keep the tallest column inside the shorter mobile chart
  const fit = () => {
    const room = columns.querySelector(".column").clientHeight - 48;
    columns.querySelectorAll(".column-stack span").forEach((span) => {
      span.dataset.base ??= parseFloat(span.style.height);
      span.style.height = `${span.dataset.base * Math.min(1, room / (0.8 * SCALE))}px`;
    });
  };
  fit();
  window.addEventListener("resize", fit);

  columns.insertAdjacentHTML(
    "afterend",
    `<div class="column-labels">${data.pleas
      .map((row) => `<div><b>${label(row)}</b><span>${row.bin === 1 ? "charge" : "charges"}</span><span>${count(row.n)} cases</span></div>`)
      .join("")}</div>`
  );

  $("#plea-table").innerHTML = table(
    ["Charges filed", "Cases", ...PLEA_KINDS.map(([, , name]) => name), "Any guilty plea"],
    data.pleas.map((row) => [label(row), count(row.n), ...PLEA_KINDS.map(([key]) => percent(row[key] / row.n)), percent(total(row))])
  );
}

/* ---------- dumbbell charts ---------- */

function table(headers, rows) {
  const cells = (tag, values) => values.map((v) => `<${tag}${tag === "th" ? ' scope="col"' : ""}>${v}</${tag}>`).join("");
  return `<table><thead><tr>${cells("th", headers)}</tr></thead><tbody>${rows
    .map((row) => `<tr>${cells("td", row)}</tr>`)
    .join("")}</tbody></table>`;
}

/* Rows stay in the page between redraws, so the dots slide to their new places. */
function renderDumbbells(container, rows, scale) {
  const el = $(container);
  if (el.dataset.keys !== rows.map((r) => r.key).join()) {
    el.dataset.keys = rows.map((r) => r.key).join();
    el.innerHTML =
      `<div class="row axis" aria-hidden="true"><div></div><div class="track"></div><div class="gap">Gap</div></div>` +
      rows
        .map(
          (r) => `<div class="row" data-key="${r.key}">
            <div class="row-label"></div>
            <div class="track"><span class="link"></span><span class="dot other" tabindex="0"></span><span class="dot ff" tabindex="0"></span></div>
            <div class="gap"></div></div>`
        )
        .join("");
  }

  const at = (value) => `${scale.position(value) * 100}%`;
  const lines = scale.ticks.map((t) => `<i class="grid-line" style="left:${at(t)}"></i>`).join("");
  el.querySelector(".axis .track").innerHTML = scale.ticks
    .map((t) => `<span style="left:${at(t)}">${scale.format(t)}</span>`)
    .join("");

  rows.forEach((r) => {
    const row = el.querySelector(`[data-key="${r.key}"]`);
    row.classList.toggle("thin", r.thin);
    row.classList.toggle("summary", Boolean(r.summary));
    row.querySelector(".row-label").innerHTML = `${r.label}<small>${r.sub}</small>`;

    const track = row.querySelector(".track");
    track.querySelectorAll(".grid-line").forEach((line) => line.remove());
    track.insertAdjacentHTML("afterbegin", lines);

    const link = track.querySelector(".link");
    link.style.left = at(Math.min(r.ff, r.other));
    link.style.width = `${Math.abs(scale.position(r.ff) - scale.position(r.other)) * 100}%`;

    [["ff", r.ff, "Felony firearm"], ["other", r.other, r.otherName]].forEach(([cls, value, name]) => {
      const dot = track.querySelector(`.dot.${cls}`);
      dot.style.left = at(value);
      dot.dataset.tip = `${r.label}\n${name}: ${scale.format(value)}`;
      dot.setAttribute("aria-label", `${r.label}, ${name}: ${scale.format(value)}`);
    });

    const gap = row.querySelector(".gap");
    gap.classList.toggle("sig", r.significant);
    gap.innerHTML = `${r.gap}<small>${r.significant ? "significant" : "not clear"}</small>`;
  });
}

const shareScale = (max) => ({
  position: (v) => v / max,
  ticks: Array.from({ length: Math.floor(max / 0.2) + 1 }, (_, i) => i * 0.2),
  format: percent,
});

// Log scale from 10 to 10,000 days; zero sits at the left edge.
const dayScale = {
  position: (v) => (v <= 0 ? 0 : Math.max(0.02, Math.log10(v / 5) / Math.log10(10000 / 5))),
  ticks: [10, 100, 1000, 10000],
  format: (v) => `${count(v)} days`,
};
const dayAxis = { ...dayScale };

const signed = (n, unit) => {
  const size = Math.round(Math.abs(n));
  const sign = size === 0 ? "" : n < 0 ? "−" : "+";
  return `${sign}${count(size)} ${unit}${size === 1 ? "" : "s"}`;
};
const className = (cls) => (cls === "All" ? "All cases" : `Class ${cls}`);

function renderDeals(view) {
  const multi = view === "multi";
  const byClass = multi ? data.deals_multi : data.deals_by_class;

  const overall = multi
    ? data.deals_multi_overall
    : { cls: "All", ...data.deals_overall };

  const rows = [overall, ...byClass].map((r) => {
    const ff = r.ff.hits / r.ff.n;
    const other = r.none.hits / r.none.n;
    return {
      key: r.cls,
      label: className(r.cls),
      sub: `${count(r.ff.n)}<span class="long"> with charge</span>`,
      summary: r.cls === "All",
      thin: r.ff.n < 30,
      ff,
      other,
      otherName: "No felony firearm",
      significant: r.significant,
      gap: signed(Math.round((ff - other) * 100), "pt"),
    };
  });

  renderDumbbells("#deals", rows, shareScale(0.8));

  const [all] = rows;
  $("#deals-takeaway").textContent = multi
    ? `Compared with other cases that also have two or more charges, the gap all but disappears: ${percent(all.ff)} with felony firearm, ${percent(all.other)} without.`
    : `Across all finished cases, ${percent(all.ff)} of felony firearm cases had a charge dropped in a plea deal, against ${percent(all.other)} of other cases.`;

  $("#deals-table").innerHTML = table(
    ["Cases", "With felony firearm", "Without", "Gap"],
    rows.map((r) => [r.label, percent(r.ff), percent(r.other), r.gap])
  );
}

function renderConfinement(measure) {
  const days = measure === "confinement_days";
  const classes = ["M1", "M2", "A", "B", "C", "D", "E", "F", "G"];
  const rows = data.matched.rows
    .filter((r) => r.outcome === measure && classes.includes(r.group))
    .map((r) => ({
      key: r.group,
      label: className(r.group),
      sub: `${count(r.n_treated)}<span class="long"> pairs</span>`,
      pairs: r.n_treated,
      thin: r.n_treated < 30,
      ff: r.treated_mean,
      other: r.control_mean,
      otherName: "Matched cases",
      significant: r.significant,
      gap: days ? signed(r.adjusted, "day") : signed(r.adjusted * 100, "pt"),
    }));

  renderDumbbells("#confinement-chart", rows, days ? dayAxis : shareScale(1));

  const value = days ? dayScale.format : percent;
  $("#confinement-table").innerHTML = table(
    ["Most serious charge", "Pairs", "With felony firearm", "Matched cases", "Adjusted gap"],
    rows.map((r) => [r.label, count(r.pairs), value(r.ff), value(r.other), r.gap])
  );
}

/* ---------- controls, tooltip, navigation ---------- */

function toggle(attribute, render) {
  const buttons = $$(`[data-${attribute}]`);
  buttons.forEach((button) =>
    button.addEventListener("click", () => {
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b === button)));
      render(button.dataset[attribute]);
    })
  );
}

const tooltip = $("#tooltip");

function showTip(event) {
  const target = event.target.closest?.("[data-tip]");
  if (!target) {
    tooltip.hidden = true;
    return;
  }
  tooltip.textContent = target.dataset.tip;
  tooltip.hidden = false;
  const box = target.getBoundingClientRect();
  const x = event.clientX ?? box.left + box.width / 2;
  const y = event.clientY ?? box.top;
  const left = Math.min(x + 14, window.innerWidth - tooltip.offsetWidth - 8);
  const top = y - tooltip.offsetHeight - 12;
  tooltip.style.left = `${Math.max(8, left)}px`;
  tooltip.style.top = `${top > 8 ? top : y + 18}px`;
}

document.addEventListener("pointermove", showTip);
document.addEventListener("focusin", showTip);
document.addEventListener("focusout", () => (tooltip.hidden = true));
window.addEventListener("scroll", () => (tooltip.hidden = true), { passive: true });

const nav = $("#nav");
const paintNav = () => nav.classList.toggle("solid", window.scrollY > 40);
window.addEventListener("scroll", paintNav, { passive: true });
paintNav();

$("#outcome-legend").innerHTML = OUTCOMES.map((label, i) => `<li><span class="swatch o${i}"></span>${label}</li>`).join("");
renderWaffle();
renderCharges("cases");
renderPleas();
renderDeals("all");
renderConfinement("any_confinement");
toggle("sort", renderCharges);
toggle("deals", renderDeals);
toggle("measure", renderConfinement);
