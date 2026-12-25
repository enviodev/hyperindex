import * as THREE from "three";
import type { Services } from "../services.ts";
import { TODAY } from "../story/today-lines.ts";
import { measure } from "../together/measure.ts";
import { sharePicture, type Outcome } from "../together/sharing.ts";
import { openTape, questionFor, type TodaysQuestion, todayFor } from "../together/todays-question.ts";
import { drawTodaysBox, isOver, textFor } from "../together/todays-result.ts";
import { scrapWithPictures } from "../world/workshop.ts";
import { TodaysBox, deskLeaf } from "./todays-box.ts";
import { TodaysMachine } from "./todays-machine.ts";

/** Where its leaf is, from the end of the desk, and where the box stands on that. */
const LEAF = { width: 0.3, depth: 0.3 };
const BOX_AT = { x: 0.155, turn: -0.5 };

const isPhone = () => matchMedia("(pointer: coarse)").matches && typeof navigator.canShare === "function";
const wordsFor = (outcome: Outcome): string => ({ copied: TODAY.copied, shared: TODAY.shared, saved: TODAY.saved, shown: "", cancelled: "" })[outcome];

/** Today's box, and the machine with today's question in it. The box and what has become of it are kept in the save. */
export class TodaysCorner {
  /** The leaf and the box on it. Its left edge is the end of the desk. */
  readonly group = new THREE.Group();
  readonly box: TodaysBox;
  machine: TodaysMachine;
  private readonly services: Services;
  private readonly spoken = document.createElement("p");
  private file: File | null = null;
  /** Another day has begun, and its machine is being made. */
  isRenewing = false;

  /** Null when the tape can't be fetched, or has nothing for this date. Then there is no box, and nobody misses one. */
  static async load(services: Services): Promise<TodaysCorner | null> {
    try {
      const question = await questionFor(todayFor(new Date()), await openTape());
      if (!question) return null;
      const { tries, count } = TodaysCorner.had(services, question);
      const marks = tries.map((index) => index === question.right);
      const [machine, box, leaf] = await Promise.all([TodaysCorner.machineFor(services, question, () => corner), TodaysBox.load(marks, count), deskLeaf(LEAF.width, LEAF.depth)]);
      const corner: TodaysCorner = new TodaysCorner(services, machine, box, leaf);
      return corner;
    } catch (error) {
      console.warn("There is no box today.", error);
      return null;
    }
  }
  private static had({ save: { data } }: Services, { today }: TodaysQuestion): { tries: readonly number[]; count: number } {
    return { tries: data.box?.day === today ? data.box.tries : [], count: data.boxes.length };
  }
  private static machineFor(services: Services, question: TodaysQuestion, corner: () => TodaysCorner): Promise<TodaysMachine> {
    return TodaysMachine.load(services.audio, question, TodaysCorner.had(services, question), { tried: (tries) => corner().keep(tries), show: () => corner().show(), keep: () => corner().keepPicture() }, { isCalm: services.gfx.reducedMotion, isPhone: isPhone() });
  }
  private constructor(services: Services, machine: TodaysMachine, box: TodaysBox, leaf: THREE.Group) {
    [this.services, this.machine, this.box] = [services, machine, box];
    box.group.position.set(BOX_AT.x, 0, 0);
    box.group.rotation.y = BOX_AT.turn;
    this.group.add(leaf, box.group);
    document.querySelector("#spoken")?.append(this.spoken);
    this.draw();
  }

  /** In the save from the moment that a block is in, so that opening the page again gives nobody a fourth go. */
  private keep(tries: readonly number[]): void {
    const { save } = this.services;
    const { today } = this.machine.question;
    save.data.box = { day: today, tries: [...tries] };
    if (isOver(this.machine.marks) && !save.data.boxes.includes(today)) save.data.boxes.push(today);
    save.write();
    this.readOut();
    this.draw();
  }
  /** For those who have it read to them. The machine can be played with the keys 1 to 4. */
  readOut(): void {
    const { question, marks } = this.machine;
    const last = this.services.save.data.box?.tries.at(-1);
    this.spoken.textContent = isOver(marks) ? question.truth : `${question.about}. ${question.ask} ${question.choices.map(({ word }, i) => `${i + 1}: ${word}.`).join(" ")} ${marks.length > 0 && last !== undefined ? question.choices[last]!.hint : ""}`;
  }
  /** What the box says about today changes only once the machine has been put down. */
  putDown(): void {
    this.box.show(this.machine.marks, this.services.save.data.boxes.length);
  }

  /** Ready beforehand: a browser that waits for a picture forgets that anything was pressed. */
  private draw(): void {
    const { machine: { marks, question }, services } = this;
    if (!isOver(marks)) return;
    // Not while the machine is still busy with it: this takes a moment.
    setTimeout(() => drawTodaysBox({ today: question.today, marks, address: services.together.addressToRead }).toBlob((blob) => blob && (this.file = new File([blob], `todays-box-${question.today}.png`, { type: "image/png" })), "image/png"), 0);
  }
  private get text(): string {
    return textFor(this.machine.question.today, this.machine.marks);
  }
  private async show(): Promise<string> {
    const { together } = this.services;
    measure({ what: "shared-box" });
    return wordsFor(await (isPhone() && this.file && navigator.canShare({ files: [this.file] }) ? sharePicture({ file: this.file, words: { url: together.todaysLink, text: this.text } }) : together.sendToday(this.text)));
  }
  private async keepPicture(): Promise<string> {
    return this.file ? wordsFor(await sharePicture({ file: this.file, words: { url: this.services.together.todaysLink, text: this.text } })) : "";
  }

  /** Midnight has been since: there is another question. Resolves with whether the machine is another one now. */
  async renew(): Promise<boolean> {
    const today = todayFor(new Date());
    if (today === this.machine.question.today) return false;
    this.isRenewing = true;
    try {
      const question = await questionFor(today, await openTape());
      if (!question) return false;
      const machine = await TodaysCorner.machineFor(this.services, question, () => this);
      this.machine.dispose();
      this.machine = machine;
      this.file = null;
      this.putDown();
      return true;
    } catch (error) {
      console.warn("The next box hasn't come yet.", error);
      return false;
    } finally {
      this.isRenewing = false;
    }
  }
  dispose(): void {
    this.spoken.remove();
    this.machine.dispose();
    scrapWithPictures(this.group);
  }
}
