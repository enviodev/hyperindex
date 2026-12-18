import { vendorViem } from "../../build-envio/src/vendor-viem.ts";

// Vendors viem into envio/viem and builds the addon once, before the workers
// start, and points them at it.
export default async () => {
  await vendorViem();
  await import("envio/viem/native.js");
};
