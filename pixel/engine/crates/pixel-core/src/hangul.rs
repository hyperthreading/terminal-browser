const CHOSEONG: [char; 19] = [
    'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ',
    'ㅌ', 'ㅍ', 'ㅎ',
];

const JUNGSEONG_START: u32 = 0x314F;
const JUNGSEONG_END: u32 = 0x3163;
const SYLLABLE_BASE: u32 = 0xAC00;

fn choseong_index(c: char) -> Option<u8> {
    CHOSEONG.iter().position(|&ch| ch == c).map(|i| i as u8)
}

fn jungseong_index(c: char) -> Option<u8> {
    let code = c as u32;
    (JUNGSEONG_START..=JUNGSEONG_END)
        .contains(&code)
        .then(|| (code - JUNGSEONG_START) as u8)
}

fn jungseong_char(v: u8) -> char {
    char::from_u32(JUNGSEONG_START + u32::from(v)).expect("valid jungseong index")
}

fn choseong_to_jongseong(l: u8) -> Option<u8> {
    match l {
        0 => Some(1),
        1 => Some(2),
        2 => Some(4),
        3 => Some(7),
        5 => Some(8),
        6 => Some(16),
        7 => Some(17),
        9 => Some(19),
        10 => Some(20),
        11 => Some(21),
        12 => Some(22),
        14 => Some(23),
        15 => Some(24),
        16 => Some(25),
        17 => Some(26),
        18 => Some(27),
        _ => None,
    }
}

fn jongseong_to_choseong(t: u8) -> u8 {
    match t {
        1 => 0,
        2 => 1,
        4 => 2,
        7 => 3,
        8 => 5,
        16 => 6,
        17 => 7,
        19 => 9,
        20 => 10,
        21 => 11,
        22 => 12,
        23 => 14,
        24 => 15,
        25 => 16,
        26 => 17,
        27 => 18,
        _ => unreachable!("simple jongseong index {t}"),
    }
}

fn combine_vowel(v1: u8, v2: u8) -> Option<u8> {
    match (v1, v2) {
        (8, 0) => Some(9),
        (8, 1) => Some(10),
        (8, 20) => Some(11),
        (13, 4) => Some(14),
        (13, 5) => Some(15),
        (13, 20) => Some(16),
        (18, 20) => Some(19),
        _ => None,
    }
}

fn split_compound_vowel(v: u8) -> Option<u8> {
    match v {
        9 | 10 | 11 => Some(8),
        14 | 15 | 16 => Some(13),
        19 => Some(18),
        _ => None,
    }
}

fn combine_jongseong(t1: u8, c2: u8) -> Option<u8> {
    match (t1, c2) {
        (1, 9) => Some(3),
        (4, 12) => Some(5),
        (4, 18) => Some(6),
        (8, 0) => Some(9),
        (8, 6) => Some(10),
        (8, 7) => Some(11),
        (8, 9) => Some(12),
        (8, 16) => Some(13),
        (8, 17) => Some(14),
        (8, 18) => Some(15),
        (17, 9) => Some(18),
        _ => None,
    }
}

fn split_compound_jongseong(t: u8) -> Option<(u8, u8)> {
    match t {
        3 => Some((1, 9)),
        5 => Some((4, 12)),
        6 => Some((4, 18)),
        9 => Some((8, 0)),
        10 => Some((8, 6)),
        11 => Some((8, 7)),
        12 => Some((8, 9)),
        13 => Some((8, 16)),
        14 => Some((8, 17)),
        15 => Some((8, 18)),
        18 => Some((17, 9)),
        _ => None,
    }
}

fn compose_syllable(l: u8, v: u8, t: u8) -> char {
    let code = SYLLABLE_BASE + (u32::from(l) * 21 + u32::from(v)) * 28 + u32::from(t);
    char::from_u32(code).expect("valid Hangul syllable")
}

