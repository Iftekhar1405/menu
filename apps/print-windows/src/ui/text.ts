import type { AppView } from "../app/view";

/**
 * Every word the app shows. Hindi keeps the words a kitchen already uses in
 * English — KOT, printer, PC, online.
 */
const en = {
  title: "KOT Printer",
  otherLanguage: "हिन्दी",

  working: "Working",
  offline: "No internet. Trying again by itself.",
  printerProblem: "The printer has a problem",
  notConnected: "Not connected to a shop",
  noPrinter: "No printer chosen yet",

  pairTitle: "Connect this PC to your shop",
  pairHow: "On the web, open Settings → Printing and press “Add a printer PC”. Type the code you see there.",
  pairLabel: "Code",
  pairButton: "Connect",
  pairing: "Connecting…",
  removed: "This PC was removed from the shop. Connect it again to print KOTs here.",

  setupTitle: "Choose the kitchen printer",
  setupPrinter: "Printer",
  setupChoose: "Choose a printer…",
  setupNetwork: "Network printer (by its address)",
  setupAddress: "Printer's IP address",
  setupPort: "Port",
  setupWidth: "Paper width",
  setupTest: "Test print",
  setupSave: "Save",
  setupCancel: "Cancel",
  setupBusy: "Sending…",
  setupMissing: "Choose a printer first",
  setupNoAddress: "Type the printer's IP address",
  setupTestDone: "Sent. Check that a test ticket came out, and that its lines fit the paper.",
  setupTestUnsure: "The test ticket may not have come out: {why}",
  setupTestFailed: "The test ticket did not print: {why}",
  setupSignedIn: "Someone must be signed in to Windows on this PC for KOTs to print.",
  setupPaper: "If the printer runs out of paper, this app may not notice. Keep an eye on the roll.",

  change: "Change",
  paper: "{width} mm paper",
  notPrinted: "Did not print",
  recent: "Recent KOTs",
  nothingYet: "KOTs appear here when an order is accepted.",
  kot: "KOT {number}",
  cancellation: "Cancellation, KOT {number}",
  bill: "Bill {number}",
  table: "Table {table}",
  again: "Print again",
  tooOld: "Too old to print by itself",

  statePrinting: "Printing",
  stateQueued: "Waiting for the printer",
  statePrinted: "Sent to printer",
  stateFailed: "Not printed",
  stateUncertain: "May not have printed",
  stateCancelled: "Cancelled before printing",

  damaged: "This PC lost its record of printed KOTs. A few may print again, marked as possible duplicates.",
  ok: "OK",
  updateNeeded: "This app is old and will update by itself soon. Leave the PC on.",
  keepsRunning: "You can close this window. KOTs keep printing.",
  version: "Version {version}",

  alertFailed: "{ticket} did not print",
  alertUnsure: "{ticket} may not have printed",
  alertStopped: "The KOT printer stopped",

  trayOpen: "Open",
  trayQuit: "Quit",
  quitAsk: "Quit the KOT printer?",
  quitWarning: "KOTs will not print on this PC until the app is opened again.",
  quitYes: "Quit",
  quitNo: "Keep it running",

  errorOffline: "Could not reach the server. Check this PC's internet.",
  errorPort: "The port must be between 1 and 65535",
  errorOther: "Something went wrong. Try again.",
};

export type TextKey = keyof typeof en;

const hi: Record<TextKey, string> = {
  title: "KOT प्रिंटर",
  otherLanguage: "English",

  working: "काम कर रहा है",
  offline: "इंटरनेट नहीं है। अपने आप दोबारा कोशिश हो रही है।",
  printerProblem: "प्रिंटर में दिक़्क़त है",
  notConnected: "किसी दुकान से जुड़ा नहीं है",
  noPrinter: "अभी कोई प्रिंटर नहीं चुना है",

  pairTitle: "इस PC को अपनी दुकान से जोड़िए",
  pairHow: "वेब पर Settings → Printing खोलिए और “Add a printer PC” दबाइए। वहाँ जो कोड दिखे, उसे यहाँ लिखिए।",
  pairLabel: "कोड",
  pairButton: "जोड़िए",
  pairing: "जोड़ रहे हैं…",
  removed: "यह PC दुकान से हटा दिया गया है। यहाँ KOT छापने के लिए इसे दोबारा जोड़िए।",

  setupTitle: "किचन का प्रिंटर चुनिए",
  setupPrinter: "प्रिंटर",
  setupChoose: "प्रिंटर चुनिए…",
  setupNetwork: "नेटवर्क प्रिंटर (पते से)",
  setupAddress: "प्रिंटर का IP पता",
  setupPort: "पोर्ट",
  setupWidth: "काग़ज़ की चौड़ाई",
  setupTest: "टेस्ट प्रिंट",
  setupSave: "सेव कीजिए",
  setupCancel: "रहने दीजिए",
  setupBusy: "भेज रहे हैं…",
  setupMissing: "पहले प्रिंटर चुनिए",
  setupNoAddress: "प्रिंटर का IP पता लिखिए",
  setupTestDone: "भेज दिया। देखिए कि टेस्ट टिकट निकला या नहीं, और उसकी लाइनें काग़ज़ में पूरी आईं या नहीं।",
  setupTestUnsure: "हो सकता है टेस्ट टिकट न निकला हो: {why}",
  setupTestFailed: "टेस्ट टिकट नहीं छपा: {why}",
  setupSignedIn: "KOT छपने के लिए इस PC पर Windows में किसी का साइन-इन रहना ज़रूरी है।",
  setupPaper: "प्रिंटर का काग़ज़ ख़त्म हो जाए तो हो सकता है ऐप को पता न चले। रोल पर नज़र रखिए।",

  change: "बदलिए",
  paper: "{width} mm काग़ज़",
  notPrinted: "ये नहीं छपे",
  recent: "हाल के KOT",
  nothingYet: "ऑर्डर स्वीकार होते ही KOT यहाँ दिखेंगे।",
  kot: "KOT {number}",
  cancellation: "कैंसल, KOT {number}",
  bill: "बिल {number}",
  table: "टेबल {table}",
  again: "दोबारा छापिए",
  tooOld: "पुराना हो गया, अपने आप नहीं छपेगा",

  statePrinting: "छप रहा है",
  stateQueued: "प्रिंटर का इंतज़ार",
  statePrinted: "प्रिंटर को भेजा",
  stateFailed: "नहीं छपा",
  stateUncertain: "शायद नहीं छपा",
  stateCancelled: "छपने से पहले कैंसल",

  damaged: "इस PC से छपे हुए KOT का रिकॉर्ड खो गया। कुछ KOT दोबारा छप सकते हैं, उन पर डुप्लीकेट की चेतावनी होगी।",
  ok: "ठीक है",
  updateNeeded: "यह ऐप पुराना है और जल्द ही अपने आप अपडेट होगा। PC चालू रखिए।",
  keepsRunning: "यह विंडो बंद कर सकते हैं। KOT छपते रहेंगे।",
  version: "वर्शन {version}",

  alertFailed: "{ticket} नहीं छपा",
  alertUnsure: "{ticket} शायद नहीं छपा",
  alertStopped: "KOT प्रिंटर रुक गया",

  trayOpen: "खोलिए",
  trayQuit: "बंद कीजिए",
  quitAsk: "KOT प्रिंटर बंद करें?",
  quitWarning: "जब तक ऐप दोबारा नहीं खुलता, इस PC पर KOT नहीं छपेंगे।",
  quitYes: "बंद कीजिए",
  quitNo: "चालू रहने दीजिए",

  errorOffline: "सर्वर से बात नहीं हो पाई। इस PC का इंटरनेट देखिए।",
  errorPort: "पोर्ट 1 से 65535 के बीच होना चाहिए",
  errorOther: "कुछ गड़बड़ हुई। दोबारा कोशिश कीजिए।",
};

