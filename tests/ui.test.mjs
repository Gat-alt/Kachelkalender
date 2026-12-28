// Automatische Prüfung der Kalender-Oberfläche – läuft vor jedem Bau (und lokal mit: npm test).
// Tippt wie auf dem Handy durch alle Ansichten. Schlägt etwas fehl, wird keine neue Version gebaut.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kk-test-"));
const page = path.join(tmp, "index.html");
fs.writeFileSync(page, `<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,interactive-widget=resizes-content">
<style>[hidden]{display:none!important}html,body{margin:0}</style></head><body>
${fs.readFileSync(path.join(root, "ui/kalender.html"), "utf8")}</body></html>`);
const URL = "file://" + page;
const W = 412, H = 915, VIEWS = ["tiles", "grid", "work", "day", "month"];
const NOW = new Date("2026-10-08T09:00:00+02:00");

let failed = 0, passed = 0;
const check = (name, cond, info = "") => { if (cond) { passed++; console.log("  ✓ " + name); } else { failed++; console.log("  ✗ " + name + (info ? "  → " + info : "")); } };

const browser = await chromium.launch();
async function fresh(view, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: W, height: opts.h || H }, hasTouch: true, isMobile: true, timezoneId: "Europe/Zurich", locale: "de-CH" });
  const pg = await ctx.newPage();
  pg.errors = [];
  pg.on("pageerror", e => pg.errors.push(String(e)));
  await pg.clock.install({ time: NOW });
  await pg.addInitScript(v => { window.KK_APP = k => { window._K = k; }; if (v) localStorage.setItem("kachelkalender-proto-v1-view", v); }, view || null);
  await pg.goto(URL);
  await pg.waitForTimeout(600);
  return pg;
}
const closeAll = pg => pg.evaluate(() => { document.querySelectorAll(".scrim").forEach(s => s.hidden = true); const p = document.getElementById("peek"); if (p) { p.hidden = true; document.getElementById("peek-scrim").hidden = true; } });
const tap = (pg, x, y) => pg.touchscreen.tap(x, y);
async function tapEl(pg, el) {
  await el.scrollIntoViewIfNeeded().catch(() => {});
  const b = await el.boundingBox(); if (!b) return false;
  const x = b.x + Math.min(b.width / 2, 24), y = b.y + Math.min(b.height / 2, 8);
  const own = await pg.evaluate(([x, y, id]) => { const e = document.elementFromPoint(x, y); return !!(e && e.closest("[data-ev]") && e.closest("[data-ev]").dataset.ev === id); }, [x, y, await el.getAttribute("data-ev")]);
  if (!own) return null; // von Knopf o. Ä. verdeckt: nicht testbar an dieser Stelle
  await tap(pg, x, y); await pg.waitForTimeout(420); return true;
}
// Termine wie nach einem Abgleich (ZHAW, nur lesen; Abo-Kalender; über Mitternacht)
const SYNC = () => {
  const S = window._K.S;
  S.cals.push({ id: "cz", name: "ZHAW", src: "Microsoft · nur lesen", type: "ms", color: "#1f5fd1", on: true, ro: true });
  S.ev = S.ev.concat([
    { id: "mOld", cal: "cz", rcal: "cz", title: "Sozialpolitik im Übergang zum Postwohlfahrtsstaat", date: "2026-10-08", start: "13:00", end: "16:30", loc: "", notes: "Teams <https://teams.microsoft.com/l/meetup-join/x> ID 1", url: "https://teams.microsoft.com/l/x" },
  ]);
  window._K.save(); window._K.render();
  // zweiter Abgleich: gleiche Anzahl, neue Kennung
  S.ev = S.ev.filter(e => e.cal !== "cz").concat([{ id: "mNew", cal: "cz", rcal: "cz", title: "Sozialpolitik im Übergang zum Postwohlfahrtsstaat", date: "2026-10-08", start: "13:00", end: "16:30", loc: "", notes: "", url: "https://teams.microsoft.com/l/x" }]);
  window._K.render();
};

// 1) Jede Ansicht lädt ohne Fehler, jeder sichtbare Termin geht auf und wieder zu
console.log("Termine antippen in allen Ansichten");
for (const v of VIEWS) {
  const pg = await fresh(v);
  await pg.evaluate(SYNC); await pg.waitForTimeout(300);
  const ids = await pg.evaluate(() => [...new Set([...document.querySelectorAll("#view [data-ev]")].map(x => x.dataset.ev))]);
  let ok = 0, bad = [];
  for (const id of ids) {
    const el = await pg.$(`#view [data-ev="${id}"]`); if (!el) continue;
    const b = await el.boundingBox(); if (!b || b.width < 4 || b.height < 4) continue;
    const r = await tapEl(pg, el); if (r === null || r === false) continue;
    if (!(await pg.isVisible("#peek"))) { bad.push(id); await closeAll(pg); continue; }
    const pr = await pg.evaluate(() => document.getElementById("peek").getBoundingClientRect().toJSON());
    if (pr.top < 0 || pr.bottom > H + 1) bad.push(id + " (ragt raus)");
    await tap(pg, W / 2, pr.top + 22); await pg.waitForTimeout(380); // auf den Kopf der Karte tippen
    if (await pg.isVisible("#peek")) { bad.push(id + " (geht nicht zu)"); await closeAll(pg); }
    ok++;
  }
  check(`${v}: ${ok} Termine gehen auf und zu`, ok > 0 && !bad.length, bad.join(", "));
  check(`${v}: abgeglichener ZHAW-Termin wird aktuell angezeigt`, ids.includes("mNew") && !ids.includes("mOld"));
  check(`${v}: keine JS-Fehler`, !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 2) Leere Stelle antippen: neuer Termin zur angetippten Uhrzeit
console.log("Neuer Termin durch Antippen");
for (const v of ["tiles", "grid", "month"]) {
  const pg = await fresh(v);
  const sel = v === "grid" ? "#view .col[data-drop]" : v === "tiles" ? "#view .evlist.tline" : "#view .mline";
  await pg.waitForTimeout(500);
  const lines = await pg.$$(sel);
  let done = false;
  for (const l of lines) {
    const b = await l.boundingBox(); if (!b || b.height < 60) continue;
    for (const f of [0.25, 0.5, 0.75]) {
      const x = b.x + b.width * 0.92, y = b.y + b.height * f;
      if (y < 150 || y > H - 120) continue;
      const free = await pg.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e && !e.closest("[data-ev],button,.rsz"); }, [x, y]);
      if (!free) continue;
      const before = await pg.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y), t = e.closest("[data-drop]"); return t ? t.dataset.drop : null; }, [x, y]);
      await tap(pg, x, y); await pg.waitForTimeout(450);
      if (await pg.isVisible("#peek")) { await closeAll(pg); continue; } // doch einen Termin getroffen: andere Stelle
      const st = await pg.evaluate(() => [document.getElementById("ev-scrim").hidden, document.getElementById("ev-date").value, document.getElementById("ev-start").value]);
      check(`${v}: Editor öffnet am richtigen Tag`, !st[0] && st[1] === before, JSON.stringify(st) + " erwartet " + before);
      // zwei Stellen auf derselben Linie müssen verschiedene Uhrzeiten ergeben
      await closeAll(pg);
      let y2 = null;
      for (const g of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) { const yy = b.y + b.height * g; if (Math.abs(yy - y) < b.height * 0.3 || yy < 150 || yy > H - 120) continue;
        if (await pg.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e && !e.closest("[data-ev],button,.rsz"); }, [x, yy])) { y2 = yy; break; } }
      if (y2 === null) { done = true; break; }
      {
        await tap(pg, x, y2); await pg.waitForTimeout(450);
        if (await pg.isVisible("#peek")) { await closeAll(pg); done = true; break; }
        const st2 = await pg.evaluate(() => document.getElementById("ev-start").value);
        check(`${v}: Uhrzeit folgt der angetippten Stelle (${st[2]} / ${st2})`, st2 !== st[2] && (y2 > y ? st2 > st[2] : st2 < st[2]));
        await closeAll(pg);
      }
      done = true; break;
    }
    if (done) break;
  }
  check(`${v}: freie Stelle gefunden`, done);
  await pg.context().close();
}

