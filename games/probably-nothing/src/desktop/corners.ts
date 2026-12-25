type Corner = readonly [x: number, y: number];
/** From the top left, clockwise. */
export type Corners = readonly [Corner, Corner, Corner, Corner];

/** A CSS transform that puts the corners of a flat picture of `width` by `height` exactly there, as if it hung in the room. Its origin has to be at 0 0. */
export function transformOnto(width: number, height: number, [[x0, y0], [x1, y1], [x2, y2], [x3, y3]]: Corners): string {
  const [dx1, dx2, dy1, dy2] = [x1 - x2, x3 - x2, y1 - y2, y3 - y2];
  const [sx, sy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  const area = dx1 * dy2 - dx2 * dy1;
  const [g, h] = [(sx * dy2 - dx2 * sy) / area, (dx1 * sy - sx * dy1) / area];
  const across = [(x1 - x0 + g * x1) / width, (y1 - y0 + g * y1) / width, 0, g / width];
  const down = [(x3 - x0 + h * x3) / height, (y3 - y0 + h * y3) / height, 0, h / height];
  // Written out, because CSS doesn't read 1e-7 everywhere.
  return `matrix3d(${[...across, ...down, 0, 0, 1, 0, x0, y0, 0, 1].map((each) => each.toFixed(10)).join(",")})`;
}
