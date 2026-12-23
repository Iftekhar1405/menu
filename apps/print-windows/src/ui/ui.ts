import type { TicketUpdate } from "@menu/print-agent";
import type { JobRow, PrinterInput } from "@menu/shared";
import type { Answer, Bridge, Shown } from "../bridge";
import { explain, headline, say, text, type Lang, type TextKey } from "./text";

const app = (window as unknown as { app: Bridge }).app;
const at = (id: string) => document.getElementById(id)!;

type Props = Partial<Record<"class" | "id" | "type" | "value" | "name" | "role" | "placeholder" | "maxlength" | "inputmode" | "autocomplete" | "spellcheck", string>> & {
  onclick?: () => void;
  onsubmit?: () => void;
};
/** Text only ever goes in as text, wherever it came from. */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...inside: (Node | string | null)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "onclick") el.addEventListener("click", v as () => void);
    else if (k === "onsubmit") el.addEventListener("submit", (e) => (e.preventDefault(), (v as () => void)()));
    else el.setAttribute(k, v as string);
  }
  el.append(...inside.filter((x) => x !== null));
  return el;
}

let now: Shown;
/** The printer form, opened from the running screen, or kept open while testing. */
let choosing = false;
/** What the current screen was built for. */
let built = "";
let refresh = () => {};

const t = (key: TextKey, gaps?: Record<string, string | number>) => say(now.lang, key, gaps);

function why(a: Extract<Answer<unknown>, { ok: false }>): string {
  if (a.code === "offline") return t("errorOffline");
  if (a.code === "bad-port") return t("errorPort");
  if (a.code === "removed") return t("removed");
  return a.message ? explain(now.lang, a.message) : t("errorOther");
}

/** A line under a form saying how it went, read aloud when it changes. */
function saying() {
  const el = h("p", { class: "said", role: "status" });
  return {
    el,
    say(words: string, problem = false) {
      el.className = problem ? "said problem" : "said";
      el.textContent = words;
    },
  };
}

function pairScreen() {
  const code = h("input", { class: "code", maxlength: "20", autocomplete: "off", spellcheck: "false", placeholder: "ABCD-2345" });
  const go = h("button", { class: "main" }, t("pairButton"));
  const said = saying();
  async function connect() {
    if (!code.value.trim()) return code.focus();
    go.disabled = true;
    said.say(t("pairing"));
    const a = await app.pair(code.value);
    go.disabled = false;
    if (a.ok) return;
    said.say(why(a), true);
    code.select();
  }
  at("screen").replaceChildren(
    h("form", { class: "stack", onsubmit: () => void connect() },
      now.view.status === "unpaired" ? h("p", { class: "note" }, t("removed")) : null,
      h("h1", {}, t("pairTitle")),
      h("p", { class: "muted" }, t("pairHow")),
      h("label", {}, t("pairLabel"), code),
      go,
      said.el,
    ),
  );
  code.focus();
  refresh = () => {};
}

/** Listed by Windows, but they print to a file or a screen. */
const NOT_PAPER = /pdf|xps|onenote|fax/i;
const NETWORK = "\0network";

