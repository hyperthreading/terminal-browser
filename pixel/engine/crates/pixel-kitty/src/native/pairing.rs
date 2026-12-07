use std::collections::VecDeque;
use std::time::{Duration, Instant};

use super::hover::{HoverOracle, Verdict};
use crate::native::{NativeEvent, PHASE_BEGAN};

const PAIR_WINDOW: Duration = Duration::from_millis(250);
const HOLD_LIMIT: f32 = 2000.0;
const STREAM_WINDOW: Duration = Duration::from_millis(200);
const REPORT_GRACE: Duration = Duration::from_millis(150);
const UNREPORTED_MOVES: u32 = 3;
const TICK_CREDIT_WINDOW: Duration = Duration::from_millis(50);
const FALLBACK_TICK_WINDOW: Duration = Duration::from_millis(25);
const PHASE_CANCELLED: u32 = 16;
const PHASE_MAY_BEGIN: u32 = 32;
// Matches Chromium's Cocoa wheel scaling (40 CSS px per accelerated macOS wheel tick).
const COCOA_WHEEL_TICK_PX: f32 = 40.0;

pub(crate) struct NativePairing {
    held: VecDeque<(f32, f32)>,
    held_travel: f32,
    undecided_since: Option<Instant>,
    trusted: bool,
    unreported_moves: u32,
    unreported_since: Option<Instant>,
    last_move: Option<(f32, f32)>,
    last_precise: Option<Instant>,
    last_was_precise: bool,
    paired: bool,
    non_precise_credits: u32,
    non_precise_credit_at: Option<Instant>,
    fallback_tick_at: Option<Instant>,
    ready: Vec<(f32, f32)>,
    swipes: Vec<usize>,
    pending_swipe: bool,
    zoom: f32,
}

impl NativePairing {
    pub fn new() -> Self {
        Self {
            held: VecDeque::new(),
            held_travel: 0.0,
            undecided_since: None,
            trusted: false,
            unreported_moves: 0,
            unreported_since: None,
            last_move: None,
            last_precise: None,
            last_was_precise: false,
            paired: false,
            non_precise_credits: 0,
            non_precise_credit_at: None,
            fallback_tick_at: None,
            ready: Vec::new(),
            swipes: Vec::new(),
            pending_swipe: false,
            zoom: 1.0,
        }
    }

    pub fn ingest(
        &mut self,
        events: Vec<NativeEvent>,
        scale: f32,
        now: Instant,
        hover: &mut HoverOracle,
        pane: (f32, f32),
        pad: (f32, f32),
    ) {
        self.distrust_if_unreported(now);
        for event in events {
            match event {
                NativeEvent::Cursor { point } => {
                    let point = scale_point(point, scale);
                    hover.note_cursor(point, now);
                    if hover.well_inside(point, pane, pad) && self.last_move != Some(point) {
                        self.unreported_moves += 1;
                        self.unreported_since.get_or_insert(now);
                    }
                    self.last_move = Some(point);
                }
                NativeEvent::Window { window } => {
                    hover.note_window(window.map(|(id, rect)| (id, scale_rect(rect, scale))));
                }
                NativeEvent::Zoom {
                    magnification,
                    point,
                } => {
                    if let Some(point) = point {
                        hover.note_cursor(scale_point(point, scale), now);
                    }
                    self.zoom *= 1.0 + magnification;
                }
                NativeEvent::Scroll {
                    delta_x,
                    delta_y,
                    precise,
                    phase,
                    point,
                    ..
                } => {
                    if let Some(point) = point {
                        hover.note_cursor(scale_point(point, scale), now);
                    }
                    let stale = self
                        .last_precise
                        .is_some_and(|at| now.saturating_duration_since(at) > STREAM_WINDOW);
                    self.last_precise = Some(now);
                    self.last_was_precise = precise;
                    if phase & (PHASE_BEGAN | PHASE_CANCELLED | PHASE_MAY_BEGIN) != 0
                        || (phase == 0 && stale)
                    {
                        self.forget_held();
                        self.undecided_since = None;
                        self.paired = false;
                        if phase & PHASE_BEGAN != 0 || (phase == 0 && stale) {
                            self.pending_swipe = true;
                        }
                    }
                    let unit = if precise { scale } else { scale * COCOA_WHEEL_TICK_PX };
                    let px = (delta_x * unit, delta_y * unit);
                    let verdict = hover.verdict(now, pane, pad);
                    if matches!(verdict, Verdict::Discard) {
                        if !precise {
                            self.paired = false;
                            self.forget_held();
                            self.clear_non_precise_credits();
                            continue;
                        }
                        if !self.paired {
                            self.forget_held();
                            continue;
                        }
                    }
                    if self.paired && precise {
                        self.ready.push(px);
                        continue;
                    }
                    if !precise {
                        if self.consume_fallback_tick(now) {
                            continue;
                        }
                        if self.take_non_precise_credit(now) {
                            self.ready.push(px);
                            continue;
                        }
                    }
                    self.undecided_since.get_or_insert(now);
                    self.hold(px);
                }
            }
        }
        if let Some(since) = self.undecided_since
            && now.saturating_duration_since(since) > PAIR_WINDOW
        {
            self.undecided_since = None;
            hover.note_absent(now);
        }
        self.distrust_if_unreported(now);
    }

