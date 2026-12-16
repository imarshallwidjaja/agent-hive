export class PreviewQueue {
  private pending: string[] = [];

  add(file: string) {
    this.pending.push(file);
  }

  next() {
    return this.pending.shift();
  }
}
