import { everybodysJar, holeInTheJar } from "./everybodys-jar.ts";
import { forSafekeeping, givenBack } from "./given-back.ts";
import type { SightList } from "./list.ts";
import { leftAsItWas, ONE_NOTEBOOK, oneNotebook, rubbedOut, TWO_NOTEBOOKS } from "./two-notebooks.ts";

export const dao: SightList = {
  wears: ["rescuer"],
  sights: [
    { hall: 3, side: 1, x: 2.14, turn: 0.2, seenFrom: 5.8, load: everybodysJar },
    { hall: 8, side: 1, x: 1.94, seenFrom: 6.2, load: holeInTheJar },
    { hall: 14, side: 1, x: 2.12, turn: 0.2, load: forSafekeeping },
    { hall: ONE_NOTEBOOK, side: 1, x: 2.05, turn: 0.25, load: oneNotebook },
    { hall: TWO_NOTEBOOKS, side: 1, x: 2.07, turn: 0.25, load: leftAsItWas },
    { hall: TWO_NOTEBOOKS, side: -1, x: 2.26, turn: 0.25, load: rubbedOut },
    { hall: 34, side: 1, x: 2.05, turn: 0.2, load: givenBack },
  ],
};