    pub fn on_wheel_tick(
        &mut self,
        local: Option<(f32, f32)>,
        now: Instant,
        hover: &mut HoverOracle,
    ) -> bool {
        if let Some(local) = local {
            hover.note_tick(local, now);
        }
        self.on_pointer_report();
        self.undecided_since = None;
        if self
            .last_precise
            .is_some_and(|at| now.saturating_duration_since(at) > PAIR_WINDOW)
        {
            self.forget_held();
        }
        let had_held = !self.held.is_empty();
        if had_held && std::mem::take(&mut self.pending_swipe) {
            self.swipes.push(self.ready.len());
        }
        self.ready.extend(self.held.drain(..));
        self.held_travel = 0.0;
        let streaming = self
            .last_precise
            .is_some_and(|at| now.saturating_duration_since(at) < STREAM_WINDOW);
        if (had_held || streaming) && self.last_was_precise {
            self.paired = true;
        }
        if had_held || (streaming && self.paired) {
            self.fallback_tick_at = None;
            return true;
        }
        if streaming && !self.last_was_precise {
            self.non_precise_credits = self.non_precise_credits.saturating_add(1);
            self.non_precise_credit_at = Some(now);
            self.fallback_tick_at = None;
            return true;
        }
        self.fallback_tick_at = Some(now);
        false
    }

    pub fn on_modified_wheel_report(&mut self) {
        self.on_pointer_report();
        self.undecided_since = None;
        let had_held = !self.held.is_empty();
        if had_held && std::mem::take(&mut self.pending_swipe) {
            self.swipes.push(self.ready.len());
        }
        self.ready.extend(self.held.drain(..));
        self.held_travel = 0.0;
        if had_held && self.last_was_precise {
            self.paired = true;
        }
    }

    pub fn is_trusted(&self) -> bool {
        self.trusted && self.unreported_moves < UNREPORTED_MOVES
    }

    pub fn distrust(&mut self) {
        self.trusted = false;
        self.paired = false;
        self.pending_swipe = false;
        self.forget_held();
        self.clear_non_precise_credits();
    }

    pub fn discard_held(&mut self) {
        if !self.paired {
            self.forget_held();
        }
    }

    pub fn on_pointer_report(&mut self) {
        self.trusted = true;
        self.unreported_moves = 0;
        self.unreported_since = None;
    }

    fn distrust_if_unreported(&mut self, now: Instant) {
        if self.unreported_moves >= UNREPORTED_MOVES
            && self.unreported_since.is_some_and(|since| now.saturating_duration_since(since) > REPORT_GRACE)
        {
            self.trusted = false;
        }
    }

    fn consume_fallback_tick(&mut self, now: Instant) -> bool {
        let Some(at) = self.fallback_tick_at else {
            return false;
        };
        self.fallback_tick_at = None;
        now.saturating_duration_since(at) <= FALLBACK_TICK_WINDOW
    }

    fn take_non_precise_credit(&mut self, now: Instant) -> bool {
        if self.non_precise_credits == 0 {
            return false;
        }
        let fresh = self
            .non_precise_credit_at
            .is_some_and(|at| now.saturating_duration_since(at) <= TICK_CREDIT_WINDOW);
        if !fresh {
            self.clear_non_precise_credits();
            return false;
        }
        self.non_precise_credits -= 1;
        if self.non_precise_credits == 0 {
            self.non_precise_credit_at = None;
        }
        true
    }

    fn clear_non_precise_credits(&mut self) {
        self.non_precise_credits = 0;
        self.non_precise_credit_at = None;
    }

    pub fn take(&mut self) -> (f32, Vec<(f32, f32)>) {
        (
            std::mem::replace(&mut self.zoom, 1.0),
            std::mem::take(&mut self.ready),
        )
    }

    pub fn take_swipes(&mut self) -> Vec<usize> {
        std::mem::take(&mut self.swipes)
    }

    pub fn reset(&mut self) {
        self.forget_held();
        self.undecided_since = None;
        self.last_precise = None;
        self.last_was_precise = false;
        self.paired = false;
        self.pending_swipe = false;
        self.clear_non_precise_credits();
        self.fallback_tick_at = None;
    }

    fn hold(&mut self, px: (f32, f32)) {
        self.held.push_back(px);
        self.held_travel += px.0.abs() + px.1.abs();
        while self.held.len() > 1
            && self.held_travel > HOLD_LIMIT
            && let Some((dx, dy)) = self.held.pop_front()
        {
            self.held_travel -= dx.abs() + dy.abs();
        }
    }

    fn forget_held(&mut self) {
        self.held.clear();
        self.held_travel = 0.0;
    }
}

fn scale_point(point: (f32, f32), scale: f32) -> (f32, f32) {
    (point.0 * scale, point.1 * scale)
}

