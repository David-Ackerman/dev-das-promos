/**
 * The dashboard's CSS and its small script, inlined with a nonce. The series colours were checked for
 * colour-blind separation in this order, on both backgrounds: change them as a set.
 */
export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: #f6f7f9; --card: #fff; --fg: #14171a; --muted: #5b6672; --line: #e3e7ec; --axis: #aab3bd;
  --accent: #c2410c; --on-accent: #fff; --good: #006300; --bad: #b42323; --warn: #fab219; --critical: #d03b3b; --track: #dce8f7;
  --edge: #00173d; --shade: #00173d; --navy: #00173d; --c1: #c9f3fc; --c2: #ffe0b0; --c3: #dfe6f5; --c4: #ffc879;
  --s1: #2a78d6; --s2: #1baf7a; --s3: #6250d6; --s4: #eda100; --s5: #e87ba4; --s6: #eb6834;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e1013; --card: #171a1f; --fg: #e9edf1; --muted: #98a2ad; --line: #262b33; --axis: #4a525d;
    --accent: #ff7a33; --on-accent: #111; --good: #51cf66; --bad: #ff8080; --track: #1c2b3e;
    --edge: #55688c; --shade: #050a14; --c1: #0d3c4b; --c2: #4a3310; --c3: #1d2a45; --c4: #5c3b05;
    --s1: #3987e5; --s2: #199e70; --s3: #9085e9; --s4: #c98500; --s5: #d55181; --s6: #d95926;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
