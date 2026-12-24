// When two requests are made in the same moment, the library glues them together and sends them as one packet. Telegram's
// entrance for web pages reads one request from each packet and leaves the other lying there until the next packet comes.
// From then on every answer on that connection is one step late, for ever, and it adds up. Measured on a real account:
// 0.1 s for a small file became 1.6 s, and later 12 s. Here every request waits until the one before it is on its way.
// Added while building, the package itself stays as it is. A new version without this line stops the build.
const WRITE = '  async write(frame) {\n'
export function oneByOne(code: string): string {
  if (code.split(WRITE).length !== 2) throw new Error('@fuman/io has changed, check mtcute-patch.ts')
  return code.replace(WRITE, () => `  write(frame) {
    const turn = (this.before ?? Promise.resolve()).then(() => this.writeOne(frame))
    this.before = turn.catch(() => {})
    return turn
  }
  async writeOne(frame) {
`)
}