export type Lang = "en" | "hi";
export const text: Record<Lang, Record<TextKey, string>> = { en, hi };

export function say(lang: Lang, key: TextKey, gaps: Record<string, string | number> = {}): string {
  return text[lang][key].replace(/\{(\w+)\}/g, (whole, name: string) => String(gaps[name] ?? whole));
}

/** The reasons that the print core, Windows and the server give, all in English. */
const reasons: [RegExp, string][] = [
  [/^The printer "(.*)" is not installed on this PC$/, "“$1” प्रिंटर इस PC पर इंस्टॉल नहीं है"],
  [/^Windows could not open the printer "(.*)" (\(.*\))$/, "Windows “$1” प्रिंटर को खोल नहीं पाया $2"],
  [/^Could not reach the printer at (.*)$/, "$1 पर प्रिंटर नहीं मिला"],
  [/^The printer at (\S+) .*$/, "$1 वाला प्रिंटर बीच में रुक गया"],
  [/^The printer is not responding$/, "प्रिंटर जवाब नहीं दे रहा"],
  [/^Removed from the printer's queue$/, "प्रिंटर की कतार से हटा दिया गया"],
  [/^It left the printer's queue while nobody was watching$/, "प्रिंटर की कतार से निकल गया, छपा या नहीं पता नहीं"],
  [/^The PC stopped while this was printing$/, "छपते समय PC बंद हो गया"],
  [/^Taken out of a stuck printer queue$/, "प्रिंटर की अटकी हुई कतार से निकाला गया"],
  [/^This PC could not read its record of tickets$/, "यह PC अपने टिकटों का रिकॉर्ड नहीं पढ़ पाया"],
  [/^This PC lost its record of the ticket$/, "इस PC से टिकट का रिकॉर्ड खो गया"],
  [/^This PC was offline for too long$/, "यह PC बहुत देर तक ऑफ़लाइन था"],
  [/^Windows did not accept the ticket (\(.*\))$/, "Windows ने टिकट नहीं लिया $1"],
  [/^Windows stopped taking the ticket halfway (\(.*\))$/, "Windows बीच में रुक गया $1"],
  [/^Windows printing (did not answer|stopped unexpectedly)$/, "Windows की प्रिंटिंग ने जवाब नहीं दिया"],
  [/^Windows did not say what became of it$/, "Windows ने नहीं बताया कि क्या हुआ"],
  [/^That code is wrong or has expired\..*$/, "कोड सही नहीं है या पुराना हो गया है। Settings → Printing से नया कोड लीजिए।"],
  [/^Too many wrong codes\..*$/, "कई बार ग़लत कोड डाला गया। दस मिनट बाद कोशिश कीजिए।"],
];

export function explain(lang: Lang, why: string): string {
  if (lang === "en") return why;
  const found = reasons.find(([is]) => is.test(why));
  return found ? why.replace(found[0], found[1]) : why;
}

export type Tone = "ok" | "offline" | "problem";

/** The one line that sums it all up, the same in the window and the tray. */
export function headline(lang: Lang, v: AppView): { tone: Tone; words: string } {
  const t = text[lang];
  if (v.screen === "pair") return { tone: "offline", words: t.notConnected };
  if (v.screen === "setup") return { tone: "offline", words: t.noPrinter };
  if (v.status === "printer-problem") return { tone: "problem", words: t.printerProblem };
  if (v.status === "working") return { tone: "ok", words: t.working };
  return { tone: "offline", words: t.offline };
}

/** What a ticket is called, by its type. */
export const TICKET = { kot: "kot", void: "cancellation", bill: "bill" } as const;
