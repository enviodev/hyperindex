import "@fontsource/barlow-condensed/600.css";
import "@fontsource/patrick-hand/400.css";
import { cardLettering } from "../../collapse/draw-card.ts";
import type { LinkId } from "../words.ts";
import { upright, wide } from "./paint.ts";

/** `scripts/draw-cards.ts` calls these from outside of the page, so what they give is text. */
export const studio = {
  wide: (id: LinkId) => wide(id).toDataURL("image/png"),
  upright: (id: LinkId, address: string) => {
    const { picture, shine } = upright(id, address);
    return { picture: picture.toDataURL("image/png"), shine: shine.toDataURL("image/png") };
  },
};
Object.assign(window, { studio });
await cardLettering();
document.body.dataset["ready"] = "true";
