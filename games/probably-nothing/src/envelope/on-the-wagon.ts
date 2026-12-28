import * as THREE from "three";
import { approach } from "../engine/math.ts";
import { markMoving } from "../engine/raytrace-surface.ts";
import { FONTS } from "../engine/text.ts";
import type { Grip } from "../play/hands.ts";
import { catShape } from "../play/machines/cat-box.ts";
import { yamShape } from "../play/machines/yam-button.ts";
import type { Ride } from "../ride/ride.ts";
import { Label, PAINT, put, scrap, turned, Workbench } from "../world/workshop.ts";
import { EnvelopeModel } from "./envelope-model.ts";
import type { Journey } from "./journey.ts";

/** Metres from the seat of the duck. */
const ENVELOPE_AT = { wide: new THREE.Vector3(-0.235, -0.012, 0.05), narrow: new THREE.Vector3(-0.02, -0.29, 0.36) };
const KITTEN_AT = new THREE.Vector3(0.155, -0.012, -0.03);
export const ENVELOPE_SIZE = 0.9;
const COMES_BACK = 7;

/** The envelope beside the duck, or what there is in its place: a slip of paper, or a pot with a yam in it. */
export class OnTheWagon {
  /** It lies on a tray at the moment. */
  isAway = true;
  /** Her mother has it, and the cat has gone in with it. */
  isHandedOver = false;
  private readonly spot = new THREE.Group();
  private readonly envelope: EnvelopeModel;
  private readonly pot: THREE.Group;
  private readonly yam: THREE.Group;
  private readonly price: Label;
  private readonly kitten: THREE.Group;
  private readonly grip: Grip;
  private readonly ride: Ride;
  private readonly journey: Journey;
  private written = -1;

  static async load(ride: Ride, journey: Journey, onOut: () => void): Promise<OnTheWagon> {
    const [envelope, pot, yam, kitten] = await Promise.all([
      EnvelopeModel.load(),
      new Workbench("a pot for a yam").add("paint", put(turned(0.1, 0.075, 0.12, 28), 0, 0.06, 0), PAINT.red, 0.3).add("felt", put(turned(0.09, 0.09, 0.01, 24), 0, 0.118, 0), "#5a3a2a").glue(),
      yamShape(),
      catShape("#f0913f"),
    ]);
    return new OnTheWagon(ride, journey, { envelope, pot, yam, kitten }, onOut);
  }
  private constructor(ride: Ride, journey: Journey, { envelope, pot, yam, kitten }: { envelope: EnvelopeModel; pot: THREE.Group; yam: THREE.Group; kitten: THREE.Group }, onOut: () => void) {
    [this.ride, this.journey, this.envelope, this.pot, this.yam, this.kitten] = [ride, journey, envelope, pot, yam, kitten];
    this.price = new Label([{ text: " ", size: 60 }], 0.17, 0.075, { background: "#fff6df", ink: "#3a2536" }, 0.45);
    this.price.mesh.position.set(0, 0.052, 0.103);
    yam.rotation.set(0, 0, Math.PI / 2 - 0.2);
    yam.position.y = 0.19;
    pot.add(yam, this.price.mesh);
    this.spot.add(envelope.group, pot);
    this.spot.scale.setScalar(0.001);
    kitten.scale.setScalar(0.62);
    kitten.rotation.y = -0.3;
    for (const object of [this.spot, kitten]) {
      markMoving(object);
      ride.cart.wagon.body.add(object);
    }
    this.grip = { id: "yam-pot", verb: "press", on: this.spot, object: pot, radius: 0.12, isWhole: true, owner: "wagon", enabled: false, onPress: onOut };
    ride.hands.add(this.grip);
  }
  /** Where it is, for whoever takes it from here. */
  get at(): THREE.Vector3 {
    return this.spot.getWorldPosition(new THREE.Vector3());
  }
  update(dt: number): void {
    const { ride, journey, spot, pot, envelope, kitten } = this;
    const { position: seat } = ride.cart.wagon.anchors.perch;
    spot.position.copy(seat).add(ENVELOPE_AT[ride.isNarrow ? "narrow" : "wide"]);
    kitten.position.copy(seat).add(KITTEN_AT);
    kitten.visible = journey.hasKitten && !this.isHandedOver;
    spot.scale.setScalar(Math.max(0.001, approach(spot.scale.x, this.isAway ? 0 : ENVELOPE_SIZE, this.isAway ? 30 : COMES_BACK, dt)));
    const { yam } = journey;
    pot.visible = yam !== null;
    envelope.group.visible = yam === null;
    this.grip.enabled = yam !== null && !yam.isBroken && !this.isAway;
    if (yam) this.grow(yam, dt);
    else if (journey.atShop > 0 && journey.inEnvelope === 0) envelope.showSlip();
    else envelope.write(journey.inEnvelope);
  }
  private grow({ stake, worth, isBroken }: NonNullable<Journey["yam"]>, dt: number): void {
    const { yam } = this;
    yam.scale.setScalar(approach(yam.scale.x, isBroken ? 0.5 : 0.7 + (worth / stake - 1) * 0.75, 4, dt));
    yam.rotation.z = approach(yam.rotation.z, isBroken ? 0.1 : Math.PI / 2 - 0.2, 3, dt);
    if (this.written === worth) return;
    this.written = worth;
    this.price.write([{ text: `$${worth}`, size: 72, font: FONTS.hand, weight: 400, color: isBroken ? "#b3261e" : "#1f6d3a" }]);
  }
  dispose(): void {
    this.ride.hands.remove(this.grip);
    this.envelope.dispose();
    for (const object of [this.spot, this.kitten]) {
      object.removeFromParent();
      scrap(object);
    }
  }
}