fn scale_rect(rect: (f32, f32, f32, f32), scale: f32) -> (f32, f32, f32, f32) {
    (
        rect.0 * scale,
        rect.1 * scale,
        rect.2 * scale,
        rect.3 * scale,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const PANE: (f32, f32) = (800.0, 600.0);
    const PAD: (f32, f32) = (16.0, 32.0);

    fn scroll(delta_y: f32, phase: u32) -> NativeEvent {
        NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y,
            precise: true,
            phase,
            point: None,
        }
    }

    fn at(delta_y: f32, phase: u32, point: (f32, f32)) -> NativeEvent {
        NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y,
            precise: true,
            phase,
            point: Some(point),
        }
    }

    fn located() -> (NativePairing, HoverOracle, Instant) {
        let mut hover = HoverOracle::new();
        let mut pairing = NativePairing::new();
        let now = Instant::now();
        for _ in 0..3 {
            hover.note_cursor((500.0, 500.0), now);
            hover.note_local((400.0, 300.0), now);
        }
        pairing.on_pointer_report();
        assert!(hover.calibrated());
        (pairing, hover, now)
    }

    // tmux cannot report pixel positions 
    #[test]
    fn a_wheel_tick_pairs_the_gesture_without_any_geometry() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let now = Instant::now();

        pairing.ingest(
            vec![scroll(3.0, PHASE_BEGAN), scroll(5.0, 0)],
            1.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert!(!hover.calibrated());
        assert!(
            pairing.take().1.is_empty(),
            "held until the terminal confirms the pane"
        );

        assert!(
            pairing.on_wheel_tick(None, now, &mut hover),
            "the tick rides the native stream"
        );
        assert_eq!(
            pairing.take().1,
            vec![(0.0, 3.0), (0.0, 5.0)],
            "the tick releases what was held"
        );

        pairing.ingest(vec![scroll(7.0, 0)], 1.0, now, &mut hover, PANE, PAD);
        assert_eq!(
            pairing.take().1,
            vec![(0.0, 7.0)],
            "and the rest of the gesture follows"
        );

        let later = now + STREAM_WINDOW * 2;
        pairing.ingest(vec![scroll(9.0, PHASE_BEGAN)], 1.0, later, &mut hover, PANE, PAD);
        assert!(
            pairing.take().1.is_empty(),
            "a later gesture waits for its own tick"
        );
    }

    #[test]
    fn located_pane_holds_each_flick_until_its_tick_and_flushes_all_of_it() {
        let (mut pairing, mut hover, now) = located();
        for flick in 0..4 {
            let start = now + STREAM_WINDOW * 2 * flick;
            pairing.ingest(
                vec![at(3.0, PHASE_BEGAN, (500.0, 500.0))],
                1.0,
                start,
                &mut hover,
                PANE,
                PAD,
            );
            assert!(pairing.take().1.is_empty(), "flick {flick} must wait for its tick");
            assert!(pairing.on_wheel_tick(Some((400.0, 300.0)), start, &mut hover));
            assert_eq!(pairing.take().1, vec![(0.0, 3.0)], "flick {flick} flushed held travel");
        }
    }

    #[test]
    fn scrolling_away_from_the_pane_delivers_nothing() {
        let (mut pairing, mut hover, now) = located();
        pairing.ingest(
            vec![
                at(3.0, PHASE_BEGAN, (1400.0, 500.0)),
                at(9.0, 0, (1400.0, 500.0)),
            ],
            1.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert_eq!(pairing.take().1, Vec::<(f32, f32)>::new());
    }

    #[test]
    fn a_new_gesture_requires_its_own_tick_even_at_the_same_cursor_point() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let now = Instant::now();
        pairing.ingest(
            vec![at(1.0, PHASE_BEGAN, (500.0, 500.0))],
            1.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert!(pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover));
        assert_eq!(pairing.take().1, vec![(0.0, 1.0)]);

        pairing.ingest(
            vec![at(2.0, PHASE_BEGAN, (500.0, 500.0))],
            1.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert!(pairing.take().1.is_empty());
        assert!(pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover));
        assert_eq!(pairing.take().1, vec![(0.0, 2.0)]);

        pairing.ingest(
            vec![at(4.0, PHASE_BEGAN, (1400.0, 900.0))],
            1.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert_eq!(
            pairing.take().1,
            Vec::<(f32, f32)>::new(),
            "moving the pointer away delivers nothing"
        );
    }

    #[test]
    fn undecided_scroll_is_capped_rather_than_unbounded() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let now = Instant::now();
        let deltas: Vec<_> = (0..400).map(|_| scroll(10.0, 0)).collect();
        pairing.ingest(deltas, 1.0, now, &mut hover, PANE, PAD);
        pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover);
        let total: f32 = pairing.take().1.iter().map(|(_, dy)| dy).sum();
        assert!(total <= HOLD_LIMIT, "flushed {total}px in one go");
    }

    #[test]
    fn an_unproven_gesture_stops_holding_after_the_window() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let start = Instant::now();
        pairing.ingest(
            vec![at(3.0, PHASE_BEGAN, (500.0, 500.0))],
            1.0,
            start,
            &mut hover,
            PANE,
            PAD,
        );
        let late = start + PAIR_WINDOW + Duration::from_millis(1);
        pairing.ingest(Vec::new(), 1.0, late, &mut hover, PANE, PAD);

        pairing.ingest(
            vec![at(2.0, 0, (500.0, 500.0))],
            1.0,
            late,
            &mut hover,
            PANE,
            PAD,
        );
        assert_eq!(
            pairing.take().1,
            Vec::<(f32, f32)>::new(),
            "absence was latched"
        );
    }

    #[test]
    fn ticks_stay_on_the_discrete_path_when_no_native_scroll_arrives() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let now = Instant::now();
        assert!(
            !pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover),
            "nothing native arrived at all"
        );
    }

    #[test]
    fn non_precise_wheel_uses_cocoa_tick_scaling_swallows_pty_tick_and_stops_outside_pane() {
        let (mut pairing, mut hover, now) = located();
        pairing.ingest(
            vec![NativeEvent::Scroll {
                delta_x: 0.0,
                delta_y: -3.5,
                precise: false,
                phase: 0,
                point: Some((250.0, 250.0)),
            }],
            2.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert!(pairing.take().1.is_empty(), "held until PTY tick confirms the pane");
        assert!(
            pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover),
            "duplicate PTY SGR wheel tick is swallowed"
        );
        assert_eq!(
            pairing.take().1,
            vec![(0.0, -3.5 * COCOA_WHEEL_TICK_PX * 2.0)],
            "accelerated Cocoa tick scales by 40 CSS px * display scale"
        );

        pairing.ingest(
            vec![NativeEvent::Scroll {
                delta_x: 0.0,
                delta_y: -5.0,
                precise: false,
                phase: 0,
                point: Some((900.0, 250.0)),
            }],
            2.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        assert_eq!(pairing.take().1, Vec::<(f32, f32)>::new());

        let mut pairing2 = NativePairing::new();
        let mut hover2 = HoverOracle::new();
        pairing2.ingest(
            vec![NativeEvent::Scroll {
                delta_x: 0.0,
                delta_y: -8.0,
                precise: false,
                phase: 0,
                point: Some((250.0, 250.0)),
            }],
            2.0,
            now,
            &mut hover2,
            PANE,
            PAD,
        );
        assert!(pairing2.take().1.is_empty(), "held while pane uncalibrated");
        assert!(pairing2.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover2));
        assert_eq!(
            pairing2.take().1,
            vec![(0.0, -8.0 * COCOA_WHEEL_TICK_PX * 2.0)],
            "large first trackball flick is flushed intact, not dropped by HOLD_LIMIT"
        );
    }

    #[test]
    fn zoom_accumulates_multiplicatively_and_scale_applies_to_deltas() {
        let (mut pairing, mut hover, now) = located();
        pairing.ingest(
            vec![
                NativeEvent::Zoom {
                    magnification: 0.5,
                    point: None,
                },
                NativeEvent::Zoom {
                    magnification: 0.5,
                    point: None,
                },
                at(2.0, PHASE_BEGAN, (250.0, 250.0)),
            ],
            2.0,
            now,
            &mut hover,
            PANE,
            PAD,
        );
        pairing.on_wheel_tick(Some((400.0, 300.0)), now, &mut hover);
        let (zoom, scrolls) = pairing.take();
        assert_eq!(zoom, 2.25);
        assert_eq!(scrolls, vec![(0.0, 4.0)]);
        assert_eq!(pairing.take().0, 1.0);
    }

    const FRAME: Duration = Duration::from_millis(8);
    const PHASE_CHANGED: u32 = 4;
    const PHASE_ENDED: u32 = 8;
    const MOMENTUM: u32 = 0;
    const CELL: f32 = 36.0;
    const LEFT: (f32, f32) = (100.0, 200.0);
    const RIGHT: (f32, f32) = (920.0, 200.0);

    struct Instance {
        origin: (f32, f32),
        pairing: NativePairing,
        hover: HoverOracle,
        delivered: f32,
        first_delivery: Option<Instant>,
    }

    impl Instance {
        fn located_at(origin: (f32, f32), now: Instant) -> Self {
            let mut hover = HoverOracle::new();
            let cursor = (origin.0 + 400.0, origin.1 + 300.0);
            for _ in 0..3 {
                hover.note_cursor(cursor, now);
                hover.note_local((400.0, 300.0), now);
            }
            assert!(hover.calibrated());
            Self {
                origin,
                pairing: NativePairing::new(),
                hover,
                delivered: 0.0,
                first_delivery: None,
            }
        }

        fn pointed_at(origin: (f32, f32), now: Instant) -> Self {
            let mut instance = Self::located_at(origin, now);
            instance.pairing.on_pointer_report();
            instance
        }

        fn feed(&mut self, event: NativeEvent, now: Instant) {
            self.pairing
                .ingest(vec![event], 1.0, now, &mut self.hover, PANE, PAD);
            self.collect(now);
        }

        fn tick(&mut self, cursor: (f32, f32), now: Instant) -> bool {
            let local = (cursor.0 - self.origin.0, cursor.1 - self.origin.1);
            let swallowed = self.pairing.on_wheel_tick(Some(local), now, &mut self.hover);
            self.collect(now);
            swallowed
        }

        fn settle(&mut self, now: Instant) {
            self.pairing
                .ingest(Vec::new(), 1.0, now, &mut self.hover, PANE, PAD);
            self.collect(now);
        }

        fn collect(&mut self, now: Instant) {
            let steps = self.pairing.take().1;
            let moved: f32 = steps.iter().map(|(_, dy)| dy).sum();
            if moved != 0.0 {
                self.first_delivery.get_or_insert(now);
            }
            self.delivered += moved;
        }
    }

    #[derive(Default)]
    struct Terminal {
        pending: f32,
        muted: bool,
    }

    impl Terminal {
        fn scroll(&mut self, delta: f32) -> bool {
            if self.muted {
                return false;
            }
            self.pending += delta;
            if self.pending.abs() < CELL {
                return false;
            }
            self.pending %= CELL;
            true
        }
    }

    struct Step {
        delta: f32,
        phase: u32,
        cursor: (f32, f32),
    }

    fn flick(deltas: &[f32], cursor: (f32, f32)) -> Vec<Step> {
        deltas
            .iter()
            .enumerate()
            .map(|(i, &delta)| Step {
                delta,
                phase: match i {
                    0 => PHASE_BEGAN,
                    i if i + 1 == deltas.len() => PHASE_ENDED,
                    _ => PHASE_CHANGED,
                },
                cursor,
            })
            .collect()
    }

    fn momentum(deltas: &[f32], cursor: (f32, f32)) -> Vec<Step> {
        deltas
            .iter()
            .map(|&delta| Step {
                delta,
                phase: MOMENTUM,
                cursor,
            })
            .collect()
    }

    fn play(
        steps: &[Step],
        start: Instant,
        instances: &mut [&mut Instance],
        terminal: &mut Terminal,
        target: impl Fn(&Step) -> usize,
        mut each: impl FnMut(&[&mut Instance]),
    ) -> Instant {
        let mut now = start;
        for step in steps {
            for instance in instances.iter_mut() {
                instance.feed(at(step.delta, step.phase, step.cursor), now);
            }
            if terminal.scroll(step.delta) {
                assert!(instances[target(step)].tick(step.cursor, now));
            }
            each(instances);
            now += FRAME;
        }
        now
    }

    fn total(steps: &[Step]) -> f32 {
        steps.iter().map(|step| step.delta).sum()
    }

    fn ramp(len: usize, peak: f32) -> Vec<f32> {
        (0..len)
            .map(|i| peak * (1.0 - (i as f32 / len as f32 - 0.5).abs() * 2.0).max(0.1))
            .collect()
    }

    #[test]
    fn a_hidden_tab_with_the_same_geometry_ends_every_gesture_where_it_started() {
        let start = Instant::now();
        let mut visible = Instance::located_at(LEFT, start);
        let mut hidden = Instance::located_at(LEFT, start);
        let mut terminal = Terminal::default();
        let cursor = (500.0, 500.0);

        let mut now = start;
        let mut input = 0.0;
        for gesture in 0..3 {
            let mut steps = flick(&ramp(30, 6.0 + gesture as f32 * 10.0), cursor);
            steps.extend(momentum(&[20.0, 14.0, 9.0, 5.0, 3.0, 1.0, 0.5], cursor));
            input += total(&steps);
            now = play(
                &steps,
                now,
                &mut [&mut visible, &mut hidden],
                &mut terminal,
                |_| 0,
                |_| {},
            );
            now += STREAM_WINDOW * 2;
            hidden.settle(now);
            assert_eq!(hidden.delivered, 0.0, "gesture {gesture} left the hidden tab scrolled");
        }
        assert!(
            (visible.delivered - input).abs() < 0.01,
            "the visible tab delivered {} of {input}",
            visible.delivered
        );
    }

    #[test]
    fn a_visible_split_under_the_pointer_scrolls_whether_or_not_it_has_focus() {
        let start = Instant::now();
        let mut focused = Instance::located_at(LEFT, start);
        let mut pointed = Instance::located_at(RIGHT, start);
        let mut terminal = Terminal::default();
        let steps = flick(&ramp(40, 8.0), (1300.0, 500.0));
        play(
            &steps,
            start,
            &mut [&mut focused, &mut pointed],
            &mut terminal,
            |_| 1,
            |_| {},
        );
        assert_eq!(pointed.delivered, total(&steps));
        assert_eq!(focused.delivered, 0.0);
    }

    #[test]
    fn the_pointer_moving_between_splits_between_gestures_moves_the_scroll_with_it() {
        let start = Instant::now();
        let mut left = Instance::located_at(LEFT, start);
        let mut right = Instance::located_at(RIGHT, start);
        let mut terminal = Terminal::default();

        let over_left = flick(&ramp(30, 8.0), (500.0, 500.0));
        let now = play(
            &over_left,
            start,
            &mut [&mut left, &mut right],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        let over_right = flick(&ramp(30, 8.0), (1300.0, 500.0));
        play(
            &over_right,
            now + Duration::from_millis(40),
            &mut [&mut left, &mut right],
            &mut terminal,
            |_| 1,
            |_| {},
        );
        assert_eq!(left.delivered, total(&over_left));
        assert_eq!(right.delivered, total(&over_right));
    }

    // AppKit keeps sending a gesture to the view it started over, so the first split keeps its ticks
    #[test]
    fn the_pointer_crossing_into_another_split_mid_gesture_does_not_scroll_both() {
        let start = Instant::now();
        let mut left = Instance::located_at(LEFT, start);
        let mut right = Instance::located_at(RIGHT, start);
        let mut terminal = Terminal::default();

        let mut steps = flick(&ramp(60, 10.0), (500.0, 500.0));
        for (i, step) in steps.iter_mut().enumerate() {
            step.cursor = (500.0 + i as f32 * 20.0, 500.0);
        }
        assert!(steps.last().unwrap().cursor.0 > RIGHT.0);
        play(
            &steps,
            start,
            &mut [&mut left, &mut right],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        right.settle(start + STREAM_WINDOW * 60);
        assert_eq!(left.delivered, total(&steps));
        assert_eq!(right.delivered, 0.0);
    }

    #[test]
    fn a_slow_start_whose_first_tick_comes_late_keeps_all_of_it_without_leaking_when_hidden() {
        let start = Instant::now();
        let mut visible = Instance::pointed_at(LEFT, start);
        let mut hidden = Instance::pointed_at(LEFT, start);
        let mut terminal = Terminal {
            pending: -(CELL - 0.5),
            ..Terminal::default()
        };
        let mut deltas = vec![0.5; 80];
        deltas.extend(ramp(20, 6.0));
        let steps = flick(&deltas, (500.0, 500.0));

        play(
            &steps,
            start,
            &mut [&mut visible, &mut hidden],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        hidden.settle(start + STREAM_WINDOW * 60);
        assert_eq!(visible.delivered, total(&steps));
        assert_eq!(hidden.delivered, 0.0);
        assert_eq!(hidden.first_delivery, None);
    }

    #[test]
    fn a_fast_start_holds_until_its_tick_and_flushes_all_of_it() {
        let start = Instant::now();
        let mut pane = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);
        let mut now = start;
        for i in 0..18 {
            let phase = if i == 0 { PHASE_BEGAN } else { PHASE_CHANGED };
            pane.feed(at(40.0, phase, cursor), now);
            now += Duration::from_millis(4);
        }
        assert!(now - start <= REPORT_GRACE);
        assert_eq!(pane.delivered, 0.0);
        assert!(pane.tick(cursor, now));
        assert_eq!(pane.delivered, 720.0);
        pane.settle(now + STREAM_WINDOW * 2);
        assert_eq!(pane.delivered, 720.0);
    }

    #[test]
    fn scrolling_a_floating_pane_right_after_scrolling_the_browser_never_leaks() {
        let start = Instant::now();
        let mut browser = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);

        browser.feed(at(20.0, PHASE_BEGAN, cursor), start);
        assert!(browser.tick(cursor, start + FRAME));
        browser.feed(at(20.0, PHASE_CHANGED, cursor), start + FRAME * 2);
        assert_eq!(browser.delivered, 40.0);

        let float_start = start + FRAME * 4;
        browser.feed(at(25.0, PHASE_BEGAN, cursor), float_start);
        browser.feed(at(25.0, PHASE_CHANGED, cursor), float_start + FRAME);
        browser.feed(at(25.0, PHASE_CHANGED, cursor), float_start + FRAME * 2);
        assert_eq!(browser.delivered, 40.0, "trackpad scroll on floating pane must not leak");

        let notch_browser = start + STREAM_WINDOW * 2;
        let wheel = |dy: f32| NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y: dy,
            precise: false,
            phase: 0,
            point: Some(cursor),
        };
        browser.feed(wheel(-3.0), notch_browser);
        assert!(browser.tick(cursor, notch_browser));
        let after_browser_notch = browser.delivered;
        assert_eq!(after_browser_notch, 40.0 - 3.0 * COCOA_WHEEL_TICK_PX);

        let notch_float = notch_browser + Duration::from_millis(40);
        browser.feed(wheel(-3.0), notch_float);
        browser.feed(wheel(-3.0), notch_float + Duration::from_millis(30));
        assert_eq!(
            browser.delivered, after_browser_notch,
            "trackball scroll on floating pane 40ms after browser scroll must not leak"
        );
    }

    #[test]
    fn non_precise_wheel_handles_pty_tick_arriving_before_native_scroll() {
        let start = Instant::now();
        let mut browser = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);
        let wheel = |dy: f32| NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y: dy,
            precise: false,
            phase: 0,
            point: Some(cursor),
        };

        assert!(!browser.tick(cursor, start), "idle tick falls back to discrete path");
        browser.feed(wheel(-2.0), start + Duration::from_millis(2));
        assert_eq!(browser.delivered, 0.0, "matching native event after fallback tick is deduplicated");

        let t2 = start + Duration::from_millis(50);
        assert!(browser.tick(cursor, t2), "active tick swallows and grants credit");
        assert_eq!(browser.delivered, 0.0);
        browser.feed(wheel(-4.0), t2 + Duration::from_millis(1));
        assert_eq!(browser.delivered, -4.0 * COCOA_WHEEL_TICK_PX);

        let t3 = t2 + Duration::from_millis(50);
        browser.feed(wheel(-4.0), t3);
        assert_eq!(browser.delivered, -4.0 * COCOA_WHEEL_TICK_PX, "unconfirmed notch over floating pane does not leak");
    }

    #[test]
    fn blur_mid_momentum_stops_delivery_immediately() {
        let start = Instant::now();
        let mut pane = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);
        pane.feed(at(20.0, PHASE_BEGAN, cursor), start);
        assert!(pane.tick(cursor, start + FRAME));
        assert_eq!(pane.delivered, 20.0);

        pane.pairing.distrust();
        pane.feed(at(15.0, MOMENTUM, cursor), start + FRAME * 2);
        assert_eq!(pane.delivered, 20.0);
    }

    #[test]
    fn a_smooth_mouse_without_phase_resets_pairing_after_stream_window() {
        let start = Instant::now();
        let mut pane = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);
        pane.feed(at(12.0, 0, cursor), start);
        assert!(pane.tick(cursor, start + FRAME));
        pane.feed(at(12.0, 0, cursor), start + FRAME * 2);
        assert_eq!(pane.delivered, 24.0);

        let later = start + STREAM_WINDOW * 2;
        pane.feed(at(12.0, 0, cursor), later);
        assert_eq!(pane.delivered, 24.0);
    }

    #[test]
    fn a_confirmed_gesture_that_pauses_keeps_scrolling_when_it_resumes_short_of_a_line() {
        let start = Instant::now();
        let mut visible = Instance::located_at(LEFT, start);
        let mut hidden = Instance::located_at(LEFT, start);
        let mut terminal = Terminal::default();
        let cursor = (500.0, 500.0);
        let mut now = play(
            &flick(&[20.0, 20.0, 20.0, 20.0], cursor)[..3],
            start,
            &mut [&mut visible, &mut hidden],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        let mut input = 60.0;
        for _ in 0..3 {
            now += STREAM_WINDOW * 3;
            visible.settle(now);
            hidden.settle(now);
            let burst: Vec<Step> = [4.0, 4.0, 4.0].iter().map(|&delta| Step { delta, phase: PHASE_CHANGED, cursor }).collect();
            input += total(&burst);
            now = play(&burst, now, &mut [&mut visible, &mut hidden], &mut terminal, |_| 0, |_| {});
        }
        now += STREAM_WINDOW * 3;
        visible.settle(now);
        hidden.settle(now);
        assert_eq!(visible.delivered, input, "bursts too short for a tick of their own are still this pane's gesture");
        assert_eq!(hidden.delivered, 0.0);
    }

    fn cursor(point: (f32, f32)) -> NativeEvent {
        NativeEvent::Cursor { point }
    }

    #[test]
    fn a_pane_the_cursor_crosses_without_any_report_stops_trusting_itself_before_any_scroll() {
        let start = Instant::now();
        let mut hidden = Instance::pointed_at(LEFT, start);
        for (i, x) in [500.0, 520.0, 540.0].into_iter().enumerate() {
            hidden.feed(cursor((x, 500.0)), start + FRAME * i as u32);
        }
        hidden.settle(start + FRAME * 2 + REPORT_GRACE + Duration::from_millis(1));
        assert!(!hidden.pairing.trusted);

        let now = start + Duration::from_secs(1);
        hidden.feed(at(6.0, PHASE_BEGAN, (540.0, 500.0)), now);
        hidden.settle(now + STREAM_WINDOW * 2);
        assert_eq!(hidden.delivered, 0.0);
    }

    #[test]
    fn moves_the_terminal_answers_keep_the_pane_trusted() {
        let start = Instant::now();
        let mut visible = Instance::pointed_at(LEFT, start);
        let mut now = start;
        for i in 0..40 {
            visible.pairing.on_pointer_report();
            visible.feed(cursor((300.0 + i as f32 * 10.0, 500.0)), now);
            now += FRAME;
        }
        visible.settle(now + REPORT_GRACE * 2);
        assert!(visible.pairing.trusted);
    }

    #[test]
    fn moves_outside_or_along_the_edge_of_the_pane_say_nothing() {
        let start = Instant::now();
        let mut pane = Instance::pointed_at(LEFT, start);
        let edge = LEFT.1 + PAD.1 / 2.0;
        let points = [(50.0, 500.0), (1400.0, 500.0), (500.0, edge), (520.0, edge), (540.0, edge)];
        for (i, point) in points.into_iter().enumerate() {
            pane.feed(cursor(point), start + FRAME * i as u32);
        }
        pane.settle(start + Duration::from_secs(1));
        assert!(pane.pairing.trusted);
    }

    #[test]
    fn a_wheel_report_with_modifiers_confirms_the_gesture() {
        let start = Instant::now();
        let mut visible = Instance::located_at(LEFT, start);
        let cursor = (500.0, 500.0);
        visible.feed(at(10.0, PHASE_BEGAN, cursor), start);
        visible.pairing.on_modified_wheel_report();
        visible.collect(start);
        for i in 1..20 {
            visible.feed(at(10.0, PHASE_CHANGED, cursor), start + FRAME * i);
            visible.pairing.on_modified_wheel_report();
            visible.collect(start + FRAME * i);
        }
        visible.settle(start + Duration::from_secs(1));
        assert_eq!(visible.delivered, 200.0);
    }

    #[test]
    fn a_tick_delayed_inside_the_window_loses_nothing() {
        let start = Instant::now();
        let mut pane = Instance::located_at(LEFT, start);
        let cursor = (500.0, 500.0);
        let mut now = start;
        for i in 0..15 {
            let phase = if i == 0 { PHASE_BEGAN } else { PHASE_CHANGED };
            pane.feed(at(20.0, phase, cursor), now);
            now += Duration::from_millis(10);
        }
        assert_eq!(pane.delivered, 0.0);
        assert!(pane.tick(cursor, now - Duration::from_millis(10)));
        assert_eq!(pane.delivered, 300.0);
    }

    #[test]
    fn momentum_after_the_finger_lifts_keeps_flowing_once_paired() {
        let start = Instant::now();
        let mut visible = Instance::located_at(LEFT, start);
        let mut hidden = Instance::located_at(LEFT, start);
        let mut terminal = Terminal::default();
        let cursor = (500.0, 500.0);
        let lift = flick(&ramp(20, 12.0), cursor);
        let now = play(
            &lift,
            start,
            &mut [&mut visible, &mut hidden],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        let coast = momentum(&[30.0, 25.0, 18.0, 12.0, 8.0, 5.0, 3.0, 2.0, 1.0], cursor);
        let mut silent = Terminal { muted: true, ..Terminal::default() };
        play(
            &coast,
            now + Duration::from_millis(30),
            &mut [&mut visible, &mut hidden],
            &mut silent,
            |_| 0,
            |_| {},
        );
        hidden.settle(start + STREAM_WINDOW * 60);
        assert_eq!(
            visible.delivered,
            total(&lift) + total(&coast),
            "momentum delivers even with no tick of its own"
        );
        assert_eq!(hidden.delivered, 0.0);
    }

    #[test]
    fn a_quick_reversal_mid_gesture_follows_the_finger() {
        let start = Instant::now();
        let mut visible = Instance::located_at(LEFT, start);
        let mut hidden = Instance::located_at(LEFT, start);
        let mut terminal = Terminal::default();
        let mut deltas: Vec<f32> = vec![8.0; 12];
        deltas.extend(vec![-10.0; 15]);
        let steps = flick(&deltas, (500.0, 500.0));
        play(
            &steps,
            start,
            &mut [&mut visible, &mut hidden],
            &mut terminal,
            |_| 0,
            |_| {},
        );
        hidden.settle(start + STREAM_WINDOW * 60);
        assert_eq!(visible.delivered, total(&steps));
        assert!(visible.delivered < 0.0);
        assert_eq!(hidden.delivered, 0.0);

        let mut jitter = Instance::located_at(LEFT, start);
        let mut terminal = Terminal::default();
        let steps = flick(&[3.0, -3.0, 3.0, -3.0, 3.0, -3.0], (500.0, 500.0));
        let now = play(&steps, start, &mut [&mut jitter], &mut terminal, |_| 0, |_| {});
        jitter.settle(now + STREAM_WINDOW * 2);
        assert_eq!(
            jitter.delivered, 0.0,
            "the terminal never scrolled, so neither does the pane"
        );
    }

    #[test]
    fn mouse_wheel_notches_deliver_to_visible_pane_and_ignore_hidden_pane() {
        let start = Instant::now();
        let mut visible = Instance::pointed_at(LEFT, start);
        let mut hidden = Instance::pointed_at(LEFT, start);
        let notch = NativeEvent::Scroll {
            delta_x: 0.0,
            delta_y: 3.0,
            precise: false,
            phase: 0,
            point: Some((500.0, 500.0)),
        };
        visible.feed(notch, start);
        hidden.feed(notch, start);
        assert_eq!(hidden.delivered, 0.0);
        assert_eq!(hidden.first_delivery, None);
        assert!(
            visible.tick((500.0, 500.0), start),
            "duplicate terminal tick is swallowed by the native accelerated wheel"
        );
        hidden.settle(start + REPORT_GRACE + Duration::from_millis(5));
        assert_eq!(visible.delivered, 3.0 * COCOA_WHEEL_TICK_PX);
        assert_eq!(hidden.delivered, 0.0);
        assert_eq!(hidden.first_delivery, None);
    }

    #[test]
    fn an_unlocated_pane_holds_past_the_confirm_window_until_its_tick() {
        let mut pairing = NativePairing::new();
        let mut hover = HoverOracle::new();
        let start = Instant::now();
        pairing.ingest(
            vec![scroll(30.0, PHASE_BEGAN)],
            1.0,
            start,
            &mut hover,
            PANE,
            PAD,
        );
        let mut now = start;
        for _ in 0..9 {
            now += Duration::from_millis(20);
            pairing.ingest(vec![scroll(30.0, 0)], 1.0, now, &mut hover, PANE, PAD);
        }
        assert!(now - start > REPORT_GRACE && now - start < PAIR_WINDOW);
        assert!(pairing.take().1.is_empty());
        assert!(pairing.on_wheel_tick(None, now, &mut hover));
        let released: f32 = pairing.take().1.iter().map(|(_, dy)| dy).sum();
        assert_eq!(released, 300.0);
    }

    #[test]
    fn a_moved_pane_recalibrates_from_its_tick_and_waits_for_ticks_on_each_gesture() {
        let start = Instant::now();
        let mut pane = Instance::pointed_at(LEFT, start);
        let cursor = (500.0, 500.0);
        pane.feed(at(10.0, PHASE_BEGAN, cursor), start);
        pane.feed(at(10.0, PHASE_CHANGED, cursor), start + FRAME);
        assert_eq!(pane.delivered, 0.0);

        pane.origin = (100.0, 260.0);
        assert!(pane.tick(cursor, start + FRAME));
        assert!(!pane.hover.calibrated(), "the tick disagreed with the old rect");
        assert_eq!(pane.delivered, 20.0);

        let later = start + STREAM_WINDOW * 2;
        pane.feed(at(4.0, PHASE_BEGAN, cursor), later);
        assert_eq!(pane.delivered, 20.0);
        assert!(pane.tick(cursor, later));
        assert_eq!(pane.delivered, 24.0);

        let later = later + STREAM_WINDOW * 2;
        for _ in 0..3 {
            pane.hover.note_cursor(cursor, later);
            pane.hover.note_local((400.0, 240.0), later);
        }
        assert!(pane.hover.calibrated());
        pane.feed(at(4.0, PHASE_BEGAN, cursor), later);
        assert_eq!(pane.delivered, 24.0);
        assert!(pane.tick(cursor, later));
        assert_eq!(pane.delivered, 28.0);

        pane.hover.invalidate();
        let later = later + STREAM_WINDOW * 2;
        pane.feed(at(6.0, PHASE_BEGAN, cursor), later);
        assert_eq!(pane.delivered, 28.0);
        assert!(pane.tick(cursor, later));
        assert_eq!(pane.delivered, 34.0);
    }
}
