const CHOSEONG = [
  "ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ", "ㅅ",
  "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ",
];

const CHOSEONG_INDEX = new Map<string, number>(CHOSEONG.map((ch, i) => [ch, i]));

const JUNGSEONG_START = 0x314f;
const JUNGSEONG_END = 0x3163;
const SYLLABLE_BASE = 0xac00;

const CHOSEONG_TO_JONGSEONG = new Map<number, number>([
  [0, 1], [1, 2], [2, 4], [3, 7], [5, 8], [6, 16], [7, 17], [9, 19],
  [10, 20], [11, 21], [12, 22], [14, 23], [15, 24], [16, 25], [17, 26], [18, 27],
]);

const JONGSEONG_TO_CHOSEONG = new Map<number, number>(
  Array.from(CHOSEONG_TO_JONGSEONG, ([l, t]) => [t, l]),
);

const COMPOUND_VOWELS = new Map<number, number>([
  [(8 << 5) | 0, 9],
  [(8 << 5) | 1, 10],
  [(8 << 5) | 20, 11],
  [(13 << 5) | 4, 14],
  [(13 << 5) | 5, 15],
  [(13 << 5) | 20, 16],
  [(18 << 5) | 20, 19],
]);

const SPLIT_VOWELS = new Map<number, number>([
  [9, 8], [10, 8], [11, 8],
  [14, 13], [15, 13], [16, 13],
  [19, 18],
]);

const COMPOUND_JONGSEONG = new Map<number, number>([
  [(1 << 5) | 9, 3],
  [(4 << 5) | 12, 5],
  [(4 << 5) | 18, 6],
  [(8 << 5) | 0, 9],
  [(8 << 5) | 6, 10],
  [(8 << 5) | 7, 11],
  [(8 << 5) | 9, 12],
  [(8 << 5) | 16, 13],
  [(8 << 5) | 17, 14],
  [(8 << 5) | 18, 15],
  [(17 << 5) | 9, 18],
]);

const SPLIT_JONGSEONG = new Map<number, [number, number]>([
  [3, [1, 9]],
  [5, [4, 12]],
  [6, [4, 18]],
  [9, [8, 0]],
  [10, [8, 6]],
  [11, [8, 7]],
  [12, [8, 9]],
  [13, [8, 16]],
  [14, [8, 17]],
  [15, [8, 18]],
  [18, [17, 9]],
]);

function jungseongIndex(ch: string): number | undefined {
  if (ch.length !== 1) return undefined;
  const code = ch.charCodeAt(0);
  return code >= JUNGSEONG_START && code <= JUNGSEONG_END ? code - JUNGSEONG_START : undefined;
}

function jungseongChar(v: number): string {
  return String.fromCharCode(JUNGSEONG_START + v);
}

function composeSyllable(l: number, v: number, t: number): string {
  return String.fromCharCode(SYLLABLE_BASE + (l * 21 + v) * 28 + t);
}

export function isHangulJamo(ch: string): boolean {
  return CHOSEONG_INDEX.has(ch) || jungseongIndex(ch) !== undefined;
}

export interface HangulStep {
  commit: string | null;
  composing: string | null;
}

type State =
  | { kind: "empty" }
  | { kind: "consonant"; l: number }
  | { kind: "vowel"; v: number }
  | { kind: "syllable"; l: number; v: number; t: number };

export class HangulComposer {
  private state: State = { kind: "empty" };

  isComposing(): boolean {
    return this.state.kind !== "empty";
  }

  flush(): string | null {
    const current = this.currentText();
    this.state = { kind: "empty" };
    return current;
  }

  feed(ch: string): HangulStep {
    const c = CHOSEONG_INDEX.get(ch);
    if (c !== undefined) return this.feedConsonant(c);
    const v = jungseongIndex(ch);
    if (v !== undefined) return this.feedVowel(v);
    return { commit: null, composing: null };
  }