pub(crate) fn is_jamo(c: char) -> bool {
    choseong_index(c).is_some() || jungseong_index(c).is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct HangulStep {
    pub commit: Option<char>,
    pub composing: Option<char>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
enum State {
    #[default]
    Empty,
    Consonant(u8),
    Vowel(u8),
    Syllable {
        l: u8,
        v: u8,
        t: u8,
    },
}

#[derive(Debug, Clone, Default)]
pub(crate) struct HangulComposer {
    state: State,
}

impl HangulComposer {
    pub(crate) fn reset(&mut self) {
        self.state = State::Empty;
    }

    pub(crate) fn feed(&mut self, ch: char) -> HangulStep {
        if let Some(c) = choseong_index(ch) {
            return self.feed_consonant(c);
        }
        if let Some(v) = jungseong_index(ch) {
            return self.feed_vowel(v);
        }
        HangulStep {
            commit: None,
            composing: None,
        }
    }

    fn feed_consonant(&mut self, c: u8) -> HangulStep {
        match self.state {
            State::Empty => {
                self.state = State::Consonant(c);
                HangulStep {
                    commit: None,
                    composing: Some(CHOSEONG[c as usize]),
                }
            }
            State::Consonant(l) => {
                self.state = State::Consonant(c);
                HangulStep {
                    commit: Some(CHOSEONG[l as usize]),
                    composing: Some(CHOSEONG[c as usize]),
                }
            }
            State::Vowel(v) => {
                self.state = State::Consonant(c);
                HangulStep {
                    commit: Some(jungseong_char(v)),
                    composing: Some(CHOSEONG[c as usize]),
                }
            }
            State::Syllable { l, v, t: 0 } => {
                if let Some(t) = choseong_to_jongseong(c) {
                    self.state = State::Syllable { l, v, t };
                    HangulStep {
                        commit: None,
                        composing: Some(compose_syllable(l, v, t)),
                    }
                } else {
                    self.state = State::Consonant(c);
                    HangulStep {
                        commit: Some(compose_syllable(l, v, 0)),
                        composing: Some(CHOSEONG[c as usize]),
                    }
                }
            }
            State::Syllable { l, v, t } => {
                if let Some(compound) = combine_jongseong(t, c) {
                    self.state = State::Syllable { l, v, t: compound };
                    HangulStep {
                        commit: None,
                        composing: Some(compose_syllable(l, v, compound)),
                    }
                } else {
                    self.state = State::Consonant(c);
                    HangulStep {
                        commit: Some(compose_syllable(l, v, t)),
                        composing: Some(CHOSEONG[c as usize]),
                    }
                }
            }
        }
    }

    fn feed_vowel(&mut self, v2: u8) -> HangulStep {
        match self.state {
            State::Empty => {
                self.state = State::Vowel(v2);
                HangulStep {
                    commit: None,
                    composing: Some(jungseong_char(v2)),
                }
            }
            State::Consonant(l) => {
                self.state = State::Syllable { l, v: v2, t: 0 };
                HangulStep {
                    commit: None,
                    composing: Some(compose_syllable(l, v2, 0)),
                }
            }
            State::Vowel(v1) => {
                if let Some(combined) = combine_vowel(v1, v2) {
                    self.state = State::Vowel(combined);
                    HangulStep {
                        commit: None,
                        composing: Some(jungseong_char(combined)),
                    }
                } else {
                    self.state = State::Vowel(v2);
                    HangulStep {
                        commit: Some(jungseong_char(v1)),
                        composing: Some(jungseong_char(v2)),
                    }
                }
            }
            State::Syllable { l, v, t: 0 } => {
                if let Some(combined) = combine_vowel(v, v2) {
                    self.state = State::Syllable {
                        l,
                        v: combined,
                        t: 0,
                    };
                    HangulStep {
                        commit: None,
                        composing: Some(compose_syllable(l, combined, 0)),
                    }
                } else {
                    self.state = State::Vowel(v2);
                    HangulStep {
                        commit: Some(compose_syllable(l, v, 0)),
                        composing: Some(jungseong_char(v2)),
                    }
                }
            }
            State::Syllable { l, v, t } => {
                if let Some((stay_t, next_l)) = split_compound_jongseong(t) {
                    self.state = State::Syllable {
                        l: next_l,
                        v: v2,
                        t: 0,
                    };
                    HangulStep {
                        commit: Some(compose_syllable(l, v, stay_t)),
                        composing: Some(compose_syllable(next_l, v2, 0)),
                    }
                } else {
                    let next_l = jongseong_to_choseong(t);
                    self.state = State::Syllable {
                        l: next_l,
                        v: v2,
                        t: 0,
                    };
                    HangulStep {
                        commit: Some(compose_syllable(l, v, 0)),
                        composing: Some(compose_syllable(next_l, v2, 0)),
                    }
                }
            }
        }
    }

    pub(crate) fn backspace(&mut self) -> Option<Option<char>> {
        match self.state {
            State::Empty => None,
            State::Consonant(_) => {
                self.state = State::Empty;
                Some(None)
            }
            State::Vowel(v) => {
                if let Some(prev) = split_compound_vowel(v) {
                    self.state = State::Vowel(prev);
                    Some(Some(jungseong_char(prev)))
                } else {
                    self.state = State::Empty;
                    Some(None)
                }
            }
            State::Syllable { l, v, t } if t > 0 => {
                let next_t = split_compound_jongseong(t).map_or(0, |(stay_t, _)| stay_t);
                self.state = State::Syllable { l, v, t: next_t };
                Some(Some(compose_syllable(l, v, next_t)))
            }
            State::Syllable { l, v, t: 0 } => {
                if let Some(prev_v) = split_compound_vowel(v) {
                    self.state = State::Syllable {
                        l,
                        v: prev_v,
                        t: 0,
                    };
                    Some(Some(compose_syllable(l, prev_v, 0)))
                } else {
                    self.state = State::Consonant(l);
                    Some(Some(CHOSEONG[l as usize]))
                }
            }
            State::Syllable { .. } => unreachable!(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn type_jamo(jamo: &str) -> String {
        let mut composer = HangulComposer::default();
        let mut out = String::new();
        let mut current = None;
        for ch in jamo.chars() {
            let step = composer.feed(ch);
            if let Some(committed) = step.commit {
                out.push(committed);
            }
            current = step.composing;
        }
        if let Some(last) = current {
            out.push(last);
        }
        out
    }

    #[test]
    fn composes_standard_two_set_words() {
        assert_eq!(type_jamo("ㅎㅏㄴㄱㅡㄹ"), "한글");
        assert_eq!(type_jamo("ㅎㅏㄴㅏ"), "하나");
        assert_eq!(type_jamo("ㄱㅗㅏㅇㅣㄹ"), "과일");
        assert_eq!(type_jamo("ㅇㅢㅁㅣ"), "의미");
        assert_eq!(type_jamo("ㅇㅜㅔㅂ"), "웹");
        assert_eq!(type_jamo("ㄷㅏㄹㄱㅇㅣ"), "닭이");
        assert_eq!(type_jamo("ㄷㅏㄹㄱㅣ"), "달기");
        assert_eq!(type_jamo("ㅇㅣㅆㅇㅓ"), "있어");
        assert_eq!(type_jamo("ㅇㅣㅆㅓ"), "이써");
        assert_eq!(type_jamo("ㅇㅓㅂㅅㅇㅓ"), "없어");
        assert_eq!(type_jamo("ㅇㅓㅂㅅㅓ"), "업서");
        assert_eq!(type_jamo("ㅇㅏㅃㅏ"), "아빠");
        assert_eq!(type_jamo("ㅇㅓㅉㅓ"), "어쩌");
        assert_eq!(type_jamo("ㄲㅡㅌ"), "끝");
        assert_eq!(type_jamo("ㅇㅖㅃㅡㄷㅏ"), "예쁘다");
        assert_eq!(type_jamo("ㄱㅅ"), "ㄱㅅ");
        assert_eq!(type_jamo("ㅗㅏ"), "ㅘ");
    }

    #[test]
    fn backspace_decomposes_compound_finals_and_vowels_step_by_step() {
        let mut composer = HangulComposer::default();
        for ch in "ㄷㅏㄹㄱ".chars() {
            composer.feed(ch);
        }
        assert_eq!(composer.backspace(), Some(Some('달')));
        assert_eq!(composer.backspace(), Some(Some('다')));
        assert_eq!(composer.backspace(), Some(Some('ㄷ')));
        assert_eq!(composer.backspace(), Some(None));
        assert_eq!(composer.backspace(), None);

        for ch in "ㄱㅗㅏㄴ".chars() {
            composer.feed(ch);
        }
        assert_eq!(composer.backspace(), Some(Some('과')));
        assert_eq!(composer.backspace(), Some(Some('고')));
        assert_eq!(composer.backspace(), Some(Some('ㄱ')));
        assert_eq!(composer.backspace(), Some(None));

        for ch in "ㅗㅏ".chars() {
            composer.feed(ch);
        }
        assert_eq!(composer.backspace(), Some(Some('ㅗ')));
        assert_eq!(composer.backspace(), Some(None));
    }
}
