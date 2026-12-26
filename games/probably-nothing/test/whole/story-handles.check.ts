// One plain click or tap, and it happens: nobody has to find out that a handle wants to be pulled.
import { expect } from "vitest";
import { check } from "./check.ts";
import type { Seen, WholeGame } from "./driver.ts";
import { Player } from "./story.ts";

/** A click in the middle of it, as short as anybody's. Tells whether anything has come of it. */
async function answersToOneClick(game: WholeGame, id: string): Promise<boolean> {
  const { pressed } = await game.state();
  const at = await game.reachFor(id);
  await game.down(at);
  await game.step(0.07);
  await game.up();
  await game.step(0.6);
  return (await game.state()).pressed.slice(pressed.length).includes(id);
}
const signOf = ({ things }: Seen): string[] => things.map(({ id }) => id).filter((id) => ["go", "stop", "back"].includes(id)).sort();

check("GO, STOP, BACK and TOOT answer to one plain click, and only what does something can be pressed", async (game) => {
  const player = new Player(game);
  await player.start();
  const nobody = await player.look(2);
  const answers: Record<string, boolean> = {};
  for (const id of ["whistle", "go"]) answers[id] = await answersToOneClick(game, id);
  const rolling = await player.look(3);
  answers["stop"] = await answersToOneClick(game, "stop");
  const stopped = await player.look(2);
  answers["back"] = await answersToOneClick(game, "back");
  const back = await player.until("the start again", ({ wagon }) => wagon?.speed === 0, { seconds: 30 });
  answers["television"] = await answersToOneClick(game, "television");
  const settings = await player.look(1);
  expect({
    answers,
    waited: { speed: nobody.wagon!.speed, signs: signOf(nobody) },
    rolling: { isRolling: rolling.wagon!.speed > 2, signs: signOf(rolling) },
    stopped: { speed: stopped.wagon!.speed, signs: signOf(stopped), hasSettings: stopped.wagon!.isPaused, isShort: stopped.wagon!.toGo < nobody.wagon!.toGo },
    isBack: back.wagon!.toGo > nobody.wagon!.toGo,
    hasSettings: settings.wagon!.isPaused,
  }).toEqual({
    answers: { whistle: true, go: true, stop: true, back: true, television: true },
    waited: { speed: 0, signs: ["back", "go"] },
    rolling: { isRolling: true, signs: ["back", "go", "stop"] },
    stopped: { speed: 0, signs: ["back", "go"], hasSettings: false, isShort: true },
    isBack: true,
    hasSettings: true,
  });
}, { address: "?ride=genesis", drawOneOf: 60 });

check("GO goes to the next stop and stands there, and is in the picture as soon as it is time for it", async (game) => {
  const player = new Player(game);
  await player.start();
  const stands: (string | null)[] = [];
  const isGoThere: boolean[] = [];
  for (let i = 0; i < 3; i++) {
    await player.until("GO breathing", ({ things }) => things.some(({ id, isLit }) => id === "go" && isLit), { seconds: 40 });
    // A view that was turned to a scene comes back.
    const { things } = await player.look(1.5);
    isGoThere.push(things.some(({ id, isInPicture }) => id === "go" && isInPicture));
    await game.press("go");
    await player.until("the wagon rolling", ({ wagon }) => wagon!.speed > 1);
    const seen = await player.until("the wagon standing", ({ wagon }) => wagon!.speed === 0, { seconds: 40 });
    await player.look(3);
    await game.picture(`at ${seen.wagon!.standsAt}`);
    stands.push(seen.wagon!.standsAt);
  }
  expect({ stands, isGoThere }).toEqual({ stands: ["scene 3", "scene 5", "scene 7"], isGoThere: [true, true, true] });
}, { address: "?ride=genesis", drawOneOf: 60 });