// 3) Eingabe, Bearbeiten, Löschen, Rückgängig, Zeitwahl, Mitternacht
console.log("Termine anlegen und ändern");
{
  const pg = await fresh("grid");
  const S = "window._K.S";
  const n0 = await pg.evaluate(`${S}.ev.length`);
  await pg.click("#fab"); await pg.waitForTimeout(300);
  check("Neuer Termin: Tastatur geht auf", await pg.evaluate(() => document.activeElement.id === "ev-title"));
  await pg.type("#ev-title", "Testtermin morgen 14 Uhr 2h");
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const z = await pg.evaluate(`${S}.ev.find(e=>e.title==="Testtermin")`);
  check("Schnelleingabe: Tag, Beginn und Dauer", z && z.date === "2026-10-09" && z.start === "14:00" && z.end === "16:00", JSON.stringify(z));

  // Mehrere Tage mit Uhrzeit: jeden Tag ein Block
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.type("#ev-title", "Lernen 12.10.-16.10. 8 bis 5");
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const lq = await pg.evaluate(`${S}.ev.find(e=>e.title==="Lernen")`);
  check("Schnelleingabe Zeitraum + Uhrzeit: jeden Tag 8–17", lq && !lq.allDay && lq.date === "2026-10-12" && lq.start === "08:00" && lq.end === "17:00" && lq.rep && lq.rep.f === "d" && lq.rep.until === "2026-10-16" && !lq.edate, JSON.stringify(lq));
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.type("#ev-title", "Ferien 19.10.-23.10.");
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const fq = await pg.evaluate(`${S}.ev.find(e=>e.title==="Ferien")`);
  check("Schnelleingabe Zeitraum ohne Uhrzeit: Balken oben", fq && fq.allDay && fq.edate === "2026-10-23" && !fq.rep, JSON.stringify(fq));
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.fill("#ev-title", "Kurs");
  await pg.click("#ev-mdbtn"); await pg.waitForTimeout(150);
  check("«Mehrere Tage» öffnet gleich die Wahl des letzten Tages", await pg.evaluate(() => !document.getElementById("dp-scrim").hidden));
  await pg.click("#dp-cancel");
  await pg.evaluate(() => { const d = document.getElementById("ev-edate"); d.value = "2026-10-13"; d.dispatchEvent(new Event("change")); });
  const mdv = await pg.evaluate(() => [document.getElementById("ev-span").hidden, document.getElementById("ev-times").hidden, document.getElementById("ev-mdhint").hidden]);
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const kq = await pg.evaluate(`${S}.ev.find(e=>e.title==="Kurs")`);
  check("Knopf «Mehrere Tage»: Bis-Datum und Uhrzeit sichtbar, jeden Tag ein Block", mdv.join() === "false,false,false" && kq && !kq.allDay && kq.rep && kq.rep.f === "d" && kq.rep.until === "2026-10-13", JSON.stringify([mdv, kq]));
  // Eigenes Datumsfenster: ersten und letzten Tag antippen = mehrere Tage
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.fill("#ev-title", "Lager");
  await pg.click("#ev-dbtn"); await pg.waitForTimeout(150);
  await pg.click('#dp-grid [data-dp="2026-10-20"]'); await pg.click('#dp-grid [data-dp="2026-10-23"]');
  const dph = await pg.evaluate(() => [document.getElementById("dp-h").textContent, document.querySelectorAll("#dp-grid .in").length]);
  await pg.click("#dp-ok"); await pg.waitForTimeout(150);
  const dpv = await pg.evaluate(() => [document.getElementById("dp-scrim").hidden, document.getElementById("ev-span").hidden, document.getElementById("ev-dbtn").textContent]);
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const lg = await pg.evaluate(`${S}.ev.find(e=>e.title==="Lager")`);
  check("Datumsfenster: Zeitraum antippen ergibt mehrere Tage", /4 Tage/.test(dph[0]) && dph[1] === 2 && dpv[0] && !dpv[1] && /20\. Okt.*23\. Okt/.test(dpv[2]) && lg && lg.date === "2026-10-20" && lg.rep && lg.rep.f === "d" && lg.rep.until === "2026-10-23", JSON.stringify([dph, dpv, lg]));
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.click("#ev-dbtn"); await pg.waitForTimeout(150);
  await pg.click('#dp-grid [data-dp="2026-10-15"]'); await pg.click("#dp-ok"); await pg.waitForTimeout(150);
  const one = await pg.evaluate(() => [document.getElementById("ev-date").value, document.getElementById("ev-span").hidden]);
  check("Datumsfenster: ein Tag antippen ändert nur das Datum", one.join() === "2026-10-15,true", JSON.stringify(one));
  await closeAll(pg);
  await pg.evaluate(() => { const k = window._K; k.S.ev = k.S.ev.filter(e => !["Lernen", "Ferien", "Kurs", "Lager"].includes(e.title)); k.save(); k.render(); });

  // Zeitwahl: Dauer bleibt, Weiterschreiben setzt nichts zurück
  await pg.click("#fab"); await pg.waitForTimeout(300);
  { await pg.click("#ev-tbtn");
    const g0 = await pg.evaluate(() => [document.getElementById("ev-tpick").hidden, document.activeElement.id]);
    check("Stunden/Minuten anfangs versteckt, Feld zum Eintippen aktiv", g0[0] === true && g0[1] === "ev-tstart", g0.join(" | "));
    await pg.click("#ev-tgrid");
    const g1 = await pg.evaluate(() => [document.getElementById("ev-tpick").hidden, document.getElementById("ev-tgrid").getAttribute("aria-pressed")]);
    check("Knopf holt Stunden/Minuten hervor", g1[0] === false && g1[1] === "true", g1.join(" | ")); }
  await pg.type("#ev-title", "4 Formaggi Robin kocht");
  await pg.click("#ev-tbtn"); await pg.click('#ev-hrs [data-h="18"]'); await pg.click('#ev-mins [data-m="0"]');
  await pg.click('#ev-durs [data-d="120"]');
  await pg.type("#ev-title", " ");
  let t = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value]);
  check("Zeitwahl bleibt beim Weiterschreiben", t[0] === "18:00" && t[1] === "20:00", t.join("–"));
  await pg.click('#ev-durs [data-d="240"]'); await pg.click("#ev-tbtn"); await pg.click('#ev-hrs [data-h="21"]');
  t = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value]);
  check("4 Std. ab 21 Uhr endet um 01:00", t[0] === "21:00" && t[1] === "01:00", t.join("–"));
  await pg.click('#ev-hrs [data-h="14"]');
  t = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value]);
  check("Dauer bleibt beim Umstellen der Uhrzeit", t[0] === "14:00" && t[1] === "18:00", t.join("–"));
  // Ende frei wählen (z. B. 13:30–14:50)
  await pg.evaluate(() => { document.getElementById("ev-tpick").hidden = true; });
  await pg.click("#ev-tbtn"); await pg.click('#ev-hrs [data-h="13"]'); await pg.click('#ev-mins [data-m="30"]');
  await pg.click("#ev-tbtn2"); await pg.click('#ev-hrs [data-h="14"]'); await pg.click('#ev-mins [data-m="50"]');
  t = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value]);
  check("Ende frei wählbar (13:30–14:50)", t[0] === "13:30" && t[1] === "14:50", t.join("–"));
  await pg.click("#ev-tbtn"); await pg.click('#ev-hrs [data-h="15"]'); // Minuten bleiben :30
  t = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value]);
  check("…Dauer bleibt beim Verschieben des Beginns", t[0] === "15:30" && t[1] === "16:50", t.join("–"));
  // Beginn / Ende antippen = direkt eintippen
  await pg.evaluate(() => { document.getElementById("ev-tpick").hidden = true; });
  await pg.click("#ev-tbtn");
  let w = await pg.evaluate(() => [document.activeElement.id, document.getElementById("ev-tpwhat").textContent, document.getElementById("ev-tpick").hidden]);
  check("Beginn antippen: Feld bereit zum Eintippen", w[0] === "ev-tstart" && w[1] === "Beginn wählen" && w[2] === false, w.join(" | "));
  await pg.fill("#ev-tstart", "1"); await pg.press("#ev-tstart", "Enter");
  w = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-tpwhat").textContent, document.activeElement.id, document.getElementById("ev-tstart").value]);
  check("Beginn eintippen (1 → 01:00), dann gleich Ende", w[0] === "01:00" && w[1] === "Ende wählen" && w[2] === "ev-tend" && w[3] === "01:00", w.join(" | "));
  await pg.fill("#ev-tend", "25"); await pg.press("#ev-tend", "Enter");
  w = await pg.evaluate(() => [document.getElementById("ev-terr").hidden, document.getElementById("ev-end").value]);
  check("Ungültige Uhrzeit wird gemeldet", w[0] === false && w[1] !== "", w.join(" | "));
  await pg.fill("#ev-tend", "1345");
  w = await pg.evaluate(() => [document.getElementById("ev-start").value, document.getElementById("ev-end").value, document.getElementById("ev-tpick").hidden, document.activeElement.id, document.getElementById("ev-tend").value]);
  check("Ende eintippen (1345 → 13:45, ohne Enter)", w[0] === "01:00" && w[1] === "13:45" && w[2] === true && w[3] !== "ev-tend" && w[4] === "13:45", w.join(" | "));
  await pg.click("#ev-tbtn"); await pg.fill("#ev-tstart", "08:07");
  w = await pg.evaluate(() => [document.getElementById("ev-start").value, document.activeElement.id]);
  check("Genaue Uhrzeit 08:07, springt zum Ende", w[0] === "08:07" && w[1] === "ev-tend", w.join(" | "));
  for (const [inp, out] of [["9.30", "09:30"], ["930", "09:30"], ["9 3", "09:30"], ["23:05", "23:05"], ["14,15", "14:15"]]) {
    await pg.click("#ev-tbtn"); await pg.fill("#ev-tstart", inp); await pg.evaluate(() => { const a = document.activeElement; a.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    const v = await pg.evaluate(() => document.getElementById("ev-start").value);
    check(`Eingabe «${inp}» → ${out}`, v === out, v);
    await pg.evaluate(() => { document.getElementById("ev-tpick").hidden = true; document.activeElement.blur(); });
  }
  await pg.click("#ev-tbtn2"); await pg.fill("#ev-tend", "7"); await pg.click("#ev-title");
  w = await pg.evaluate(() => [document.getElementById("ev-end").value, document.getElementById("ev-tend").value]);
  check("Wegtippen übernimmt die Uhrzeit (7 → 07:00)", w[0] === "07:00" && w[1] === "07:00", w.join(" | "));
  await closeAll(pg);

  // Über Mitternacht
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.fill("#ev-title", "Party");
  await pg.evaluate(() => { document.getElementById("ev-date").value = "2026-10-09"; document.getElementById("ev-start").value = "22:00"; document.getElementById("ev-end").value = "02:00"; });
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const party = await pg.evaluate(`${S}.ev.find(e=>e.title==="Party")`);
  check("Termin über Mitternacht wird gespeichert", party && party.edate === "2026-10-10" && party.end === "02:00", JSON.stringify(party));
  const segs = await pg.evaluate(() => [...document.querySelectorAll("#view [data-ev]")].filter(x => x.textContent.includes("Party")).map(x => x.textContent.replace(/\s+/g, " ")));
  check("…und an beiden Tagen angezeigt", segs.length === 2, JSON.stringify(segs));

  // Bearbeiten: über die Karte, ohne Tastatur, ohne Doppel
  const el = await pg.$(`#view [data-ev="${z.id}"]`);
  await tapEl(pg, el);
  await pg.click("#pk-edit"); await pg.waitForTimeout(400);
  check("Bearbeiten öffnet ohne Tastatur", await pg.evaluate(() => document.activeElement.id !== "ev-title"));
  await pg.fill("#ev-title", "Testtermin geändert");
  await pg.evaluate(() => document.getElementById("ev-form").requestSubmit()); await pg.waitForTimeout(400);
  const tt = await pg.evaluate(`${S}.ev.filter(e=>e.title.startsWith("Testtermin")).map(e=>e.title)`);
  check("Bearbeiten speichert ohne Doppel", tt.length === 1 && tt[0] === "Testtermin geändert", JSON.stringify(tt));
  check("Anzahl Termine stimmt", (await pg.evaluate(`${S}.ev.length`)) === n0 + 2);

  // Löschen und Rückgängig
  await tapEl(pg, await pg.$(`#view [data-ev="${z.id}"]`));
  await pg.click("#pk-more"); await pg.waitForTimeout(450);
  await pg.click("#act-del"); await pg.click("#act-del"); await pg.waitForTimeout(300);
  check("Löschen", await pg.evaluate(`!${S}.ev.find(e=>e.id==="${z.id}")`));
  await pg.click(".toast button"); await pg.waitForTimeout(300);
  check("Rückgängig", await pg.evaluate(`!!${S}.ev.find(e=>e.id==="${z.id}")`));
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 4) Tastatur offen (kleiner Bildschirm): Speichern bleibt sichtbar
console.log("Tastatur");
{
  const pg = await fresh("grid");
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.setViewportSize({ width: W, height: 470 }); await pg.waitForTimeout(350);
  let b = await (await pg.$("#ev-form .actions .btn.primary")).boundingBox();
  check("Speichern sichtbar bei offener Tastatur", b && b.y >= 0 && b.y + b.height <= 470, JSON.stringify(b));
  await pg.evaluate(() => document.getElementById("ev-morebtn").click()); await pg.waitForTimeout(200);
  b = await (await pg.$("#ev-form .actions .btn.primary")).boundingBox();
  check("…auch mit «Mehr Optionen»", b && b.y >= 0 && b.y + b.height <= 470, JSON.stringify(b));
  await pg.context().close();
}

// 5) Links in der Karte
console.log("Links");
{
  const pg = await fresh("grid");
  await pg.evaluate(SYNC); await pg.waitForTimeout(300);
  await tapEl(pg, await pg.$('#view [data-ev="mNew"]'));
  const urls = await pg.evaluate(() => [...document.querySelectorAll("#peek [data-url]")].map(a => a.dataset.url));
  check("Teams-Link wird als Knopf angezeigt", urls[0] && urls[0].includes("teams.microsoft.com"), JSON.stringify(urls));
  await pg.context().close();
}

// 6) Unten: Aufgaben, Suche, Einstellungen
console.log("Leiste unten");
{
  const pg = await fresh("grid");
  for (const [b, s] of [["#bb-tasks", "#task-scrim"], ["#bb-search", "#search-scrim"], ["#bb-set", "#set-scrim"]]) {
    await pg.click(b); await pg.waitForTimeout(350);
    check(`${b.slice(4)} öffnet`, await pg.isVisible(s));
    await closeAll(pg);
  }
  await pg.click("#bb-tasks"); await pg.waitForTimeout(300);
  const n = await pg.evaluate("window._K.S.tasks.length");
  await pg.fill("#task-new2", "Test-Aufgabe"); await pg.press("#task-new2", "Enter"); await pg.waitForTimeout(300);
  check("Aufgabe hinzufügen", (await pg.evaluate("window._K.S.tasks.length")) === n + 1);
  await closeAll(pg);
  await pg.click("#bb-search"); await pg.waitForTimeout(300); await pg.keyboard.type("Statistik"); await pg.waitForTimeout(350);
  check("Suche findet Termine", (await pg.evaluate(() => document.querySelectorAll("#search-scrim [data-ev]").length)) > 0);
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 7) Sicherung, .ics, zweite Erinnerung
console.log("Sicherung und Erinnerungen");
{
  const pg = await fresh("grid");
  const r = await pg.evaluate(() => {
    const B = window.KK_backup, S = window._K.S, n = S.ev.length, nt = S.tasks.length;
    const json = B.backupJSON();
    S.ev.splice(0, 3); S.tasks = [];
    B.importText(json, false);
    const back = [window._K.S.ev.length === n, window._K.S.tasks.length === nt];
    const ics = B.toICS([{ id: "a1", title: "Party; mit, Sonderzeichen", date: "2026-10-09", start: "22:00", end: "02:00", edate: "2026-10-10", loc: "Zürich", notes: "Zeile 1\nZeile 2", allDay: false, remind: 30 },
                         { id: "a2", title: "Ferien", date: "2026-10-12", edate: "2026-10-16", allDay: true, start: "", end: "" },
                         { id: "a3", title: "Training", date: "2026-10-05", start: "18:30", end: "20:00", allDay: false, rep: { f: "w", until: null, ex: [] } }]);
    const l = B.fromICS(ics);
    return { back, n: l.length, p: l[0], f: l[1], t: l[2] };
  });
  check("Sicherung speichern und laden stellt alles wieder her", r.back[0] && r.back[1], JSON.stringify(r.back));
  check(".ics: Export und Import", r.n === 3);
  check(".ics: Sonderzeichen, Zeilen, über Mitternacht", r.p.title === "Party; mit, Sonderzeichen" && r.p.notes === "Zeile 1\nZeile 2" && r.p.edate === "2026-10-10" && r.p.end === "02:00", JSON.stringify(r.p));
  check(".ics: mehrtägig ganztägig", r.f.allDay && r.f.edate === "2026-10-16", JSON.stringify(r.f));
  check(".ics: wöchentliche Serie", r.t.rep && r.t.rep.f === "w", JSON.stringify(r.t));
  // zweite Erinnerung im Editor
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.fill("#ev-title", "Prüfung");
  await pg.evaluate(() => { document.getElementById("ev-morebtn").click(); document.getElementById("ev-remind").value = "60"; document.getElementById("ev-remind2").value = "1440"; document.getElementById("ev-form").requestSubmit(); });
  await pg.waitForTimeout(300);
  const pr = await pg.evaluate(() => window._K.S.ev.find(e => e.title === "Prüfung"));
  check("Zwei Erinnerungen werden gespeichert", pr && pr.remind === 60 && pr.remind2 === 1440, JSON.stringify(pr));
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 8) Schnell wechseln und schliessen
console.log("Wechseln und Schliessen");
{
  const pg = await fresh("grid");
  const ids = await pg.evaluate(() => [...document.querySelectorAll("#view .col [data-ev]")].map(x => x.dataset.ev));
  const els = [];
  for (const id of ids) { const e = await pg.$(`#view [data-ev="${id}"]`); const b = await e.boundingBox(); if (b && b.y > 160 && b.y < 700) els.push([id, b]); }
  // Karte auf, dann einen anderen Termin antippen, der nicht von der Karte verdeckt ist
  const [id1, b1] = els[0];
  await tap(pg, b1.x + Math.min(b1.width / 2, 20), b1.y + 6); await pg.waitForTimeout(420);
  const pr = await pg.evaluate(() => document.getElementById("peek").getBoundingClientRect().toJSON());
  const other = els.find(([id, b]) => id !== id1 && (b.y + 6 < pr.top || b.y + 6 > pr.bottom));
  if (other) {
    await tap(pg, other[1].x + Math.min(other[1].width / 2, 20), other[1].y + 6); await pg.waitForTimeout(450);
    const t = await pg.evaluate(() => document.getElementById("pk-title").textContent);
    const want = await pg.evaluate(id => window._K.S.ev.find(e => id.startsWith(e.id)).title, other[0]);
    check("Karte offen: anderer Termin antippen wechselt direkt", (await pg.isVisible("#peek")) && t === want, t + " / " + want);
  }
  await pg.evaluate(() => history.back()); await pg.waitForTimeout(450);
  check("Zurück-Taste schliesst die Karte", !(await pg.isVisible("#peek")));
  await pg.click("#fab"); await pg.waitForTimeout(300);
  await pg.evaluate(() => history.back()); await pg.waitForTimeout(450);
  check("Zurück-Taste schliesst den Editor", !(await pg.isVisible("#ev-scrim")));
  await pg.click("#bb-tasks"); await pg.waitForTimeout(300);
  const sb = await (await pg.$("#task-scrim .sheet")).boundingBox();
  await pg.evaluate(([x, y]) => { const t = document.querySelector("#task-scrim .sheet h2"); const mk = (type, yy) => t.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: type === "touchend" ? [] : [new Touch({ identifier: 1, target: t, clientX: x, clientY: yy })], changedTouches: [new Touch({ identifier: 1, target: t, clientX: x, clientY: yy })] }));
    mk("touchstart", y); mk("touchmove", y + 60); mk("touchmove", y + 160); mk("touchend", y + 160); }, [sb.x + 60, sb.y + 20]);
  await pg.waitForTimeout(300);
  check("Nach unten wischen schliesst Aufgaben", !(await pg.isVisible("#task-scrim")));
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 9) Jedes Fenster geht mit EINEM Tipp daneben, mit der Zurück-Taste und ohne Nebenwirkung zu
console.log("Fenster schliessen (ein Tipp daneben, Zurück-Taste)");
for (const v of ["month", "grid", "tiles"]) {
  const pg = await fresh(v);
  const n0 = await pg.evaluate("window._K.S.ev.length");
  const openers = [
    ["Seitenleiste", "#menu", () => document.getElementById("side").classList.contains("open") && getComputedStyle(document.getElementById("side")).position === "fixed"],
    ["Aufgaben", "#bb-tasks", () => !document.getElementById("task-scrim").hidden],
    ["Suche", "#bb-search", () => !document.getElementById("search-scrim").hidden],
    ["Einstellungen", "#bb-set", () => !document.getElementById("set-scrim").hidden],
  ];
  for (const [name, sel, isOpen] of openers) {
    for (const how of ["tippen", "zurück"]) {
      await pg.click(sel); await pg.waitForTimeout(350);
      if (!(await pg.evaluate(isOpen))) { check(`${v}: ${name} öffnet`, false); continue; }
      if (how === "tippen") {
        // Stelle ausserhalb des Fensters suchen
        const pt = await pg.evaluate(() => { for (const [x, y] of [[395, 600], [395, 300], [200, 30], [395, 120]]) { const e = document.elementFromPoint(x, y); if (e && !e.closest(".sheet,#side,.side")) return [x, y]; } return null; });
        if (!pt) { check(`${v}: ${name} hat eine freie Stelle zum Schliessen`, false); await closeAll(pg); continue; }
        await tap(pg, pt[0], pt[1]);
      } else await pg.evaluate(() => history.back());
      await pg.waitForTimeout(450);
      check(`${v}: ${name} schliesst mit ${how === "tippen" ? "einem Tipp daneben" : "der Zurück-Taste"}`, !(await pg.evaluate(isOpen)));
      const side = [await pg.isVisible("#ev-scrim"), await pg.isVisible("#peek"), (await pg.evaluate("window._K.S.ev.length")) - n0];
      check(`${v}: …ohne dahinter etwas auszulösen (${name}, ${how})`, !side[0] && !side[1] && side[2] === 0, JSON.stringify(side));
      await closeAll(pg); await pg.evaluate(() => document.getElementById("side").classList.remove("open")); await pg.waitForTimeout(200);
    }
  }
  // Seitenleiste nach links wischen
  await pg.click("#menu"); await pg.waitForTimeout(300);
  await pg.evaluate(() => { const t = document.getElementById("side"); const T = (x) => new Touch({ identifier: 1, target: t, clientX: x, clientY: 400 });
    t.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [T(250)], changedTouches: [T(250)] }));
    t.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [T(200)], changedTouches: [T(200)] }));
    t.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [T(120)], changedTouches: [T(120)] }));
    t.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [T(120)] })); });
  await pg.waitForTimeout(300);
  check(`${v}: Seitenleiste schliesst mit Wischen nach links`, !(await pg.evaluate(() => document.getElementById("side").classList.contains("open"))));
  check(`${v}: keine JS-Fehler`, !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 10) Weitere Fenster: Aktionen, Kalender bearbeiten, Tag planen, Editor
