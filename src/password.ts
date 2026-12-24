// How long would guessing take somebody who copied the locked data and can try day and night? A lock that is slow to
// open only helps when the password is not one of the first things to be tried.
const COMMON = ('password passwort passcode secret admin administrator root login user guest test master welcome hello letmein iloveyou love lovely sunshine princess dragon monkey football cricket baseball superman batman shadow killer freedom whatever ' +
  'google facebook telegram whatsapp youtube instagram microsoft windows apple android iphone samsung github drive pocketdrive pocket cloud storage backup files private family internet computer laptop mobile phone ' +
  'bangladesh bangla dhaka chittagong sylhet khulna rajshahi allah bismillah muhammad mohammad islam india pakistan amar sonar tomake bhalobashi valobashi ' +
  'summer winter spring autumn january february march april june july august september october november december monday friday sunday abc qwe asd zxc one two three four five').split(' ').sort((a, b) => b.length - a.length)
const ROWS = ['abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '01234567890', '1qaz2wsx3edc4rfv5tgb6yhn7ujm', '147258369'].flatMap(r => [r, [...r].reverse().join('')])
const LEET: Record<string, string> = { '@': 'a', 4: 'a', 0: 'o', 1: 'i', '!': 'i', 3: 'e', $: 's', 5: 's', 7: 't' }

/** About how many yes-or-no questions it takes to guess this. */
export function strength(password: string): number {
  const s = password.normalize('NFKC').toLowerCase(), plain = [...s].map(c => LEET[c] ?? c).join('')
  let bits = 0
  for (let i = 0; i < s.length;) {
    let same = 1
    while (s[i + same] === s[i]) same++
    const row = Math.max(...ROWS.map((r) => { const at = r.indexOf(s[i]); let n = at < 0 ? 0 : 1; while (n && at + n < r.length && r[at + n] === s[i + n]) n++; return n }))
    const word = COMMON.find(w => s.startsWith(w, i) || plain.startsWith(w, i))?.length ?? 0
    let again = 0
    while (again < i && i + again < s.length && s.slice(0, i).includes(s.slice(i, i + again + 1))) again++
    const most = Math.max(same > 2 ? same : 0, row > 2 ? row : 0, word, again > 2 ? again : 0)
    if (most) { bits += word === most ? 8 : 5; i += most; continue }
    if (/^(19|20)\d\d/.test(s.slice(i))) { bits += 6; i += 4; continue }
    const run = /^[a-z]+/.exec(s.slice(i))?.[0] ?? ''
    if (run.length > 2) {
      // Letters that read like a word are guessed as a word, mixed ones letter by letter.
      const vowels = run.replace(/[^aeiouy]/g, '').length / run.length, spoken = vowels >= 0.2 && vowels <= 0.7 && !/[^aeiouy]{4}/.test(run) && !/.[A-Z]/.test(password.slice(i, i + run.length))
      bits += spoken ? Math.min(run.length * 3, 13 * Math.ceil(run.length / 8)) : run.length * 4.7
      i += run.length
    } else { bits += /[a-z]/.test(s[i]) ? 4.7 : /\d/.test(s[i]) ? 3.3 : s[i] === ' ' ? 1 : 4.5; i++ }
  }
  return bits
}
export const PASSWORD_MIN = 12
/** Enough for many years, even against a rack of graphics cards. */
const ENOUGH = 50
/** What is wrong with a new password, or nothing. */
export const weak = (a: string, b: string): string | undefined =>
  a.length < PASSWORD_MIN ? `The password needs at least ${PASSWORD_MIN} characters`
  : strength(a) < ENOUGH ? 'This password is too easy to guess. Use 4 or more words that do not belong together, or a longer mix of letters and numbers.'
  : a !== b ? 'The two passwords are not the same' : undefined
