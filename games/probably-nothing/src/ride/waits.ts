/** The waits of an ending that somebody may leave before it is over. From then on none of them ends: nothing more is said about a place in the room. */
export class Waits {
  private isLeft = false;
  readonly wait = (seconds: number) => new Promise<void>((done) => setTimeout(() => this.isLeft || done(), seconds * 1000));
  leave(): void {
    this.isLeft = true;
  }
}