console.log("Weitere Fenster");
{
  const pg = await fresh("grid");
  const n0 = await pg.evaluate("window._K.S.ev.length");
  const outside = async () => { const pt = await pg.evaluate(() => { for (const [x, y] of [[200, 30], [395, 200], [20, 200]]) { const e = document.elementFromPoint(x, y); if (e && !e.closest(".sheet")) return [x, y]; } return null; }); if (pt) await tap(pg, pt[0], pt[1]); await pg.waitForTimeout(450); return !!pt; };
  const el = (await pg.$$("#view .col [data-ev]"))[0];
  await tapEl(pg, el); await pg.click("#pk-more"); await pg.waitForTimeout(350);
  await outside();
  check("Aktionen schliessen mit einem Tipp daneben", !(await pg.isVisible("#act-scrim")) && !(await pg.isVisible("#ev-scrim")));
  await pg.click("#bb-tasks"); await pg.waitForTimeout(300); await pg.click("#plan-btn"); await pg.waitForTimeout(350);
  const planOpen = await pg.isVisible("#plan-scrim");
  await outside();
  check("«Tag planen» schliesst mit einem Tipp daneben", planOpen && !(await pg.isVisible("#plan-scrim")));
  await closeAll(pg);
  await pg.click("#fab"); await pg.waitForTimeout(300); await pg.evaluate(() => document.activeElement.blur());
  await outside();
  check("Editor schliesst mit einem Tipp daneben", !(await pg.isVisible("#ev-scrim")));
  check("…und nichts wurde dabei angelegt", (await pg.evaluate("window._K.S.ev.length")) === n0);
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 11) Befunde der unabhängigen Prüfung
console.log("Befunde der unabhängigen Prüfung");
{
  const pg = await fresh("grid");
  // Scroll-Stelle bleibt beim Neuzeichnen
  const st0 = await pg.evaluate(() => { const g = document.querySelector(".gbody"); g.scrollTop = 0; g.scrollTop = g.scrollHeight; return g.scrollTop; });
  await pg.evaluate(() => window._K.render()); await pg.waitForTimeout(100);
  const st1 = await pg.evaluate(() => document.querySelector(".gbody").scrollTop);
  check("Woche: Scroll-Stelle bleibt beim Neuzeichnen", st0 > 50 && Math.abs(st1 - st0) < 2, st0 + " → " + st1);
  // Voller Tag: nicht alle Termine schmal
  await pg.evaluate(() => { const S = window._K.S; for (let i = 0; i < 16; i++) S.ev.push({ id: "z" + i, cal: "privat", title: "Termin " + i, date: "2026-10-06", start: String(6 + i).padStart(2, "0") + ":00", end: String(6 + i).padStart(2, "0") + ":45", allDay: false, loc: "", notes: "" }); S.ev.push({ id: "zz", cal: "privat", title: "Parallel", date: "2026-10-06", start: "08:00", end: "08:30", allDay: false, loc: "", notes: "" }); window._K.save(); window._K.render(); });
  await pg.waitForTimeout(200);
  const w = await pg.evaluate(() => [document.querySelector('[data-ev="z0"]').getBoundingClientRect().width, document.querySelector('[data-ev="z2"]').getBoundingClientRect().width, document.querySelector('[data-ev="zz"]').getBoundingClientRect().width]);
  check("Voller Tag: Einzeltermine bleiben breit, nur Überschneidungen teilen", w[0] > w[1] * 1.6 && Math.abs(w[1] - w[2]) < 3, JSON.stringify(w));
  // Schnelleingabe
  const q = await pg.evaluate(() => { const r = {}; for (const t of ["Zahnarzt morgen 14.30", "Kino Fr 20h", "Party Sa 22-2 Uhr", "Lernen morgen 2h"]) { const p = window.KK_parseQuick ? window.KK_parseQuick(t) : null; r[t] = p && [p.start, p.end, p.dur, p.title]; } return r; });
  check("Schnelleingabe «14.30» ist eine Uhrzeit", q["Zahnarzt morgen 14.30"] && q["Zahnarzt morgen 14.30"][0] === 870, JSON.stringify(q));
  check("Schnelleingabe «20h» ist 20 Uhr", q["Kino Fr 20h"] && q["Kino Fr 20h"][0] === 1200, JSON.stringify(q["Kino Fr 20h"]));
  check("Schnelleingabe «22-2 Uhr» über Mitternacht", q["Party Sa 22-2 Uhr"] && q["Party Sa 22-2 Uhr"][0] === 1320 && q["Party Sa 22-2 Uhr"][1] === 120, JSON.stringify(q["Party Sa 22-2 Uhr"]));
  check("Schnelleingabe «2h» ist eine Dauer", q["Lernen morgen 2h"] && q["Lernen morgen 2h"][2] === 120 && q["Lernen morgen 2h"][0] == null);
  // .ics: Mo–Fr, Ausnahmen, kein Doppel beim zweiten Import
  const ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:w1\r\nSUMMARY:Werktag\r\nDTSTART:20261005T080000\r\nDTEND:20261005T090000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR\r\nEXDATE:20261007T080000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  const ir = await pg.evaluate(ics => { const B = window.KK_backup; const a = B.importText(ics, true); const b = B.importText(ics, true); const e = window._K.S.ev.find(x => x.title === "Werktag"); return [a, b, e && e.rep]; }, ics);
  check(".ics: Mo–Fr-Serie mit Ausnahme", ir[2] && ir[2].f === "wd" && ir[2].ex.includes("2026-10-07"), JSON.stringify(ir[2]));
  check(".ics: zweiter Import legt keine Doppel an", ir[0] === 1 && ir[1] === 0, JSON.stringify(ir.slice(0, 2)));
  // Sicherung ohne Einstellungen
  const bk = await pg.evaluate(() => { const n = window._K.S.ev.length; window.KK_backup.importText(JSON.stringify({ kachelkalender: 1, saved: new Date().toISOString(), data: { ev: [], cals: [{ id: "x", name: "X", color: "#123456", on: true }] } }), false); return [!!window._K.S.set && typeof window._K.S.set.remind !== "undefined", window._K.S.tasks && Array.isArray(window._K.S.tasks)]; });
  check("Sicherung ohne Einstellungen: App bleibt heil", bk[0] && bk[1], JSON.stringify(bk));
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}
{
  const pg = await fresh("grid");
  // Entwurf zurückholen
  await pg.click("#fab"); await pg.waitForTimeout(300); await pg.type("#ev-title", "Wichtiger Entwurf");
  await pg.evaluate(() => history.back()); await pg.waitForTimeout(450);
  check("Entwurf: nach Zurück erscheint «Weiter bearbeiten»", await pg.evaluate(() => [...document.querySelectorAll(".toast button")].some(b => b.textContent.includes("Weiter bearbeiten"))));
  await pg.evaluate(() => [...document.querySelectorAll(".toast button")].find(b => b.textContent.includes("Weiter bearbeiten")).click()); await pg.waitForTimeout(300);
  check("…und der Text ist wieder da", (await pg.inputValue("#ev-title")) === "Wichtiger Entwurf");
  await pg.click("#ev-cancel"); await pg.waitForTimeout(300);
  // Einplan-Formular behält Eingaben beim Minuten-Takt
  await pg.click("#bb-tasks"); await pg.waitForTimeout(300);
  const tid = await pg.evaluate(() => window._K.S.tasks.find(t => !t.done).id);
  await pg.click(`#task-scrim [data-plan="${tid}"]`); await pg.waitForTimeout(200);
  await pg.evaluate(id => { document.getElementById("pt-" + id).value = "16:45"; }, tid);
  await pg.evaluate(() => window._K.render()); await pg.waitForTimeout(150);
  check("Einplanen: Eingabe bleibt beim Neuzeichnen", (await pg.evaluate(id => document.getElementById("pt-" + id).value, tid)) === "16:45");
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 12) Querformat und Farben
console.log("Querformat, Hell/Dunkel");
{
  const pg = await fresh("tiles");
  await pg.setViewportSize({ width: H, height: W }); await pg.waitForTimeout(600);
  await pg.evaluate(() => document.getElementById("theme-btn").click()); await pg.waitForTimeout(200);
  check("Querformat und Farbwechsel ohne Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// 13) Wischen: links = weiter, rechts = zurück, in allen Ansichten, auch schräg und über Terminen
console.log("\nWischen");
for (const v of VIEWS) {
  const pg = await fresh(v);
  const cdp = await pg.context().newCDPSession(pg);
  const T = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
  const swipe = async (x0, x1, y, dy = 0) => { await T("touchStart", [[x0, y]]); for (let i = 1; i <= 8; i++) await T("touchMove", [[x0 + (x1 - x0) * i / 8, y + dy * i / 8]]); await T("touchEnd", []); await pg.waitForTimeout(450); };
  const cur = () => pg.evaluate(() => document.getElementById("title").textContent + " " + document.getElementById("kw").textContent);
  const a = await cur(); await swipe(340, 100, 560); const b = await cur(); await swipe(100, 340, 560, 60); const c = await cur();
  check(`${v}: nach links wischen geht weiter`, a !== b, `${a} → ${b}`);
  check(`${v}: schräg nach rechts wischen geht zurück`, c === a, `${b} → ${c}`);
  check(`${v}: keine JS-Fehler`, !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// Mehrere Tage: gedrückt halten und über die Tage ziehen = ganztägiger Termin über diese Tage
for (const v of ["month", "tiles", "grid", "work"]) {
  console.log(`\nMehrtägig aufziehen: ${v}`);
  const pg = await fresh(v);
  const cdp = await pg.context().newCDPSession(pg);
  const T = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y })) });
  // freie Stelle (kein Termin) in zwei verschiedenen Tagen suchen
  const pts = await pg.evaluate(() => {
    const free = el => { const r = el.getBoundingClientRect();
      for (let fy = 0.92; fy > 0.05; fy -= 0.04) for (const fx of [0.5, 0.3, 0.7, 0.15, 0.85]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (y < 0 || y > innerHeight - 90) continue;
        const h = document.elementFromPoint(x, y);
        if (h && h.closest("[data-drop]") === el && !h.closest("[data-ev],[data-rsz],input,.tblock,.more,button")) return [x, y, el.dataset.drop]; }
      return null; };
    const els = [...document.querySelectorAll("#view [data-drop]")].filter(el => el.getBoundingClientRect().width > 20);
    let a = null, b = null;
    for (const el of els) { const p = free(el); if (!p) continue; if (!a) { a = p; continue } if (p[2] > a[2] && (!b || p[2] > b[2])) { b = p; if (els.indexOf(el) - els.findIndex(x => x.dataset.drop === a[2]) >= 2) break } }
    return { a, b, title: document.getElementById("title").textContent + document.getElementById("kw").textContent };
  });
  if (!pts.a || !pts.b) { check(`${v}: freie Stellen gefunden`, false); await pg.context().close(); continue; }
  const [x0, y0] = pts.a, [x1, y1] = pts.b;
  await T("touchStart", [[x0, y0]]); await pg.waitForTimeout(450);
  for (let i = 1; i <= 10; i++) await T("touchMove", [[x0 + (x1 - x0) * i / 10, y0 + (y1 - y0) * i / 10]]);
  const marked = await pg.evaluate(() => document.querySelectorAll("#view .rsel").length);
  await T("touchEnd", []); await pg.waitForTimeout(500);
  const r = await pg.evaluate(() => ({ open: !document.getElementById("ev-scrim").hidden, ad: document.getElementById("ev-allday").checked,
    d: document.getElementById("ev-date").value, ed: document.getElementById("ev-edate").value, left: document.querySelectorAll("#view .rsel").length,
    title: document.getElementById("title").textContent + document.getElementById("kw").textContent }));
  check(`${v}: Tage werden beim Ziehen markiert`, marked >= 2, `markiert: ${marked}`);
  check(`${v}: neuer Termin geht auf`, r.open);
  check(`${v}: ganztägig von ${pts.a[2]} bis ${pts.b[2]}`, r.ad && r.d === pts.a[2] && r.ed === pts.b[2], JSON.stringify(r));
  check(`${v}: Markierung verschwindet, kein Blättern`, r.left === 0 && r.title === pts.title, JSON.stringify(r));
  // kurzes Antippen bleibt wie bisher (eintägiger Termin mit Uhrzeit)
  await closeAll(pg); await pg.waitForTimeout(200);
  await tap(pg, x0, y0); await pg.waitForTimeout(400);
  const q = await pg.evaluate(() => ({ open: !document.getElementById("ev-scrim").hidden, ad: document.getElementById("ev-allday").checked }));
  check(`${v}: kurz antippen = normaler Termin`, q.open && !q.ad, JSON.stringify(q));
  check(`${v}: keine JS-Fehler`, !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}

