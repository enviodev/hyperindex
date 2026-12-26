import { expect } from "vitest";
import { check } from "./check.ts";
import { difference } from "./measure.ts";

/** Everything here goes wrong on purpose, on a page that is all right without it. */
check("the checks themselves see what is wrong", async (game) => {
  const [before, still] = [await game.picture("before"), await game.picture("a moment later")];
  await game.page.evaluate(() => {
    document.body.insertAdjacentHTML("beforeend", `<p id="covered" style="position:fixed;top:0;left:0;z-index:9;margin:0">Can you read this?</p><div style="position:fixed;inset:0;z-index:10;background:#123"></div>`);
    setTimeout(() => {
      throw new Error("on purpose");
    }, 100);
    console.warn("on purpose");
    void fetch("http://nobody.invalid/asks").catch(() => {});
    void fetch("./nothing-here.json");
  });
  await game.step(0.2);
  const covered = await game.coveredWords("#covered");
  const empty = await game.picture("an empty page");
  await game.pressButton(/START/);
  const findings = game.findings.splice(0).map(({ wrong }) => wrong.replace(/\n[^]*|localhost:\d+/g, "").replace(/ \(net::[^)]*\)|: <div[^]*/g, ""));
  const changed = await Promise.all([difference(before, still), difference(before, empty)]);
  expect({ covered, findings: findings.sort(), standsStill: changed[0] < 0.01, isAnotherPicture: changed[1] > 0.1 }).toEqual({
    covered: ["Can", "you", "read", "this?"],
    findings: [
      "A file isn't there (404): http:///nothing-here.json",
      "An error in the page: Error: on purpose",
      "The button \"/START/\" can't be pressed in its middle",
      // Its policy doesn't let the page ask anybody else.
      "The console says (error): Connecting to 'http://nobody.invalid/asks' violates the following Content Security Policy directive: \"connect-src 'self' blob: data:\". The action has been blocked.",
      "The console says (error): Fetch API cannot load http://nobody.invalid/asks. Refused to connect because it violates the document's Content Security Policy.",
      "The console says (warning): on purpose",
      "The picture \"an empty page\" is all one colour.",
    ],
    standsStill: true,
    isAnotherPicture: true,
  });
}, { hands: ["mouse"] });
