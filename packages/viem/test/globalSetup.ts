// Builds the addon once, before the workers start, and points them at it.
export default async () => {
  await import("envio/viem/native.js");
};