// Geburtstage fallen auf: eigene Farbe, 🎂, abschaltbar
{
  console.log("\nGeburtstage");
  const pg = await fresh("tiles");
  const r = await pg.evaluate(() => {
    const b = [...document.querySelectorAll(".ev.bd")];
    const chip = b[0], cs = chip && getComputedStyle(chip);
    return { n: b.length, cake: !!(chip && chip.querySelector(".cake")), white: !!cs && cs.backgroundImage.includes("gradient"), mark: !!document.querySelector(".dh .bdmark"), other: [...document.querySelectorAll(".ev:not(.bd)")].some(x => /Geburtstag/.test(x.textContent)) };
  });
  check("Geburtstag hervorgehoben (Farbe, fett, 🎂)", r.n >= 1 && r.cake && r.white && r.mark && !r.other, JSON.stringify(r));
  const pink = await pg.evaluate(() => { const k = window._K; const c = k.S.cals[0]; c.color = "#d6336c"; const e = k.S.ev.find(x => /Geburtstag/.test(x.title)); e.cal = c.id; e.color = undefined; return [k.colOf(e), c.color]; });
  check("Geburtstag hebt sich vom gleichfarbigen Kalender ab", pink[0] !== pink[1] && pink[0] !== "#e8467c", JSON.stringify(pink));
  // Geburtstag mit Uhrzeit steht trotzdem oben als Ganztages-Eintrag
  const top = await pg.evaluate(() => { const k = window._K; const e = k.S.ev.find(x => /Geburtstag/.test(x.title)); e.allDay = false; e.start = "15:30"; e.end = "16:30"; k.render(); const el = document.querySelector(".ev.bd"); return !!(el && el.closest(".allday")); });
  check("Geburtstag mit Uhrzeit steht oben als Ganztages-Eintrag", top);
  // Termin öffnen, Farbauswahl auf: Knöpfe unten bleiben sichtbar
  await tapEl(pg, await pg.$(".ev.bd")); await pg.waitForTimeout(500);
  await pg.evaluate(() => document.getElementById("pk-colbtn").click()); await pg.waitForTimeout(400);
  const fit = await pg.evaluate(() => { const pk = document.getElementById("peek"), b = document.getElementById("pk-edit"); if (pk.hidden) return "zu"; const r = pk.getBoundingClientRect(), q = b.getBoundingClientRect(); return q.bottom <= r.bottom + 1 && q.height > 20 && document.querySelector(".pk-head").classList.contains("bd") ? "ok" : JSON.stringify([r.bottom, q.bottom, q.height]); });
  check("Geöffneter Geburtstag: Glitzer-Kopf, nichts abgeschnitten", fit === "ok", fit);
  await closeAll(pg);
  await pg.evaluate(() => { const c = document.getElementById("set-bd"); c.checked = false; c.dispatchEvent(new Event("change")); });
  await pg.waitForTimeout(200);
  const off = await pg.evaluate(() => document.querySelectorAll(".ev.bd").length);
  check("Hervorhebung abschaltbar", off === 0, String(off));
  await pg.evaluate(() => { const c = document.getElementById("set-bd"); c.checked = true; c.dispatchEvent(new Event("change")); });
  check("Geburtstage: keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
  for (const v of ["month", "grid", "work"]) {
    const q = await fresh(v);
    const n = await q.evaluate(() => document.querySelectorAll(".ev.bd").length);
    check(`${v}: Geburtstag hervorgehoben`, n >= 1 && !q.errors.length, n + " " + q.errors.join(" | "));
    await q.context().close();
  }
}

// Kategorien, ganztägig sperren, Verschieben in den Kacheln
console.log("Kategorien, ganztägige Sperre, Verschieben in Kacheln");
{
  const pg = await fresh("tiles");
  await pg.evaluate(() => { const K = window._K, S = K.S; S.set.tfit = 2; const p = S.cals.find(c => !c.ro && c.id !== "plan").id;
    S.ev.push({ id: "tCF", cal: p, title: "crossfitt", date: "2026-10-09", start: "10:00", end: "11:00", allDay: false, loc: "", notes: "", remind: 15, color: "#9333ea" });
    S.ev.push({ id: "tAD", cal: p, title: "Lernblock", date: "2026-10-06", allDay: true, start: "", end: "", loc: "", notes: "", remind: 15 });
    S.v7 = 0; K.save(); });
  await pg.reload(); await pg.waitForTimeout(700);
  const cf = await pg.evaluate(() => { const K = window._K, e = K.S.ev.find(x => x.id === "tCF"); return [e.cat, K.colOf(e)]; });
  check("ähnlicher Titel bekommt die Kategorie (crossfitt → CrossFit)", cf[0] === "k-crossfit" && cf[1] === "#0e9aa7", JSON.stringify(cf));
  check("ganztägiger Termin sperrt den Tag in der Kachel", await pg.evaluate(() => !!document.querySelector('[data-drop="2026-10-06"] .evlist .adblk')));
  // neuer Termin mit einem Tipp auf «Arbeit»
  await pg.click('[data-new="2026-10-06"]'); await pg.waitForTimeout(400);
  check("keine Zeile mit alten Terminen", await pg.evaluate(() => !document.getElementById("ev-quick")));
  check("Knopf «Lernen ZHAW» ist ganz sichtbar", await pg.evaluate(() => { const r = document.querySelector('[data-evcat="k-lernen"]').getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth; }));
  await pg.click('[data-evcat="k-lernen"]'); await pg.waitForTimeout(150);
  check("«Lernen ZHAW» füllt den Titel", await pg.evaluate(() => document.getElementById("ev-title").value === "Lernen ZHAW"));
  if (process.env.SHOT) await pg.screenshot({ path: process.env.SHOT });
  await pg.click('[data-evcat="k-arbeit"]'); await pg.waitForTimeout(150);
  const w = await pg.evaluate(() => [document.getElementById("ev-title").value, document.getElementById("ev-warn").textContent]);
  check("Kategorie füllt den Titel", w[0] === "Arbeit", w[0]);
  check("Warnung bei ganztägig belegtem Tag", /ganztägig/.test(w[1]), w[1]);
  await pg.click("#ev-form .btn.primary"); await pg.waitForTimeout(400);
  const ne = await pg.evaluate(() => { const K = window._K, e = K.S.ev.find(x => x.title === "Arbeit" && x.date === "2026-10-06"); return e && [e.cat, K.colOf(e)]; });
  check("gespeicherter Termin hat die Kategorie-Farbe", ne && ne[0] === "k-arbeit" && ne[1] === "#12a150", JSON.stringify(ne));
  // Farbe der Kategorie ändern: alle Termine ändern mit
  await pg.evaluate(() => { const K = window._K; K.S.cats.find(k => k.id === "k-crossfit").color = "#2b8bd8"; K.render(); });
  check("Kategorie-Farbe ändert alle Termine", await pg.evaluate(() => window._K.colOf(window._K.S.ev.find(x => x.id === "tCF")) === "#2b8bd8"));
  // In den Kacheln lange drücken und auf einen anderen Tag ziehen: Tag UND Uhrzeit ändern sich
  await closeAll(pg); await pg.evaluate(() => window._K.render()); await pg.waitForTimeout(300);
  const pos = await pg.evaluate(() => { const b = document.querySelector('#view [data-ev="tCF"]'); b.scrollIntoView({ block: "center" }); const r = b.getBoundingClientRect(), t = document.querySelector('#view [data-drop="2026-10-08"] .evlist').getBoundingClientRect();
    return [r.x + 10, r.y + 5, t.x + t.width / 2, t.y + t.height * 0.75]; });
  const cdp = await pg.context().newCDPSession(pg); const T = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await T("touchStart", pos[0], pos[1]); await pg.waitForTimeout(550);
  for (let i = 1; i <= 10; i++) { await T("touchMove", pos[0] + (pos[2] - pos[0]) * i / 10, pos[1] + (pos[3] - pos[1]) * i / 10); await pg.waitForTimeout(25); }
  await T("touchEnd"); await pg.waitForTimeout(400);
  const mv = await pg.evaluate(() => { const e = window._K.S.ev.find(x => x.id === "tCF"); return [e.date, e.start, e.end]; });
  check("Kacheln: Termin lässt sich auf anderen Tag und andere Zeit ziehen", mv[0] === "2026-10-08" && mv[1] !== "10:00" && window_dur(mv) === 60, JSON.stringify(mv));
  // Update von 0.8.8: Knopf kommt genau einmal dazu, eigene ZHAW-Kategorie bleibt allein, gelöscht bleibt gelöscht
  const upd = async f => { await pg.evaluate(f); await pg.reload(); await pg.waitForTimeout(500); return pg.evaluate(() => window._K.S.cats.map(k => k.name).join()); };
  check("Update ergänzt «Lernen ZHAW»", await upd(() => { const K = window._K; K.S.cats = K.S.cats.filter(k => k.id !== "k-lernen"); delete K.S.v8; K.save(); }) === "Arbeit,Privat,CrossFit,Lernen ZHAW");
  check("gelöschter Knopf kommt nicht zurück", await upd(() => { const K = window._K; K.S.cats = K.S.cats.filter(k => k.id !== "k-lernen"); K.save(); }) === "Arbeit,Privat,CrossFit");
  check("eigene ZHAW-Kategorie wird nicht verdoppelt", await upd(() => { const K = window._K; K.S.cats.push({ id: "kx", name: "ZHAW lernen", color: "#7b4fd6" }); delete K.S.v8; K.save(); }) === "Arbeit,Privat,CrossFit,ZHAW lernen");
  check("keine JS-Fehler", !pg.errors.length, pg.errors.join(" | "));
  await pg.context().close();
}
function window_dur(m) { const f = x => +x.slice(0, 2) * 60 + +x.slice(3); return f(m[2]) - f(m[1]); }

await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
