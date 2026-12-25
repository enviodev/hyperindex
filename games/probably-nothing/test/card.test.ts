// The card that endings, toys, masks and shops have in common: when it can be pressed, how it leans and turns, what stands on its back, and what happens where a browser refuses something.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { backOf } from "../src/cards/back-words.ts";
import { CardClock } from "../src/cards/card-clock.ts";
import { Leaning } from "../src/cards/leaning.ts";
import { wordsAlong } from "../src/cards/sending.ts";
import { isPretend, LINK_IDS } from "../src/cards/words.ts";
import { ON_A_CARD } from "../src/story/card-words.ts";
import { copyLink, openTab, shareInMenu, sharePicture } from "../src/together/sharing.ts";
import { withCard } from "../src/together/page-head.ts";

// ---- When it opens ----

/** The second at which it can be pressed, and what was heard until then. */
function openedBy(clock: CardClock, presses: readonly number[] = []): { ready: number; heard: string[] } {
  const heard: string[] = [];
  for (let tick = 0; ; tick++) {
    const second = tick / 64;
    if (presses.includes(second)) heard.push(...clock.press());
    if (clock.isReady) return { ready: Math.round(second * 10) / 10, heard };
    heard.push(...clock.advance(1 / 64));
  }
}
test("a new card waits in its wrapper, opens by itself or by a press, and one that is known or lies there has none", () => {
  const open = (comes: "new" | "known" | "lying", isStill: boolean, ...presses: number[]) => openedBy(new CardClock({ comes, isStill }), presses);
  expect({
    byItself: open("new", false),
    pulled: open("new", false, 1),
    pressedBeforeItCame: open("new", false, 0.25),
    pulledAndSkipped: open("new", false, 1, 1.25),
    known: open("known", false),
    lying: open("lying", false),
    withLessMotion: open("new", true).heard,
  }).toEqual({
    byItself: { ready: 4.5, heard: ["comes", "tears"] },
    pulled: { ready: 2.5, heard: ["comes", "tears"] },
    pressedBeforeItCame: { ready: 4.5, heard: ["comes", "tears"] },
    // Not at once, or the press that skipped would be taken for one on a button.
    pulledAndSkipped: { ready: 1.6, heard: ["comes", "tears"] },
    known: { ready: 0.5, heard: ["comes"] },
    lying: { ready: 0, heard: [] },
    withLessMotion: [],
  });
});

// ---- How it is held ----

test("it leans to the pointer and no further than nine degrees, comes to rest, and turns over", () => {
  const after = (isStill: boolean, act: (card: Leaning) => void) => {
    const card = new Leaning(isStill);
    act(card);
    let seconds = 0;
    for (; card.step(1 / 60); ) seconds += 1 / 60;
    return { yaw: Math.round(card.yaw), pitch: Math.round(card.pitch), over: Math.round(card.over), isQuick: seconds < 1 };
  };
  const leaves = (card: Leaning) => {
    card.pointAt(1, 1);
    card.step(0.3);
    card.rest();
  };
  expect({
    pointed: after(false, (card) => card.pointAt(3, -0.5)),
    left: after(false, leaves),
    byKey: after(false, (card) => card.nudge(-1, 0)),
    turned: after(false, (card) => card.turn()),
    still: after(true, (card) => card.pointAt(1, 1)),
    stillTurned: after(true, (card) => card.turn()),
  }).toEqual({
    pointed: { yaw: 9, pitch: 5, over: 0, isQuick: true },
    left: { yaw: 0, pitch: 0, over: 0, isQuick: true },
    byKey: { yaw: -3, pitch: 0, over: 0, isQuick: true },
    turned: { yaw: 0, pitch: 0, over: 180, isQuick: true },
    still: { yaw: 0, pitch: 0, over: 0, isQuick: true },
    stillTurned: { yaw: 0, pitch: 0, over: 180, isQuick: true },
  });
});

// ---- What is written on it and goes along with it ----

test("every back says what is true, what is pretend says so, and none is long", () => {
  const wrong = LINK_IDS.flatMap((id) => {
    const back = backOf(id);
    if (!back) return [];
    const { name, story, really, source, smallPrint } = back;
    const words = [name, ...story, really, smallPrint].join(" ").split(/\s+/).length;
    return [
      ...(name && really && smallPrint ? [] : [`${id} leaves something out`]),
      ...(source && !source.url.startsWith("https://") ? [`${id} leads to ${source.url}`] : []),
      ...(isPretend(id) && !story.includes(ON_A_CARD.pretend) ? [`${id} doesn't say that it is pretend`] : []),
      ...(words > 95 ? [`${id} has ${words} words`] : []),
    ];
  });
  expect(wrong).toEqual([]);
});
test("a post holds the link once and fits, and asks nobody for anything", () => {
  const url = "https://a.page/tin.html";
  const wrong = LINK_IDS.flatMap((id) => [0, 1, 2, 3].flatMap((turn) => {
    const { text, post } = wordsAlong(id, url, turn);
    const sent = new URL(post).searchParams;
    const isRight = text.length > 0 && !text.includes("http") && sent.get("url") === url && !sent.get("text")!.includes(url) && sent.get("text")!.length + 24 <= 280 && !/follow|repost|retweet|giveaway|win /i.test(text);
    return isRight ? [] : [`${id} ${turn}: ${text}`];
  }));
  expect(wrong).toEqual([]);
});