function setupScreen() {
  const was = now.view.printer;
  const list = h("select", {}, h("option", { value: "" }, t("setupChoose")));
  const address = h("input", { autocomplete: "off", spellcheck: "false", placeholder: "192.168.1.50" });
  const port = h("input", { inputmode: "numeric", maxlength: "5", value: "9100" });
  const byAddress = h("div", { class: "address" }, h("label", {}, t("setupAddress"), address), h("label", {}, t("setupPort"), port));
  const widths = ([80, 58] as const).map((mm) => ({ mm, box: h("input", { type: "radio", name: "width" }) }));
  for (const w of widths) w.box.checked = w.mm === (was?.paperWidth ?? 80);
  const test = h("button", { type: "button", onclick: () => void tryOut() }, t("setupTest"));
  const save = h("button", { class: "main" }, t("setupSave"));
  const said = saying();

  if (was?.transport === "network") {
    const cut = was.address!.lastIndexOf(":");
    address.value = was.address!.slice(0, cut);
    port.value = was.address!.slice(cut + 1);
  }
  const showAddress = () => void (byAddress.hidden = list.value !== NETWORK);
  list.addEventListener("change", showAddress);
  void app.printers().then((a) => {
    const found = a.ok ? a.value : [];
    const paper = found.filter((p) => !NOT_PAPER.test(p.name));
    const rest = found.filter((p) => NOT_PAPER.test(p.name));
    list.append(...[...paper, ...rest].map((p) => h("option", { value: p.name }, p.name)), h("option", { value: NETWORK }, t("setupNetwork")));
    if (was) list.value = was.transport === "network" ? NETWORK : was.name;
    else list.value = paper.find((p) => p.isDefault)?.name ?? "";
    if (list.selectedIndex < 0) list.value = "";
    showAddress();
    if (!a.ok) said.say(why(a), true);
  });
  showAddress();

  /** Null, having said why, when it is not filled in. */
  function filledIn(): PrinterInput | null {
    const paperWidth = widths.find((w) => w.box.checked)!.mm;
    if (!list.value) return said.say(t("setupMissing"), true), list.focus(), null;
    if (list.value !== NETWORK) return { name: list.value, transport: "windows", paperWidth };
    const host = address.value.trim();
    if (!/^[\w.-]{1,253}$/.test(host)) return said.say(t("setupNoAddress"), true), address.focus(), null;
    if (!/^\d{1,5}$/.test(port.value.trim())) return said.say(t("errorPort"), true), port.focus(), null;
    return { name: host, transport: "network", address: `${host}:${port.value.trim()}`, paperWidth };
  }
  async function keep(): Promise<boolean> {
    const p = filledIn();
    if (!p) return false;
    test.disabled = save.disabled = true;
    said.say(t("setupBusy"));
    const a = await app.setPrinter(p);
    if (!a.ok) said.say(why(a), true);
    test.disabled = save.disabled = false;
    return a.ok;
  }
  async function tryOut() {
    // Choosing a printer ends the setup, but the person is still looking.
    choosing = true;
    if (!(await keep())) return;
    test.disabled = save.disabled = true;
    said.say(t("setupBusy"));
    const a = await app.test();
    test.disabled = save.disabled = false;
    if (!a.ok) said.say(why(a), true);
    else if (a.value.state === "refused") said.say(t("setupTestFailed", { why: explain(now.lang, a.value.error) }), true);
    else if (a.value.state === "uncertain") said.say(t("setupTestUnsure", { why: explain(now.lang, a.value.error) }), true);
    else said.say(t("setupTestDone"));
  }
  async function done() {
    choosing = true;
    if (!(await keep())) return;
    choosing = false;
    render();
  }
  at("screen").replaceChildren(
    h("form", { class: "stack", onsubmit: () => void done() },
      h("h1", {}, t("setupTitle")),
      h("label", {}, t("setupPrinter"), list),
      byAddress,
      h("fieldset", {}, h("legend", {}, t("setupWidth")),
        h("div", { class: "choices" }, ...widths.map((w) => h("label", {}, w.box, `${w.mm} mm`)))),
      h("div", { class: "buttons" }, test, save,
        was ? h("button", { type: "button", class: "quiet", onclick: () => ((choosing = false), render()) }, t("setupCancel")) : null),
      said.el,
      h("p", { class: "muted small" }, t("setupSignedIn")),
      h("p", { class: "muted small" }, t("setupPaper")),
    ),
  );
  refresh = () => {};
}

const states: Record<TicketUpdate["status"], [TextKey, string]> = {
  printing: ["statePrinting", "offline"],
  queued: ["stateQueued", "offline"],
  printed: ["statePrinted", "ok"],
  failed: ["stateFailed", "problem"],
  uncertain: ["stateUncertain", "problem"],
  cancelled: ["stateCancelled", "muted"],
};