  backspace(): string | null {
    switch (this.state.kind) {
      case "empty":
        return null;
      case "consonant":
        this.state = { kind: "empty" };
        return null;
      case "vowel": {
        const prev = SPLIT_VOWELS.get(this.state.v);
        if (prev !== undefined) {
          this.state = { kind: "vowel", v: prev };
          return jungseongChar(prev);
        }
        this.state = { kind: "empty" };
        return null;
      }
      case "syllable": {
        const { l, v, t } = this.state;
        if (t > 0) {
          const split = SPLIT_JONGSEONG.get(t);
          const nextT = split ? split[0] : 0;
          this.state = { kind: "syllable", l, v, t: nextT };
          return composeSyllable(l, v, nextT);
        }
        const prevV = SPLIT_VOWELS.get(v);
        if (prevV !== undefined) {
          this.state = { kind: "syllable", l, v: prevV, t: 0 };
          return composeSyllable(l, prevV, 0);
        }
        this.state = { kind: "consonant", l };
        return CHOSEONG[l]!;
      }
    }
  }

  private currentText(): string | null {
    switch (this.state.kind) {
      case "empty":
        return null;
      case "consonant":
        return CHOSEONG[this.state.l]!;
      case "vowel":
        return jungseongChar(this.state.v);
      case "syllable":
        return composeSyllable(this.state.l, this.state.v, this.state.t);
    }
  }

  private feedConsonant(c: number): HangulStep {
    switch (this.state.kind) {
      case "empty":
        this.state = { kind: "consonant", l: c };
        return { commit: null, composing: CHOSEONG[c]! };
      case "consonant": {
        const commit = CHOSEONG[this.state.l]!;
        this.state = { kind: "consonant", l: c };
        return { commit, composing: CHOSEONG[c]! };
      }
      case "vowel": {
        const commit = jungseongChar(this.state.v);
        this.state = { kind: "consonant", l: c };
        return { commit, composing: CHOSEONG[c]! };
      }
      case "syllable": {
        const { l, v, t } = this.state;
        if (t === 0) {
          const nextT = CHOSEONG_TO_JONGSEONG.get(c);
          if (nextT !== undefined) {
            this.state = { kind: "syllable", l, v, t: nextT };
            return { commit: null, composing: composeSyllable(l, v, nextT) };
          }
          this.state = { kind: "consonant", l: c };
          return { commit: composeSyllable(l, v, 0), composing: CHOSEONG[c]! };
        }
        const compound = COMPOUND_JONGSEONG.get((t << 5) | c);
        if (compound !== undefined) {
          this.state = { kind: "syllable", l, v, t: compound };
          return { commit: null, composing: composeSyllable(l, v, compound) };
        }
        this.state = { kind: "consonant", l: c };
        return { commit: composeSyllable(l, v, t), composing: CHOSEONG[c]! };
      }
    }
  }

  private feedVowel(v2: number): HangulStep {
    switch (this.state.kind) {
      case "empty":
        this.state = { kind: "vowel", v: v2 };
        return { commit: null, composing: jungseongChar(v2) };
      case "consonant": {
        const { l } = this.state;
        this.state = { kind: "syllable", l, v: v2, t: 0 };
        return { commit: null, composing: composeSyllable(l, v2, 0) };
      }
      case "vowel": {
        const combined = COMPOUND_VOWELS.get((this.state.v << 5) | v2);
        if (combined !== undefined) {
          this.state = { kind: "vowel", v: combined };
          return { commit: null, composing: jungseongChar(combined) };
        }
        const commit = jungseongChar(this.state.v);
        this.state = { kind: "vowel", v: v2 };
        return { commit, composing: jungseongChar(v2) };
      }
      case "syllable": {
        const { l, v, t } = this.state;
        if (t === 0) {
          const combined = COMPOUND_VOWELS.get((v << 5) | v2);
          if (combined !== undefined) {
            this.state = { kind: "syllable", l, v: combined, t: 0 };
            return { commit: null, composing: composeSyllable(l, combined, 0) };
          }
          this.state = { kind: "vowel", v: v2 };
          return { commit: composeSyllable(l, v, 0), composing: jungseongChar(v2) };
        }
        const split = SPLIT_JONGSEONG.get(t);
        if (split) {
          const [stayT, nextL] = split;
          this.state = { kind: "syllable", l: nextL, v: v2, t: 0 };
          return {
            commit: composeSyllable(l, v, stayT),
            composing: composeSyllable(nextL, v2, 0),
          };
        }
        const nextL = JONGSEONG_TO_CHOSEONG.get(t)!;
        this.state = { kind: "syllable", l: nextL, v: v2, t: 0 };
        return {
          commit: composeSyllable(l, v, 0),
          composing: composeSyllable(nextL, v2, 0),
        };
      }
    }
  }
}