// ---- Where a browser refuses ----

interface Browser {
  /** A phone with a menu for sharing, and what comes of opening it. */
  menu?: () => Promise<void>;
  takesPictures?: boolean;
  copies?: "clipboard" | "by hand" | "never";
  opens?: boolean;
}
/** What was done there, in order. */
function browserThat({ menu, takesPictures = false, copies = "clipboard", opens = true }: Browser): string[] {
  const done: string[] = [];
  const element = (kind: string) => ({ kind, style: {}, textContent: "", value: "", append(...inside: { textContent?: string }[]) {
    for (const one of inside) if (one.textContent) done.push(one.textContent);
  }, setAttribute() {}, addEventListener() {}, select() {}, focus() {}, remove() {}, showModal: () => done.push("held up"), show: () => done.push("held up"), click: () => done.push("downloaded") });
  vi.stubGlobal("navigator", {
    ...(menu && { share: (sent: object) => (done.push(`menu: ${Object.keys(sent).join(" ")}`), menu()), canShare: () => takesPictures }),
    clipboard: { writeText: async (text: string) => {
      if (copies !== "clipboard") throw new DOMException("No", "NotAllowedError");
      done.push(`copied ${text}`);
    } },
  });
  vi.stubGlobal("matchMedia", () => ({ matches: menu !== undefined }));
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", { activeElement: null, body: element("body"), createElement: element, querySelector: () => null, querySelectorAll: () => [], execCommand: () => {
    if (copies === "by hand") done.push("copied by hand");
    return copies === "by hand";
  } });
  vi.stubGlobal("window", { open: () => (opens ? { opener: 1, location: { set href(url: string) { done.push(`opened ${url}`); } } } : null) });
  return done;
}
beforeEach(() => {
  vi.useFakeTimers();
  URL.createObjectURL = () => "blob:card";
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const LINK = { url: "https://a.page/tin.html", text: "The biscuit tin." };
const fails = (name: string) => () => Promise.reject(new DOMException("No", name));

test("the menu of a phone gets the link, and where there is none, it won't open or was closed, that is told", async () => {
  const outcomes = [];
  for (const browser of [{ menu: async () => {} }, { menu: fails("AbortError") }, { menu: fails("NotAllowedError") }, {}]) {
    const done = browserThat(browser);
    outcomes.push([await shareInMenu(LINK), ...done]);
  }
  expect(outcomes).toEqual([["shared", "menu: title text url"], ["cancelled", "menu: title text url"], ["none", "menu: title text url"], ["none"]]);
});
test("a link that the clipboard refuses is copied by hand, or held up", async () => {
  const outcomes = [];
  for (const copies of ["clipboard", "by hand", "never"] as const) {
    const done = browserThat({ copies });
    outcomes.push([await copyLink(LINK.url), done[0]]);
  }
  expect(outcomes).toEqual([["copied", `copied ${LINK.url}`], ["copied", "copied by hand"], ["shown", expect.any(String)]]);
});
test("a picture goes into the menu alone, and is downloaded where the menu takes none", async () => {
  const outcomes = [];
  const file = new File(["card"], "tin.jpg", { type: "image/jpeg" });
  for (const browser of [{ menu: async () => {}, takesPictures: true }, { menu: fails("AbortError"), takesPictures: true }, { menu: async () => {} }, {}]) {
    const done = browserThat(browser);
    outcomes.push([await sharePicture({ file }), ...done]);
  }
  expect(outcomes).toEqual([["shared", "menu: files"], ["cancelled", "menu: files"], ["saved", "downloaded"], ["saved", "downloaded"]]);
});
test("a tab opens, and where it may not its address is held up", () => {
  const outcomes = [true, false].map((opens) => {
    const done = browserThat({ opens });
    return [openTab(LINK.url), done[0]];
  });
  expect(outcomes).toEqual([[true, `opened ${LINK.url}`], [false, expect.any(String)]]);
});

// ---- Whoever opens a link ----

test("the page of a card shows it before any script has run, and says what it is", () => {
  const html = withCard('<html><head></head><body><div id="game"></div></body></html>', "tin");
  expect({ hasPicture: /<img[^>]*cards\/tin-card\.jpg/.test(html), saysWhatItIs: /alt="[^"]{20,}"/.test(html), isBeforeTheGame: html.indexOf("card-before-scripts") < html.indexOf('id="game"') || html.indexOf("card-before-scripts") }).toEqual({ hasPicture: true, saysWhatItIs: true, isBeforeTheGame: true });
});
