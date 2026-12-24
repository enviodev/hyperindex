import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "@fontsource/courier-prime/400.css";
import "@fontsource/courier-prime/700.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/patrick-hand/400.css";
import "./ui/style.css";
import { frontDoor } from "./together/front-door.ts";

void frontDoor(() => import("./game.ts"));
