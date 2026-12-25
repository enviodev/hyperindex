import { ARRIVAL } from "../story/card-words.ts";
import { CardPage } from "./card-page.ts";
import type { LinkId } from "./words.ts";

const silent = { scrape() {}, unfold() {}, key() {}, tear() {} };

/** The card that a link led to, before anything else is loaded. Nothing is heard yet: a browser only allows that after a press. */
export class Arrival {
  private readonly page: CardPage;

  constructor(id: LinkId, press: () => void) {
    this.page = new CardPage({ card: id, comes: "lying", on: null, start: { text: id === "today" ? ARRIVAL.openBox : ARRIVAL.play, press, below: ARRIVAL.from }, over: "color", url: location.href, audio: silent });
  }
  show(takesFocus: boolean): void {
    this.page.lay(takesFocus);
  }
  isLoading(): void {
    this.page.sayOnStart(ARRIVAL.loading, true);
  }
  hasFailed(): void {
    this.page.sayOnStart(ARRIVAL.again, false);
  }
  leave(): Promise<void> {
    return this.page.dismiss();
  }
}