a { color: inherit; }
button, input { font: inherit; color: inherit; }
button { cursor: pointer; padding: 7px 12px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
input { min-width: 0; padding: 6px 8px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
[hidden] { display: none !important; }
:focus-visible { outline: 2px solid var(--s1); outline-offset: 2px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.muted { color: var(--muted); }

.topbar { background: var(--navy); color: #fff; border-bottom: 4px solid #ffa31a; }
.topbar .inner { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 14px; max-width: 1200px; margin: 0 auto; padding: 12px 16px 0; }
.brand { margin: 0; font-size: 20px; font-weight: 800; }
.brand span { color: #ffa31a; }
.login h1 span { color: var(--accent); }
.stamp { flex: 1; margin: 0; color: #b9c9e6; font-size: 12.5px; }
.topbar button { background: transparent; color: #fff; border-color: #b9c9e6; box-shadow: none; }
.topbar button.primary { background: #ffa31a; color: var(--navy); border-color: #ffa31a; }
.topbar .pill { background: #fff; color: var(--navy); border-width: 2px; }
.topbar :focus-visible { outline-color: #19d3f5; }
.tabs { display: flex; flex-basis: 100%; gap: 4px; overflow-x: auto; min-width: 0; }
.tabs a { display: flex; align-items: center; padding: 9px 16px; color: #b9c9e6; font-weight: 600; text-decoration: none; border-radius: 10px 10px 0 0; white-space: nowrap; }
.tabs a[aria-current] { background: #ffa31a; color: var(--navy); font-weight: 800; }

main { max-width: 1200px; margin: 0 auto; padding: 16px 16px 48px; }
.filters { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 16px; margin-bottom: 16px; }
.presets { display: flex; flex-wrap: wrap; gap: 4px; }
.presets a { padding: 7px 12px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; text-decoration: none; white-space: nowrap; }
.presets a[aria-current], .custom.on button { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 700; }
.custom { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.range { margin: 0; color: var(--muted); }
.alert { margin: 0 0 12px; padding: 8px 12px; border: 1px solid var(--critical); border-radius: 8px; }

.layout { display: grid; gap: 20px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.kpis { display: grid; gap: 16px; grid-template-columns: repeat(5, minmax(0, 1fr)); margin-bottom: 20px; }
.kpis.four { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.kpis.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.card { min-width: 0; padding: 18px 20px; background: var(--card); border: 2.5px solid var(--edge); border-radius: 14px; box-shadow: 5px 5px 0 var(--shade); }
.card.wide { grid-column: 1 / -1; }
.card h2 { margin: 0; font-size: 15px; }
.note { margin: 2px 0 0; color: var(--muted); font-size: 12.5px; }
.empty { color: var(--muted); }
.kpi p { margin: 0; }
.kpi .label { color: var(--muted); }
.kpi .figure { font-size: 28px; font-weight: 650; line-height: 1.3; white-space: nowrap; }
.kpi .sub, .kpi .delta { color: var(--muted); font-size: 12.5px; }
.delta b { font-weight: 650; white-space: nowrap; }
.delta b.good { color: var(--good); }
.delta b.bad { color: var(--bad); }

.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 8px 0 0; padding: 0; list-style: none; color: var(--muted); font-size: 12.5px; }
.legend li { display: flex; align-items: center; gap: 5px; }
.key { width: 10px; height: 10px; }
.plot { position: relative; margin: 16px 8px 0 48px; }
.plot > svg { display: block; overflow: visible; touch-action: pan-y; }
.plot > svg:focus { outline: none; }
.plot > svg:focus-visible { outline: 1px solid var(--axis); outline-offset: 4px; }
.stretch { overflow: visible; }
.tick { fill: var(--muted); opacity: .85; font-size: 11px; font-variant-numeric: tabular-nums; }
.gridline { stroke: var(--line); stroke-opacity: .6; }
.baseline { stroke: var(--line); }
.cross { stroke: var(--axis); }
.cross { pointer-events: none; }
.line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.wash { opacity: .07; }
.dot { stroke: var(--card); stroke-width: 2; }
.f1 { fill: var(--s1); } .f2 { fill: var(--s2); } .f3 { fill: var(--s3); } .f4 { fill: var(--s4); } .f5 { fill: var(--s5); } .f6 { fill: var(--s6); }
.l1 { stroke: var(--s1); } .l2 { stroke: var(--s2); } .l3 { stroke: var(--s3); } .l4 { stroke: var(--s4); } .l5 { stroke: var(--s5); } .l6 { stroke: var(--s6); }
.nodata { position: absolute; inset: 88px 0 auto; margin: 0; text-align: center; color: var(--muted); pointer-events: none; }
.tip { position: fixed; z-index: 10; top: 0; left: 0; min-width: 130px; max-width: calc(100vw - 16px); padding: 8px 10px; background: var(--card); border: 1px solid var(--axis); border-radius: 8px; pointer-events: none; font-size: 12.5px; }
.tip p { display: flex; align-items: center; gap: 7px; margin: 2px 0 0; color: var(--muted); }
.tip p:first-child { margin: 0; }
.tip b { color: var(--fg); }
.tip svg { width: 12px; height: 3px; flex: none; }

.bars { margin: 12px 0 0; padding: 0; list-style: none; }
.bars li { display: grid; grid-template-columns: minmax(0, 150px) minmax(0, 1fr) 80px; align-items: center; gap: 10px; min-height: 28px; }
.bars .name { overflow-wrap: anywhere; }
.bars .value { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bars small { color: var(--muted); }
.bar { width: 100%; height: 8px; border-radius: 4px; background: color-mix(in srgb, var(--line) 55%, transparent); }
.won .name { font-weight: 650; }
.spark .line { stroke-width: 1.5; }

details { margin-top: 8px; }
summary { cursor: pointer; color: var(--muted); font-size: 12.5px; }
.scroll { position: relative; overflow-x: auto; margin-top: 8px; }
.chart details .scroll { max-height: 280px; overflow-y: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 7px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; }
th { color: var(--muted); font-size: 12.5px; font-weight: 600; white-space: nowrap; }
td { white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
.n { text-align: right; font-variant-numeric: tabular-nums; }
.product { display: block; min-width: 220px; max-width: 380px; white-space: normal; }
.product small, .was { color: var(--muted); font-size: 12px; }
.was { display: block; text-decoration: line-through; }
.product .tag { display: inline-block; padding: 0 6px; border: 1px solid var(--line); border-radius: 999px; }
code { font-size: 12.5px; }
.copy { margin-left: 6px; padding: 1px 7px; font-size: 12px; }
.spark { display: block; width: 100px; height: 24px; }
.budget { margin-top: 14px; }
.budget p { margin: 0; }
.meter { display: block; width: 100%; height: 10px; margin: 6px 0 4px; }
.meter .track { fill: var(--track); }
.meter .fill { fill: var(--s1); }
.meter .fill.warn { fill: var(--warn); }
.meter .fill.over { fill: var(--critical); }

.hint { margin: 0 0 12px; color: var(--muted); }
.section { margin: 20px 0 12px; font-size: 17px; }
.card h3 { margin: 14px 0 0; font-size: 13.5px; }
.pill { display: inline-block; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.pill.good { border-color: var(--good); }
.pill.warn { border-color: var(--warn); }
.pill.bad { border-color: var(--critical); }
.winner { margin: 10px 0 0; }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin: 12px 0 0; }
.facts div { padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; }
.facts dt { color: var(--muted); font-size: 12px; }
.facts dd { margin: 0; font-size: 20px; font-weight: 650; }
.errors { margin: 6px 0 0; padding-left: 18px; overflow-wrap: anywhere; }
.wrap { display: block; min-width: 180px; max-width: 420px; white-space: normal; overflow-wrap: anywhere; }
.delta { margin: 0; }

.reports { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-bottom: 14px; }
.reports a { padding: 4px 0; color: var(--muted); font-weight: 600; text-decoration: none; border-bottom: 3px solid transparent; }
.reports a[aria-current] { color: var(--fg); border-bottom-color: #ffa31a; }
.flash { margin: 0 0 16px; padding: 10px 14px; background: var(--c1); border: 2.5px solid var(--edge); border-radius: 12px; font-weight: 600; overflow-wrap: anywhere; }
.status { margin: 0 0 20px; padding: 14px 18px; border: 2.5px solid var(--edge); border-radius: 14px; box-shadow: 5px 5px 0 var(--shade); background: var(--card); border-left-width: 14px; }
.status h2 { margin: 0; font-size: 18px; }
.status p { margin: 2px 0 0; }
.status ul { margin: 6px 0 0; padding-left: 18px; overflow-wrap: anywhere; }
.status.good { border-left-color: #1baf7a; } .status.warn { border-left-color: var(--warn); } .status.bad { border-left-color: var(--critical); }
.kpi.c1 { background: var(--c1); } .kpi.c2 { background: var(--c2); } .kpi.c3 { background: var(--c3); } .kpi.c4 { background: var(--c4); }
.kpi.c1 p, .kpi.c2 p, .kpi.c3 p, .kpi.c4 p { color: var(--fg); }
.kpis.four .figure { font-weight: 800; }
.stack { display: grid; gap: 20px; align-content: start; min-width: 0; }
.acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.acts.big { gap: 8px; margin-top: 12px; }
.fields .acts.big { margin-top: 0; }
button { border: 2px solid var(--edge); font-weight: 600; }
button.small { padding: 3px 9px; font-size: 12.5px; }
.posts, .stores { margin: 10px 0 0; padding: 0; list-style: none; }
.posts { display: grid; gap: 14px; }
.posts.two { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 24px; }
.posts li { display: flex; gap: 12px; min-width: 0; }
.posts p, .stores p { margin: 0; }
.what { flex: 1; min-width: 0; }
.what .acts { margin-top: 6px; }
.title { font-weight: 600; overflow-wrap: anywhere; }
.meta { color: var(--muted); font-size: 12.5px; overflow-wrap: anywhere; }
.meta b { color: var(--fg); }
.when { padding: 0 6px; background: var(--c4); color: var(--fg); border-radius: 6px; font-weight: 700; white-space: nowrap; }
.off { color: var(--good); font-weight: 700; }
.thumb { flex: none; width: 64px; height: 64px; object-fit: contain; background: #fff; border: 2px solid var(--edge); border-radius: 10px; }
.stores li { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line); }
.stores li:last-child { border-bottom: 0; }
.stores li > div { flex: 1; min-width: 0; }
.stores .figure { font-size: 20px; font-weight: 800; }
.stores .dot { flex: none; width: 12px; height: 12px; border: 2px solid var(--edge); border-radius: 50%; background: transparent; }
.stores .dot.good { background: #1baf7a; } .stores .dot.warn { background: var(--warn); } .stores .dot.bad { background: var(--critical); }
.move { margin: 0; }
.move form { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.fields { display: grid; gap: 12px; margin-top: 12px; }
.fields label { display: grid; gap: 4px; font-weight: 600; }
.fields .check { display: flex; align-items: center; gap: 8px; }
.fields .check input { width: 18px; height: 18px; accent-color: var(--accent); }
.fields .unit { display: flex; align-items: center; gap: 6px; font-weight: 400; }
.fields .unit input { width: 88px; }
.fields .primary { justify-self: start; }
.fields .note { margin: 0; }
.pair { display: flex; flex-wrap: wrap; gap: 12px 24px; }
.steps { margin: 0; padding-left: 20px; }
textarea { width: 100%; padding: 8px; font: inherit; color: inherit; background: var(--card); border: 1px solid var(--axis); border-radius: 8px; resize: vertical; }

.login { display: grid; place-items: center; min-height: 85vh; }
.login .card { display: grid; gap: 12px; width: 100%; max-width: 360px; padding: 24px; }
.login h1 { margin: 0; font-size: 20px; }
.login label { display: grid; gap: 4px; }
.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); font-weight: 700; }

@media (max-width: 1080px) {
  .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .kpis, .kpis.three, .kpis.four { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpis > :last-child:nth-child(odd) { grid-column: 1 / -1; }
  .kpi .figure { font-size: 22px; }
  .card { padding: 14px; }
  .topbar .inner { padding: 0 12px; }
  .stamp { flex-basis: 100%; order: 2; }
  .topbar .acts { order: 3; flex-basis: 100%; }
  .topbar .pill { margin-left: auto; }
  .tabs { order: 4; }
  .tabs a { flex: 1; justify-content: center; padding: 9px 6px; }
  .posts.two { grid-template-columns: minmax(0, 1fr); }
  main { padding: 12px 12px 40px; }
  .bars li { grid-template-columns: minmax(0, 110px) minmax(0, 1fr) 70px; }
  th, td { padding: 7px 5px; }
  th { white-space: normal; }
  td:first-child { white-space: normal; overflow-wrap: break-word; }
  .model { overflow-wrap: anywhere; }
  .product { min-width: 150px; }
  .wrap { min-width: 104px; }
}
`;

export const SCRIPT = `
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const tip = document.createElement("div");
  tip.className = "tip";
  tip.hidden = true;
  document.body.append(tip);

  for (const card of document.querySelectorAll(".chart")) {
    const svg = card.querySelector(".plot > svg");
    const cross = svg.querySelector(".cross");
    const head = card.querySelectorAll("thead th");
    const rows = card.querySelectorAll("tbody tr");
    const slots = card.dataset.slots.split(",");
    const size = Number(svg.dataset.points);
    if (!size) continue;
    let current = -1;

    const show = (i) => {
      current = i;
      const cells = rows[i].children;
      const title = document.createElement("p");
      title.textContent = cells[0].textContent;
      tip.replaceChildren(title);
      for (let c = 1; c < cells.length; c++) {
        const row = document.createElement("p");
        if (slots[c - 1]) {
          const key = document.createElementNS(NS, "svg");
          const mark = document.createElementNS(NS, "rect");
          mark.setAttribute("width", "12");
          mark.setAttribute("height", "3");
          mark.setAttribute("class", "f" + slots[c - 1]);
          key.append(mark);
          row.append(key);
        }
        const value = document.createElement("b");
        value.textContent = cells[c].textContent;
        row.append(value, head[c].textContent);
        tip.append(row);
      }
      const across = (i + 0.5) / size;
      cross.setAttribute("x1", across * 100 + "%");
      cross.setAttribute("x2", across * 100 + "%");
      cross.setAttribute("visibility", "visible");
      tip.hidden = false;
      const box = svg.getBoundingClientRect();
      const at = box.left + across * box.width;
      let left = at + 12;
      if (left + tip.offsetWidth > innerWidth - 8) left = Math.max(8, at - 12 - tip.offsetWidth);
      tip.style.left = left + "px";
      tip.style.top = Math.max(8, Math.min(box.top + 8, innerHeight - tip.offsetHeight - 8)) + "px";
    };
    const hide = () => {
      tip.hidden = true;
      cross.setAttribute("visibility", "hidden");
    };
    const point = (event) => {
      const box = svg.getBoundingClientRect();
      show(Math.max(0, Math.min(size - 1, Math.floor(((event.clientX - box.left) / box.width) * size))));
    };
    svg.addEventListener("pointermove", point);
    svg.addEventListener("pointerdown", point);
    // A finger "leaves" as soon as it lifts: a tap's tooltip stays until a tap somewhere else.
    svg.addEventListener("pointerleave", (event) => { if (event.pointerType !== "touch") hide(); });
    document.addEventListener("pointerdown", (event) => { if (!svg.contains(event.target)) cross.setAttribute("visibility", "hidden"); });
    svg.addEventListener("focus", () => show(current < 0 ? size - 1 : current));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (event) => {
      if (event.key === "Escape") return hide();
      const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!step) return;
      event.preventDefault();
      show(Math.max(0, Math.min(size - 1, current + step)));
    });
    addEventListener("scroll", () => {
      if (document.activeElement === svg) show(current);
      else if (!tip.hidden) hide();
    }, { passive: true });
  }

  document.addEventListener("pointerdown", (event) => {
    if (!event.target.closest(".plot")) tip.hidden = true;
  });

  document.addEventListener("submit", (event) => {
    const question = event.submitter?.dataset.confirm ?? event.target.dataset.confirm;
    if (question && !confirm(question)) return event.preventDefault();
    // Nobody publishes twice by tapping twice. Later: a disabled button isn't sent with its form.
    setTimeout(() => { for (const b of event.target.querySelectorAll("button")) b.disabled = true; });
  });

  for (const button of document.querySelectorAll("[data-copy]")) {
    button.hidden = false;
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        button.textContent = "Copiado!";
      } catch {
        button.textContent = "Não copiou";
      }
      setTimeout(() => { button.textContent = "Copiar"; }, 1500);
    });
  }
})();
`;
