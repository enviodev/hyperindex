import * as THREE from "three";

/** What there is all around to light things and to be mirrored: colours from straight up to straight down, brighter than 1 where it shines. */
export function gradientSky(stops: readonly (readonly [height: number, color: string, power: number])[], glow?: { color: string; power: number; turn: number; height: number }): THREE.DataTexture {
  const [width, height] = [64, 32];
  const data = new Float32Array(width * height * 4);
  const colors = stops.map(([at, color, power]) => ({ at, color: new THREE.Color(color).multiplyScalar(power) }));
  const shine = glow && new THREE.Color(glow.color).multiplyScalar(glow.power);
  const color = new THREE.Color();
  for (let y = 0; y < height; y++) {
    const up = (y / (height - 1)) * 2 - 1;
    const next = colors.findIndex(({ at }) => at >= up);
    const [below, above] = [colors[Math.max(0, next - 1)]!, colors[next < 0 ? colors.length - 1 : next]!];
    for (let x = 0; x < width; x++) {
      color.lerpColors(below.color, above.color, above.at === below.at ? 0 : (up - below.at) / (above.at - below.at));
      if (glow && shine) {
        const across = Math.abs(((x / width - glow.turn + 1.5) % 1) - 0.5) * 2;
        const near = Math.exp(-((across / 0.13) ** 2) - ((up - glow.height) / 0.3) ** 2);
        color.add(shine.clone().multiplyScalar(near));
      }
      data.set([color.r, color.g, color.b, 1], (y * width + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.FloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
