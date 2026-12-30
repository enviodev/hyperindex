import { expect, test } from "vitest";
import { PlainPicture, readShader } from "./run-shader.ts";

test("a shader comes to what a graphics card makes of it", () => {
  const { run } = readShader(/* glsl */ `
    #define TWICE(x) ((x) * 2.0)
    #define ROUNDS 4
    varying vec2 vUv;
    uniform sampler2D tDots;
    uniform mat3 uTurn;
    struct Lamp { vec3 color; float reach; };
    float bright(float level) { return level * 0.5; }
    float bright(vec3 color) { return dot(color, vec3(1.0)); }
    void split(in vec2 both, out float one, inout float other) { one = both.x; other += both.y; }
    void main() {
      float sum = 0.0;
      for (int i = 0; i < ROUNDS; i++) { if (i == 1) continue; sum += float(i); }
      float left, right = 10.0;
      split(vUv, left, right);
      Lamp lamp;
      lamp.color = vec3(1.0, 2.0, 3.0);
      lamp.color.zx *= vec2(2.0, 5.0);
      #ifdef HAS_TWO
        lamp.reach = TWICE(sum);
      #else
        lamp.reach = 0.0;
      #endif
      vec3 turned = uTurn * vec3(1.0, 0.0, 0.0);
      gl_FragColor = vec4(lamp.color, lamp.reach) + vec4(left, right, bright(2.0), bright(lamp.color));
      if (7 / 2 == 3 && texture2D(tDots, vUv).g > 0.5) gl_FragColor.xy += turned.yz;
    }`, { HAS_TWO: "" });
  // Columns stand one after the other: the first of them is where x goes.
  const given = { vUv: [0.25, 0.75], tDots: new PlainPicture(0, 1, 0, 1), uTurn: [[0, 100, 200], [0, 0, 0], [0, 0, 0]] };
  expect(run(given)!["gl_FragColor"]).toEqual([5 + 0.25 + 100, 2 + 10.75 + 200, 6 + 1, 10 + 13]);
});
