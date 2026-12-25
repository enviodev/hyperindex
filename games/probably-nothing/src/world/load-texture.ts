import * as THREE from "three";
import { download } from "../engine/download.ts";

/** A picture for a surface. Three's own loader waits for ever on a line that hangs. */
export async function loadTexture(address: string): Promise<THREE.Texture> {
  const url = URL.createObjectURL(await (await download(address)).blob());
  try {
    return await new THREE.TextureLoader().loadAsync(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}