function runningScreen() {
  const box = h("div");
  at("screen").replaceChildren(box);
  const pressed = new Set<string>();

  function ticket(j: JobRow, state: Node, reason: string | null) {
    const again = h("button", { class: "small", onclick: () => void press() }, t("again"));
    again.disabled = pressed.has(j.eventId);
    async function press() {
      pressed.add(j.eventId);
      again.disabled = true;
      const a = await app.printAgain(j.eventId);
      pressed.delete(j.eventId);
      again.disabled = false;
      if (!a.ok) said.say(why(a), true);
    }
    const time = new Date(j.at).toLocaleTimeString(now.lang === "hi" ? "hi-IN" : "en-IN", { hour: "numeric", minute: "2-digit" });
    return h("li", { class: "row" },
      h("div", {},
        h("div", {}, h("strong", {}, t(j.type === "void" ? "cancellation" : "kot", { number: j.kotNumber })), ` · ${t("table", { table: j.tableLabel })} · ${time}`),
        h("div", { class: "small" }, state, reason ? h("span", { class: "muted" }, ` · ${reason}`) : null)),
      again);
  }
  const word = (key: TextKey, tone: string) => h("span", { class: `word ${tone}` }, t(key));
  const said = saying();

  refresh = () => {
    const v = now.view;
    const { tone, words } = headline(now.lang, v);
    // Whoever is reading keeps their place, and the button under a finger stays.
    const had = document.activeElement?.closest("li, .card")?.getAttribute("data-key");
    const because = (e: string | null) => (e ? explain(now.lang, e) : null);
    const late = v.missed.map((j) => ({ j, state: word("tooOld", "problem"), key: j.eventId }));
    const bad = v.failed.map((j) => ({ j, state: word("stateFailed", "problem"), key: j.eventId }));
    const above = new Set([...late, ...bad].map((x) => x.key));
    const lines = (rows: { j: JobRow; state: Node }[]) => rows.map(({ j, state }) => {
      const li = ticket(j, state, because(j.error));
      li.setAttribute("data-key", j.eventId);
      return li;
    });
    const recent = v.recent.filter((r) => !above.has(r.eventId)).map((r) => ({ j: r, state: word(...states[r.status]) }));
    box.replaceChildren(
      ...[
        v.journalDamaged ? h("p", { class: "note" }, h("button", { class: "small", onclick: () => void app.dismissNotice() }, t("ok")), t("damaged")) : null,
        v.updateNeeded ? h("p", { class: "note" }, t("updateNeeded")) : null,
        h("div", { class: "card", role: "status" },
          h("div", { class: `state ${tone}` }, h("span", {}, words)),
          v.status === "printer-problem" && v.detail ? h("p", { class: "small muted" }, explain(now.lang, v.detail)) : null),
        h("div", { class: "card row" },
          h("div", {}, h("div", {}, v.printer?.name ?? ""), h("div", { class: "small muted" }, t("paper", { width: v.printer?.paperWidth ?? "" }))),
          h("button", { class: "small", onclick: () => ((choosing = true), render()) }, t("change"))),
        said.el,
        ...(late.length + bad.length ? [h("h2", {}, t("notPrinted")), h("ul", { class: "bad" }, ...lines([...bad, ...late]))] : []),
        h("h2", {}, t("recent")),
        recent.length ? h("ul", {}, ...lines(recent)) : h("p", { class: "card empty muted" }, t("nothingYet")),
      ].filter((x) => x !== null),
    );
    if (had) box.querySelector<HTMLElement>(`[data-key="${CSS.escape(had)}"] button`)?.focus();
  };
}

function render() {
  const { view: v, lang } = now;
  if (v.screen === "pair") choosing = false;
  const screen = v.screen === "running" && choosing ? "setup" : v.screen;
  const other: Lang = lang === "en" ? "hi" : "en";
  document.documentElement.lang = lang;
  document.title = text[lang].title;
  const key = `${screen}|${lang}|${screen === "pair" ? v.status : ""}`;
  if (key !== built) {
    built = key;
    at("top").replaceChildren(h("strong", {}, v.stationName ?? t("title")),
      h("button", { class: "small", onclick: () => void app.setLanguage(other) }, t("otherLanguage")));
    at("foot").replaceChildren(h("span", {}, screen === "running" ? t("keepsRunning") : ""), h("span", {}, t("version", { version: v.version })));
    if (screen === "pair") pairScreen();
    else if (screen === "setup") setupScreen();
    else runningScreen();
  }
  refresh();
}

app.onView((s) => {
  now = s;
  render();
});
