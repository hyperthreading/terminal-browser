# Rex에서 terminal-browser 스크롤 최적화 인계

> 현재 활성 기준은 terminal-browser `v0.16.7`+`#387`(upstream `origin/main` `92cd23b`, Electron `45.5.0`), `rex-v0.16.7` 브랜치다. 아래의 기존 `v0.16.3`(`rex-v0.16.3` 브랜치, `rex 0.1.0-preview.23`) 및 `v0.15.5`(`scroll-reuse` 브랜치, `rex 0.1.0-preview.21`) 측정 이력은 참고용으로 함께 보존한다.

목표는 Rex의 에이전트 옆 패널 및 Yazi `Files` Markdown 뷰어에서 Markdown, 웹 문서, CodeMirror 편집기를 낮은 대역폭·낮은 지연으로 부드럽게 열고 스크롤하는 것이다.

## 현재 적용 상태 (`rex-v0.16.7`)

| 경로 | 적용 내용 |
|---|---|
| 저장소 `~/workspace/terminal-browser.optimized` | `rex-v0.16.7` 브랜치(기반: upstream `origin/main` `92cd23b` = `v0.16.7` + `#387`). `v0.16.4`–`v0.16.7`의 주요 upstream 변경(Electron `45.5.0`, Rex 백그라운드 오픈 줌 수정 `#370`, 가려진 패널 스크롤 롤백 `#369`, 브라우저 UI 개선 `#355` 및 기본 라운드 코너 `off`, 쿠키 임포트 `#358`, 뷰포트 밖 드래그 해제 `#359`, sticky 배경 번짐 수정 `#367`, 다중 스크롤 레이어 `#376`, 인접 병합 제거 `#372`)을 반영하고 로컬 최적화 6종을 모두 유지했다: ① Markdown 불투명·스크롤바 숨김 가드(기본 활성), ② 직접 BGRA/이미지/컴포즈 블릿(Rayon 스톨 제거), ③ 로컬 Rex `Patched` 적응형 압축 SHM(기본 활성, `<=256KiB` 레벨 5 / `>256KiB` 레벨 1, 최소 1KiB), ④ 트랙볼·트랙패드 응답성(`#369` 숨김 롤백과 비정밀 Cocoa 틱 가속 통합) 및 OSR 2× 오버샘플링, ⑤ Rex Tailscale/iOS 자동 원격 저대역폭 모드(`image_rate_limit()` 통합), ⑥ 유휴 데몬 30분 유지(`window-all-closed` 가드) + CLI 직접 `node` 실행. |
| 사용자 설치 `~/.local/bin/terminal-browser` | `~/.local/share/terminal-browser-optimized/app`의 `bin/terminal-browser`를 환경변수 없이 직접 `exec`한다. 실사용 스테이징 앱은 쿠키·키체인 호환을 위해 공식 공증 `v0.16.7` `terminal-browser.app`(Electron `45.5.0`, `TeamIdentifier=7YBC6H852Y`) 및 `native/dist/terminal-browser.node`와 로컬 최적 `pixel.node`·`native-scroll-helper`·번들을 결합해 사용한다. |
| 롤백 백업 | 기존 `v0.16.3` 브랜치 `rex-v0.16.3`(`f6cd18d`)·설치본 `~/.local/share/terminal-browser-optimized/app.v0.16.3.bak`과 `v0.15.5` 브랜치 `scroll-reuse`(`9084689`)·설치본 `~/.local/share/terminal-browser-optimized/app.v0.15.5.bak`을 보존한다. |

## `v0.16.7` 리베이스 검증 (`rex-v0.16.7`)

- **리베이스 커밋 구성 (`92cd23b..rex-v0.16.7`)**:
  1. `964c9dc` Markdown Scroll Tree 호환 가드
  2. `023a5c9` 직접 블릿 전환 (`pixel-raster`)
  3. `f89bc8a` 로컬 Rex 적응형 압축 SHM (`pixel-kitty`)
  4. `27b5ef3` 트랙볼·트랙패드 응답성 + OSR 2× 오버샘플링 — upstream `#369`의 `Unconfirmed`/`Rejected` 숨김 탭 롤백 및 `HOLD_LIMIT=600`과 비정밀 휠 Cocoa 틱(`40 CSS px`) 경로를 [pairing.rs](../pixel/engine/crates/pixel-kitty/src/native/pairing.rs)에서 통합(가시 패널 즉시 전달·중복 PTY 틱 흡수, 가려진 패널 미확인 롤백, `Verdict::Discard` 시 비정밀 휠 즉시 차단).
  5. `ea804a5` Rex Tailscale/iOS 자동 원격 저대역폭 모드 — upstream `#372`(병합/`retarget` 제거)에 맞춰 [backend.rs](../pixel/engine/crates/pixel-terminal/src/backend.rs), [terminal_ops.rs](../pixel/engine/crates/pixel-node/src/terminal_ops.rs), [session.tsx](../browser/src/session/session.tsx) 정리.
  6. `3a2ad41` macOS 로컬 ad-hoc `--deep` 서명 보완
  7. `36ba24f` 압축 SHM·Markdown 스크롤 재사용 기본 활성
  8. `459ecb5` 유휴 데몬 30분 유지 + CLI 직접 `node` 실행
- **검증 결과**: Rust 단위 테스트 **457/457 통과**(`pixel-core` 202, `pixel-kitty` 133, `pixel-node` 18, `pixel-raster` 62, `pixel-terminal` 42), `browser` 테스트 **78/78 통과**(Electron `45.5.0` 쿠키 임포트 포함), TypeScript 타입체크(`browser`, `@zenbu-labs/pixel`, `cli`) 통과, 공식 공증 `v0.16.7` `terminal-browser.app`(Electron `45.5.0`) + 로컬 `pixel.node`·`terminal-browser.node` 로드 및 격리 데몬 기동·`ls`·`shutdown` 스모크 통과(CLI `--version` 웜 ~75ms).

## `v0.16.3` 업그레이드 및 선별 포팅 검증 (`rex-v0.16.3`)

### 커밋 구성 (`v0.16.3..rex-v0.16.3`)

1. **`9e933bd` Markdown Scroll Tree 호환 가드** (`browser/src/session/{tabs.ts,session.tsx}`, `browser/src/pages/{scheme.ts,markdown.ts}`): upstream `v0.16.3`도 `.md` 초기 탭을 `transparent: true`로 열어 `webview.rs`의 `see_through` 검사에서 스크롤 레이어가 탈락한다. 불투명 배경과 `-webkit-scrollbar` 숨김을 적용해 Chromium Scroll Tree 재사용을 복원했다.
2. **`c0f10f3` 직접 블릿 전환** (`pixel-raster/src/{canvas.rs,draw.rs,lib.rs}`): Rayon 워커 깨우기 스톨 제거.
3. **`0d0e368` 로컬 Rex 적응형 압축 SHM** (`pixel-kitty/src/{kitty.rs,payload.rs,lib.rs,present/{full.rs,mod.rs,layer.rs}}`): `t=s,o=z,S=<len>` 무손실 압축 업로드 + `layer.rs` 압축 SHM 스트라이프 병합 허용 + upstream `payload_bytes` 연동.
4. **`cf17eb3` 트랙볼·트랙패드 응답성 + OSR 2× 오버샘플링** (`pairing.rs`, `native-scroll-helper.swift`, `frame.rs`, `mod.rs`, `input.ts`, `frame-rate.ts`).
5. **`92cb889` Rex Tailscale/iOS 자동 원격 저대역폭 모드** (`session.tsx`, `core.ts`, `terminal_ops.rs`, `backend.rs`, `presenter.rs`, `payload.rs`, `lib.rs`, `patched.rs`, `layer.rs`, `frame.rs`): upstream #339의 `image_rate_limit()`에 `remote_bw_bps * 0.75`(base64 4/3 확장 보정)를 통합해 `1.2 MB/s` 와이어 상한을 강제한다.
6. **`ce325b6` macOS 로컬 ad-hoc 서명 보완** (`scripts/macos-sign.sh`): `@electron/fuses` 적용 후 ad-hoc 빌드 시 `--deep` 서명 누락으로 AMFI `SIGKILL(137)`이 나던 문제 수정(실사용 스테이징 앱은 쿠키·키체인 호환을 위해 공식 공증 `v0.16.3` `terminal-browser.app` 사용).
7. **`f63b617` 환경변수 없이 최적화 기본 활성** (`pixel-kitty/src/lib.rs`, `browser/src/{session,pages}/*`): `PIXEL_REX_COMPRESSED_SHM`과 `TERMINAL_BROWSER_MARKDOWN_SCROLL_REUSE`를 opt-out으로 전환.
8. **`196d69e` 유휴 데몬 30분 유지 + CLI 직접 `node` 실행** (`browser/src/daemon.ts`, `scripts/release.sh`): 파일 열기 ~3–4초 지연 해소(아래 상세).

### 격리 Rex 서버 3자 성능 비교 (`1360×1224`, DPR 2, `rex 0.1.0-preview.23`)

| 워크로드 | 대상 | FPS | 간격 p50 / p95 / max | 업로드 픽셀 | SHM 전송량 (와이어 환산) | Full |
|---|---|---:|---:|---:|---:|---:|
| **`md-file` (`.md` 직열기, 24k px/s) @ 60fps** | `v0.15.5-opt` | 60.46 | 16.7 / 17.5 / 18.7 ms | 27.1 Mpx/s | 4.79 MB/s (~6.4) | 2 |
| | `v0.16.3-stock` | 58.25 | 16.7 / 16.7 / 108.5 ms | 70.9 Mpx/s | 283.73 MB/s (~378) | 1 |
| | **`rex-v0.16.3`** | **59.33** | 16.7 / 17.6 / 55.0 ms | 27.5 Mpx/s | **4.72 MB/s** (~6.4, **-98.3%↓ vs stock**) | **1** |
| **`md-file` (`.md` 직열기, 24k px/s) @ 120fps** | `v0.15.5-opt` | 120.12 | 8.3 / 8.4 / 11.4 ms | 21.8 Mpx/s | 3.81 MB/s (~5.2) | 2 |
| | `v0.16.3-stock` | 89.59 | 10.4 / 15.0 / 27.6 ms | 109.6 Mpx/s | 438.56 MB/s (~585) | 1 |
| | **`rex-v0.16.3`** | **119.14** | **8.3 / 8.4** / 36.3 ms | 23.4 Mpx/s | **3.87 MB/s** (~5.3, **113×↓ vs stock**) | **1** |
| **`md-opaque` (불투명 HTML, 24k px/s) @ 120fps** | `v0.15.5-opt` | 120.30 | 8.3 / 11.8 / 12.7 ms | 50.1 Mpx/s | 6.39 MB/s (~8.6) | 2 |
| | `v0.16.3-stock` | 120.00 | 8.3 / 8.5 / 10.8 ms | 30.6 Mpx/s | 122.29 MB/s (~163) | 1 |
| | **`rex-v0.16.3`** | **119.94** | 8.3 / 15.8 / 17.4 ms | **30.2 Mpx/s** | **4.58 MB/s** (~6.3, **-28% vs v15 / 27×↓ vs stock**) | **1** |
| **`md-opaque` (불투명 HTML, 40k px/s) @ 120fps** | `v0.15.5-opt` | 120.06 | 8.3 / 13.1 / 17.6 ms | 81.8 Mpx/s | 10.48 MB/s (~14.1) | 2 |
| | `v0.16.3-stock` | 118.46 | 8.3 / 9.1 / 56.6 ms | 52.5 Mpx/s | 209.88 MB/s (~280) | 1 |
| | **`rex-v0.16.3`** | **120.01** | 8.3 / 12.4 / **13.5 ms** | **53.5 Mpx/s** | **7.94 MB/s** (~10.8, **-24% vs v15 / 26×↓ vs stock**) | **1** |
| **`sticky-edit` (고정헤더+편집, 12k px/s) @ 60fps** | `v0.15.5-opt` | 60.10 | 16.7 / 18.8 / 19.7 ms | 58.5 Mpx/s | 12.34 MB/s (~16.5) | 2 |
| | `v0.16.3-stock` | 59.77 | 16.7 / 16.7 / 35.3 ms | 11.0 Mpx/s | 44.15 MB/s (~58.9) | 1 |
| | **`rex-v0.16.3`** | **59.97** | **16.7 / 16.9 / 18.3 ms** | **11.4 Mpx/s** | **1.94 MB/s** (~2.65, **6.4×↓ vs v15 / 23×↓ vs stock**) | **1** |
| **`sticky-edit` (고정헤더+편집, 12k px/s) @ 120fps** | `v0.15.5-opt` | 119.32 | 8.3 / 11.2 / 16.4 ms | 36.7 Mpx/s | 6.88 MB/s (~9.3) | 2 |
| | `v0.16.3-stock` | 116.39 | 8.3 / 8.6 / 19.3 ms | 4.6 Mpx/s | 18.39 MB/s (~24.6) | 1 |
| | **`rex-v0.16.3`** | **119.10** | **8.3 / 8.5 / 15.2 ms** | **4.7 Mpx/s** | **0.72 MB/s** (~1.06, **9.6×↓ vs v15 / 26×↓ vs stock**) | **1** |
| **원격 모드 (`TERMINAL_BROWSER_REMOTE=1`)** | `md-file` (24k px/s) | 14.77 | 57.2 / 176.5 / 177.6 ms | 10.4 Mpx/s | **0.91 MB/s** (와이어 ~1.22 MB/s) | 1 |
| | `sticky-edit` (12k px/s) | 14.26 | 54.7 / 149.3 / 151.8 ms | 9.8 Mpx/s | **0.86 MB/s** (와이어 ~1.15 MB/s) | 1 |

환경변수 전부 `unset` 상태의 스모크(`md-file @ 120fps`)에서도 `120.16 fps`, `p50 8.33ms / p95 8.38ms`, `SHM 3.79 MB/s`(`o=z: 680/682`)가 기본 적용됨을 확인했다.

### 파일 열기 지연(~3–4초 → ~0.3초) 원인 분석 및 수정 (`196d69e`)

업그레이드 직후 Files에서 새 `.md` 파일을 열 때 ~3–4초가 걸리던 현상은 두 원인이 겹쳐 발생했다.

1. **macOS `amfid`의 `Electron 45.4.1` 프레임워크 서명 재검증(`+1.8–2.5초`)**: 기존 `v0.15.5` 시절에는 다른 Rex 탭에 상시 떠 있던 Homebrew `0.15.5`(Electron `44.5.1`)가 동일 `CDHash`를 메모리에 붙잡고 있었으나, `v0.16.3`(Electron `45.4.1`)은 살아있는 프로세스가 없으면 ~30–60초 뒤 캐시에서 내려가며, `bin/terminal-browser`가 `ELECTRON_RUN_AS_NODE=1`로 매번 196MB `Electron Framework`(12,548 페이지)를 로드하면서 CLI 진입 전에만 ~2초가 소모되었다.
2. **마지막 탭 종료 시 데몬 즉시 종료 버그(`+0.5–0.9초` + 위 #1 재유발)**: [daemon.ts](../browser/src/daemon.ts#L13)에 `IDLE_EXIT_MS`가 있음에도 `app.on("window-all-closed", ...)` 리스너가 없어 마지막 `BrowserWindow`가 닫히는 즉시 Electron이 `app.quit()`을 호출하고 있었다.

**수정 및 실측 결과**:
- [daemon.ts](../browser/src/daemon.ts#L61)에 `app.on("window-all-closed", () => {})`를 추가하고 기본 유휴 유지 시간을 **30분**(`1_800_000ms`, `TERMINAL_BROWSER_DAEMON_IDLE_MS`로 설정 가능)으로 연장했다.
- [scripts/release.sh](../scripts/release.sh#L108)와 스테이징된 `bin/terminal-browser`가 CLI 실행 시 직접 `node` 바이너리(`mise`/`asdf` shim 제외)를 우선 사용하도록 변경했다.
- 실측(`walkthrough.md` 기준): CLI `--version` **`2,214ms → 69–76ms`**, 탭 닫고 재오픈 시 `first_frame` **`98–103ms`** / Markdown 본문 첫 페인트 **`294–355ms`**(기존 콜드 `~2,965ms` 대비 **~8–10× 단축**), 3회 연속 열기/닫기 동안 데몬 재기동 `1회`(재기동 0회).

---

## 이전 이력 (`v0.15.5` / `scroll-reuse` 브랜치)

> 아래 기록은 `v0.15.5` 기반 `scroll-reuse` 브랜치(`f7d8788`~`9084689`, `rex 0.1.0-preview.21`) 시절의 측정과 설계 이력이다. `browser_scroll.rs` 관련 내용은 `rex-v0.16.3`에서 upstream `webview.rs`로 대체되었다.

| 경로 (당시 기준) | 적용 내용 |
|---|---|
| 저장소 `scroll-reuse` 브랜치 | 브라우저 서브사각형(3-band 라운드 서피스 하단 포함) 스크롤 스트라이프 재사용(`browser_scroll.rs`), 2-tier(`base` `z=0` / `patches` `z=1`) 스트라이프 패치, 직접 BGRA/이미지/컴포즈 블릿, 로컬 Rex `Patched` 전용 적응형 압축 SHM(`PIXEL_REX_COMPRESSED_SHM=1` 옵트인). |
| 압축 SHM 기준선 | `/tmp/rex-scroll.eyggSd/cshm-app`과 `fixture/cshm-terminal-browser` (`f7d8788` + 압축 SHM만 적용한 비교 기준선). |
| libdeflate 비교 실험 | 별도의 `libdeflate-app`에서 libdeflate 1.25 레벨 1을 정적으로 링크해 비교. 최종 압축 SHM은 `miniz_oxide` 적응형 레벨(256KiB 이하 레벨 5, 초과 레벨 1)을 사용. |

사용자는 Rex에 연 `MEI · Baseline`과 `MEI · Compressed SHM` 탭에서 60fps 설정을 번갈아 시험하고 압축 빌드가 잘 동작한다고 보고했다(`scroll-reuse` 브랜치 `pixel/engine/crates/pixel-kitty/src/present/browser_scroll.rs`).

## 압축 SHM에서 확인한 것

terminal-browser는 RGBA 업로드를 먼저 무손실 zlib으로 압축한다. 업로드가 16KiB 이상이고 압축 후 25% 이상 작아지면 압축 바이트를 SHM에 쓰고, PTY에는 SHM 이름과 `t=s,o=z,S=<압축 바이트 수>`를 보낸다. Rex 서버 구독 소켓에서는 본문이 `t=d,o=z`로 도착했다. 캡처한 이미지 101개를 풀어 RGBA 길이가 이미지 크기와 일치하는지 확인했다. 기존 인라인 전송에는 terminal-browser의 3MB/s 제한이 적용된다. [Kitty 전송 명세](https://sw.kovidgoyal.net/kitty/graphics-protocol/#local-client) · [인라인 제한](../pixel/engine/crates/pixel-terminal/src/presenter.rs#L189)

아래 비교는 1360×1248 물리 픽셀, DPR 2, 격리된 Rex 서버에서 얻었다. CDP 스크립트가 브라우저의 `requestAnimationFrame`에 맞춰 스크롤을 구동했다. 120fps 표는 워크로드마다 유효한 두 회차의 범위다. 네이티브 처리에는 픽셀 변환, 합성, 압축, PTY 쓰기가 포함된다. 프레임별로 의도적인 `present.wait`를 빼고 이전 프레임 이후의 `surface.convert`를 합산한 다음 p95를 계산했다.

| 압축 SHM 워크로드 | 소켓 FPS | 네이티브 처리 p95 | 소켓 도착 간격 p95 |
|---|---:|---:|---:|
| MEI 스크롤과 그래프 항목 전환 4회 | 119.67–119.73 | 5.64–5.80ms | 9.24–9.35ms |
| CodeMirror 스크롤과 선택·편집 4회 | 119.83–119.91 | 5.89–7.37ms | 11.09–11.39ms |
| Markdown, 초당 2.4만 물리 px | 119.66–119.94 | 3.09–3.26ms | 8.98–8.99ms |
| Markdown, 초당 4만 물리 px | 119.77–119.96 | 4.09–5.93ms | 9.18–9.69ms |

60fps MEI에서 기존 자동 전송과 압축 SHM 모두 소켓 약 60fps였고, 전송량은 410MB/s에서 12MB/s로 줄었다. 소켓 FPS는 Kitty 동기 갱신 완료 마커가 Rex 데이터 소켓에 도착한 빈도다. 위 측정에는 Chromium 내부 렌더링 시간, 물리 입력 지연, GUI 화면 표시 시점이 빠져 있다. 초기에 보고된 낮은 FPS에는 큰 프레임 버퍼를 반복 검색한 테스트 수신기의 병목이 포함되어 있어, 표에는 검색을 한 번씩만 하는 수신기 결과를 사용했다. [MEI 페이지](https://git-aarvin.github.io/mei/)

## 7ms 목표에서 남은 병목과 해결 결과

- **압축기 비교** — CodeMirror에서 `miniz_oxide`의 프레임당 압축 p95는 3.55–3.57ms, libdeflate는 5.14–5.17ms였다. libdeflate는 42–45MB/s를 약 35MB/s로 줄였지만, 7ms 처리 예산에는 기존 압축기가 유리했다.
- **`paint.surface` 꼬리 지연 분리 (해결)** — `pixel-raster/src/draw.rs`에 `paint.surface.unscaled`와 `paint.surface.scaled` 스팬을 분리해 측정한 결과 `scaled=0`(100% 동일 크기 BGRA 블릿)이었다. `clip-editor` (`cm-edit`, 1360×1248, DPR 2, 120fps) 조건에서 `rayon` vs `direct`를 교차 A/B(`rayon -> direct -> direct -> rayon`) 측정했을 때, `rayon` 경로는 1346×1202 블릿(`> 1 << 20` px)에서 벽시계 3.96–8.13ms(이전 회차 최대 50.4ms) 동안 메인 스레드 CPU 사용량이 10–22µs에 불과했다. 엔진 스레드가 실시간 스케줄링(`THREAD_TIME_CONSTRAINT_POLICY` + `QOS_CLASS_USER_INTERACTIVE`)으로 도는 반면 Rayon 워커는 일반 우선순위여서 워커 깨우기·대기 지연이 발생한 것이다. 직접 실행(`direct`)으로 전환하자 `paint.surface`는 p50 0.340–0.344ms, p95 0.420–0.427ms, **최대 0.489–0.501ms**로 고정되었고 L2 지역성 개선으로 `surface.convert`도 0.76ms에서 0.69ms로 단축되었다. [표면 합성](../pixel/engine/crates/pixel-raster/src/draw.rs#L164) · [직접 블릿](../pixel/engine/crates/pixel-raster/src/canvas.rs#L1064) · [컴포즈 블릿](../pixel/engine/crates/pixel-raster/src/lib.rs#L269)
- **툴바·스크롤바 표시 상태에서 서브사각형 스크롤 재사용 (해결)** — `browser_scroll.rs`가 고정 헤더·푸터·사이드바·우측 스크롤바를 제외한 실제 스크롤 사각형(CodeMirror에서는 `x=0, y=74, w=1324, h=1108` — 74px 헤더와 22px 우측 스크롤바만 제외하고 라인 번호 거터는 포함)을 픽셀 이동과 정지 경계 기반으로 자동 검출한다. 선택·커서·편집이 동시에 일어나도 활성 스크롤 매치(행 일치 ≥55%, 초기 검출은 ≥75%)를 유지하며, `layer.rs`의 행 단위 정확 픽셀 비교가 새로 드러난 행과 편집·선택 픽셀만 패치로 전송한다. `patched.rs`는 스크롤 레이어 바깥의 브라우저 나머지 영역(헤더, 스크롤바)을 `opaque`로 유지해 일반 패치로 분리하고, `layer.rs`의 겹치는 패치 병합은 고정점까지 반복해 동일 z-index 겹침을 방지한다. 클립이 바뀌면 재적합하고, 비스크롤 대량 변경이 지속되면 일반 `Patched` 경로로 복귀한다. (`scroll-reuse`의 `browser_scroll.rs`) · [나머지 영역 분리](../pixel/engine/crates/pixel-kitty/src/present/patched.rs#L70) · [패치 병합](../pixel/engine/crates/pixel-kitty/src/present/layer.rs#L249)

### 직접 블릿 + 서브사각형 재사용 A/B 검증 (1360×1248, DPR 2, 120fps)

격리된 Rex 서버(`rex 0.1.0-preview.21`, 압축 SHM `miniz_oxide` 레벨 1, `Patched`)에서 기존 압축 SHM(`base`: `cshm-app`)과 후보(`cand`: `exp-app`)를 워크로드마다 `base -> cand -> cand -> base` 순서로 2회씩 단독 실행한 범위다. 네이티브 처리는 `(frame - present.wait) + surface.convert`이며, 소켓 도착 간격은 Rex Unix 데이터 소켓 기준이다. **Rex GUI 앱의 실제 화면 표시(scanout) 시점은 이 하네스에서 계측하지 않았다.**

| 워크로드 (120fps) | 구분 | 소켓 FPS | 네이티브 p95 (p99) | 7ms 초과 | `paint.surface` p95 / max | 압축 입력 (MB/f) | 소켓 전송량 | 소켓 간격 p95 (PTY p95) | 스크롤 매치 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| CodeMirror 편집·선택 4회 (툴바·스크롤바 표시) | `base` | 119.95–120.01 | 5.611–5.639ms (5.738–5.796) | 0–1 | 0.276–0.334 / 0.642–1.972ms | 5.456–5.458 | 45.02–45.04 MB/s | 8.729–8.767ms (8.339–8.342) | 0 / 665 |
| **CodeMirror 편집·선택 4회 (툴바·스크롤바 표시)** | **`cand`** | **120.02–120.06** | **2.342–2.428ms (2.493–2.590)** | **0** | **0.384–0.404 / 0.409–0.537ms** | **0.273–0.274** | **2.41–2.42 MB/s** | **8.649–8.721ms (8.354–8.441)** | **665/665 – 666/666** |
| MEI 스크롤 + 차트 전환 4회 | `base` | 117.82–119.91 | 5.799–7.347ms (7.770–10.485) | 14–37 | 0.396–1.981 / 8.152–9.025ms | 5.064–5.082 | 24.72–24.73 MB/s | 9.881–11.226ms (8.342–9.710) | 0 / 633 |
| **MEI 스크롤 + 차트 전환 4회** | **`cand`** | **119.52–119.81** | **2.556–2.712ms (8.460–8.785)** | **9–10** | **0.351–0.361 / 0.363–0.418ms** | **0.448–0.460** | **2.67–2.71 MB/s** | **8.999–10.188ms (8.447–8.917)** | **581/590 – 626/635** |
| Markdown 2.4만 px/s | `base` | 120.02–120.03 | 2.910–3.043ms (6.003–6.364) | 0–2 | 0.386–0.421 / 2.931–6.259ms | 1.091–1.117 | 7.71–7.95 MB/s | 8.976–9.130ms (8.373–8.766) | 653–656 / 666 |
| **Markdown 2.4만 px/s** | **`cand`** | **119.96–119.97** | **2.977–3.014ms (3.077–3.122)** | **0** | **0.326–0.337 / 0.349–0.366ms** | **0.970–0.971** | **6.80–6.85 MB/s** | **8.755–9.101ms (8.360–8.779)** | **662/662 – 665/665** |
| Markdown 4.0만 px/s | `base` | 119.74–119.97 | 3.552–3.742ms (6.349–6.424) | 0 | 0.326–0.372 / 1.917–3.516ms | 1.735–1.758 | 12.27–12.51 MB/s | 9.363–9.634ms (8.361–9.240) | 633–637 / 665 |
| **Markdown 4.0만 px/s** | **`cand`** | **119.87–119.97** | **3.554–3.574ms (3.708–3.735)** | **0–3** | **0.331–0.336 / 0.373–0.468ms** | **1.448–1.454** | **10.17–10.27 MB/s** | **9.020–9.302ms (8.385–8.723)** | **665/666 – 666/667** |

- **픽셀 일치 및 와이어 검증**: `pixel-kitty` 단위 테스트의 가상 Kitty 디코더·합성기(`reconstructed_kitty_framebuffer_matches_canvas_across_scroll_edits_clip_change_and_fallback`)로 툴바+스크롤바 표시, 동시 스크롤+선택·편집, 정지 커서 깜빡임, 헤더 높이 변경(44→112px), 전면 내비게이션 복귀, 잘못된 이동 힌트 및 고의 오프셋(`origin_y + 173`) 주입까지 모든 프레임에서 복원 프레임버퍼가 캔버스와 바이트 단위로 일치함을 확인했다. 실측 `cm-edit` 와이어 캡처(`validate-cshm-wire.py`)에서도 95/95 zlib 이미지가 정상 복원되었다.

### 저대역폭(~1 MB/s) 최적화 및 역순 A/B 검증 (`e45ac73` vs 후보)

원격·모바일 접속 시 안정적인 ~1 MB/s 대역폭을 목표로 네이티브 처리 예산(<7ms)과 100% 무손실 정확성을 유지한 채 4가지 전송 절감을 추가 적용했다.

1. **2-tier 스트라이프 패치 + eager full-stripe 재전송 비활성화** (`layer.rs`): 압축 SHM 경로에서 스트라이프 완성 시 중복 풀 업로드를 유발하던 `eager_consolidate`를 끄고(`MAX_PATCHES: 6 → 10`), 서로 겹치지 않는 스크롤 유입 밴드(`base`, `z=0`)와 편집·선택 오버레이(`patches`, `z=1`)를 분리했다. 선택·편집 시 좁은 영역만 `z=1`로 올려 풀 스트라이프(672KB) 팽창과 꼬리 지연을 함께 제거했다.
2. **소형 패치 압축 하한 인하 + 적응형 zlib 레벨** (`payload.rs`): `MIN_COMPRESSED_SHM_BYTES`를 `16 KiB → 1 KiB`로 낮추고, `<= 256 KiB` 패치는 `miniz_oxide` 레벨 5, `> 256 KiB` 대형 프레임은 레벨 1을 사용한다.
3. **표면 나머지 영역 픽셀 diff 축소 + 1행 깜빡임 커서 보정** (`browser_scroll.rs`, `patched.rs`): `BrowserScroll`을 `detect` → `tighten_unchanged` → `commit_previous`로 분리해 변경 없는 고정 헤더/여백/스크롤바의 업로드를 0B로 줄이고, 1행의 좁은 깜빡임 커서(`<10%` 폭)가 `scroll_rect` 상단을 잘라내지 않도록 보정했다.
4. **3-band 라운드 서피스 하단 10px(`B2`) 편입** (`browser_scroll.rs`, `patched.rs`): `opaque_bands`가 생성하는 `B0/B1/B2` 내부의 최대 높이 직사각형(`inner`)을 `scroll_bounds`로 선택해 라운드 코너 타일(`10×10`)을 건드리지 않고 하단 10px 스크롤 띠 업로드를 제거했다.

격리된 Rex 서버(`1360×1248`, DPR 2, `base -> cand -> cand -> base` 2회 평균, 원본: `workload-results-lowbw-ab.json`):

| 워크로드 | 소켓 전송량 (MiB/s / MB/s) | raw zlib (MiB/s) | 네이티브 p95 / p99 (`>7ms` 2회 합) | 소켓 간격 p95 (수신 FPS) |
|---|---:|---:|---:|---:|
| **`cm-edit` 2.5 @ 120fps** | 2.74 → **1.04** (`2.87 → 1.09`, **-61.9%**) | 1.97 → **0.53** (**-73.0%**) | 2.585 → **3.022 ms** / 2.781 → 4.260 ms (`2 → 4`) | 9.339 → **8.803 ms** (119.29 fps) |
| **`cm-edit` 2.5 @ 60fps** | 1.96 → **0.90** (`2.05 → 0.94`, **-53.9%**) | 1.39 → **0.60** (**-57.0%**) | 3.053 → **2.969 ms** / 4.126 → **3.315 ms** (`4 → 1`) | 17.035 → **16.923 ms** (60.03 fps) |
| **`mei-interactive` 2.5 @ 120fps** | 2.57 → **1.29** (`2.69 → 1.36`, **-49.6%**) | 1.83 → **0.75** (**-59.2%**) | 2.350 → **2.963 ms** / 6.964 → 8.139 ms (`16 → 24`) | 8.601 → **8.480 ms** (119.98 fps) |
| **`markdown-fast` 24 @ 120fps** | 6.54 → **5.42** (`6.86 → 5.68`, **-17.3%**) | 4.82 → **3.98** (**-17.3%**) | 2.962 → **3.074 ms** / 3.073 → 3.277 ms (`0 → 0`) | 8.846 → **8.660 ms** (120.06 fps) |
| **`markdown-fast` 40 @ 120fps** | 9.62 → **8.64** (`10.09 → 9.06`, **-10.2%**) | 7.11 → **6.38** (**-10.3%**) | 3.417 → **3.608 ms** / 3.543 → 3.892 ms (`0 → 0`) | 8.820 → 9.549 ms (119.68 fps) |

- 추가 단위 테스트 3종(라운드 3-band 재구성, 1행 깜빡임 커서 + 저속 크롤, 다중 `base` 밴드 위 세로 선택 오버레이) 포함 `pixel-kitty` 78/78 통과. `validate-cshm-wire.py` 와이어 검증 통과(`cm-edit` 136/136, `mei-interactive` 128/128). **Rex GUI 실제 화면 스캔아웃 시점은 이 하네스에서 계측하지 않았다.**

### 스크롤 체감 응답성 개선 (트랙볼/마우스 휠 + 트랙패드 지연 단축)

트랙볼·마우스 휠과 트랙패드 양쪽의 둔탁함과 지연을 줄이기 위해 4가지를 수정했다.

1. **비정밀 휠(트랙볼/마우스) 네이티브 가속 전달** (`pixel-kitty/src/native/pairing.rs`): `if !precise { continue; }`로 버리던 비정밀 휠 이벤트를 Chromium(`kScrollbarPixelsPerCocoaTick = 40.0` CSS px)과 동일한 Cocoa 틱 스케일로 변환해 정밀 델타 경로로 전달하도록 변경했다. 기존 PTY SGR 틱 경로의 고정 40px + 200ms 스무스 스크롤(24프레임) 지연을 제거해 1프레임(약 3.5ms) 즉시 반응과 macOS HID 가속을 복원했다. `HOLD_LIMIT`는 400px로 확장하되 미보정 첫 플릭 최소 1건은 보존하고, 팬 바깥 커서(`Verdict::Discard`)는 즉시 차단한다.
2. **프레임 페이싱 대기(`present.wait`) 및 휠 반환 지연 단축** (`pixel-core/src/engine/frame.rs`, `mod.rs`): 유휴 후 첫 프레임(`!paced`)에서는 `schedule_present(None)`으로 즉시 전송하고, 연속 프레임은 최근 32프레임 p90 + 0.4ms(범위 1.0–4.0ms, 프레임당 0.2ms 완화)로 단축했다. `EngineEvent::Wheel`이 발생한 펌프에서는 후행 `self.frame()`을 건너뛰어 Node/Electron으로 휠 이벤트를 즉시 반환한다.
3. **비동기 창 프로브** (`pixel-kitty/native-scroll-helper.swift`): `PHASE_BEGAN` 및 커서 이동·비정밀 휠의 `CGWindowListCopyWindowInfo`(평균 약 2.7ms)를 `s ...` 송신 이후 전용 시리얼 큐(`pixel.window-probe`)로 분리했다.
4. **휠 이벤트 실좌표 반영** (`pixel/packages/pixel/src/web/input.ts`): `wheel`/`wheelTick`/`pinch`가 직전 포인터 좌표(`lastX/lastY`) 대신 실제 스케일된 `(event.x, event.y)`를 사용하도록 수정했다.

교차 A/B(`282a74b` vs 후보, `cm-edit` 2.5, `base -> cand -> cand -> base`, 고부하 환경 동일 조건):
- **120fps**: `frame` p50 `6.44–6.50 → 2.46–2.98ms`(p95 `7.54–7.55 → 4.23–4.24ms`), `present.wait` p50 `4.84–4.89 → 1.11–1.65ms`, 네이티브 처리 p95 `2.78–2.81 → 2.77–2.83ms`, 소켓 간격 p95 `13.88–15.64 → 12.73–13.80ms`, 소켓 전송량 `1.24–1.26 → 1.11–1.29 MiB/s`.
- **60fps**: `frame` p95 `7.35–7.50 → 4.03–4.04ms`, 네이티브 처리 p95 `3.21–3.23 → 3.03–3.08ms`, 소켓 간격 최대 `34.19–35.86 → 27.46–30.74ms`, 소켓 전송량 `0.84–0.98 → 0.83–0.93 MiB/s`. **Rex GUI 실제 화면 스캔아웃 시점은 이 하네스에서 계측하지 않았다.**

### 스크롤 재사용 120Hz 부드러움 개선 (Kitty `a=p` 4~10배 축소 + `OpaqueShapeChanged` 안정화)

`282a74b`에서 압축 SHM의 스트라이프 병합을 끄면서 120Hz 저속 트랙패드 스크롤 시 프레임당 `a=p` 배치가 56~140건까지 늘고, 오버레이 스크롤바 출현·고속 플릭에 `OpaqueShapeChanged` 풀 프레임이 연발하던 문제를 수정했다.

1. **압축 SHM 스마트 스트라이프 병합 + 프레임당 압축 예산** (`layer.rs`, `payload.rs`, `patched.rs`, `lib.rs`): `has_ready_payload`가 압축 SHM을 막던 조건을 풀고, 완성된 128px 스트라이프를 프레임당 1장씩 1개 이미지로 병합하되(`base.len() >= 2` 또는 `patches.len() >= 4`), 이미 완성된 스트라이프 위의 편집·선택은 `z=1` 오버레이로 유지한다. 진입 중인 스트라이프도 `MAX_BASE_PIECES = 6`에서 압축 병합하고, 프레임 누적 압축 입력 `<= 256 KiB`일 때 1장(`<= 768 KiB`)에만 zlib 레벨 5를 써서 단일 병합 압축률(-28%)과 다중 스트라이프 재전송 꼬리 지연(`< 6.5ms`)을 동시에 확보했다.
2. **오버레이 스크롤바·고속 플릭 `OpaqueShapeChanged` 차단** (`browser_scroll.rs`): 활성 스크롤 중 우측 24px 오버레이 스크롤바 마진을 허용하고 좁은 우측 재적합을 제거했다. 재적합은 수직 `>= 24px` 또는 폭 `>= 32px` 변화 + 45프레임 쿨다운으로 제한하고, 활성 탐색은 기존 `min(512, h/3)` 우선 탐색 후 미스 시 `min(960, 2h/3)` 2단계 탐색으로 확장했으며 이탈 유예를 `FULL_REPLACE_BAD_FRAMES = 4`, `HIGH_DIFF_BAD_FRAMES = 10`으로 늘렸다.

격리 Rex 서버 검증(`1360×1248`, DPR 2, `validate-cshm-wire.py` 130/130 통과, `pixel-kitty` 80/80 통과):
- **`cm-edit` 120fps**: `a=p` 배치 **`56.1 → 13.6/프레임` (-75.8%)**, 스크롤 매치 `654/654`, 소켓 `1.34 MiB/s` (`1.40 MB/s`), 네이티브 p95 `3.44ms` / p99 **`4.14ms`**, 소켓 간격 p95 `10.99ms` (`118.01 fps`).
- **`cm-edit` 60fps**: `a=p` 배치 **`34.3 → 11.6/프레임`**, 소켓 `1.31 MiB/s` (`1.37 MB/s`), 네이티브 p95 `4.22ms` / p99 **`6.08ms`**, 소켓 간격 p95 `19.02ms` (`59.97 fps`).
- **`mei-interactive` 120fps**: `a=p` 배치 **`51.3 → 13.8/프레임` (-73.1%)**, 소켓 **`1.10 MiB/s`** (`1.15 MB/s`), 네이티브 p95 `3.24ms` / p99 **`6.11ms`**, 소켓 간격 p95 `11.15ms` (`117.19 fps`). **Rex GUI 실제 화면 스캔아웃 시점은 이 하네스에서 계측하지 않았다.**

### 실제 Rex GUI 120Hz 스캔아웃 계측(`ScreenCaptureKit`) 및 광폭 페이지 중앙 여백 버그 수정

MacBook Pro 내장 120Hz 디스플레이(`1496×939 pt`, 2x Retina)의 실제 Rex GUI 창에 동일한 120Hz macOS 트랙패드 `CGEvent` 제스처(G1: `-8 pt/f` 정속 글라이드 + 관성, G2: `-10..-33 pt/f` 고속 플릭 + 관성)를 주입하고 `ScreenCaptureKit`(120fps)으로 실제 화면 픽셀 갱신을 계측했다.

- **발견 및 수정한 광폭 페이지 버그** (`browser_scroll.rs`): 전체 화면(`2866px` 폭) CodeMirror처럼 본문이 좌측에 치우치고 중앙 64px 컬럼이 빈 흰 여백인 페이지에서 `match_active()`가 중앙 1개 스트립만 탐색해 매 프레임 미스(`present.layer` p50 `9.78ms`, `OpaqueShapeChanged=8`, `subrect=28`)가 나던 버그를 발견했다. `probe_strips`를 5개 수평 스트립(`1/2, 1/4, 1/8, 3/4, 7/8`)으로 확장하고, `ActiveScroll`이 직전 성공 스트립을 기억해 우선 탐색(실패 시 나머지 스트립 폴백)하도록 수정했다(`pixel-kitty` 81/81 통과). 수정 후 동일 전체 화면에서 `OpaqueShapeChanged` `8 → 2`(초기 1회 + 스크롤 진입 1회), `subrect` `28 → 1`, `present.layer` p50 `9.78 → 1.00ms`, `frame` p50 `11.88 → 3.55ms`로 정상화되었다.

**실제 120Hz 화면 스캔아웃 비교** (`CodeMirror 6`, 전체 화면 `1496×939 pt` = `2992×1878 px`, 동일 120Hz 트랙패드 `CGEvent`):

| 모드 | 첫 화면 반응 지연 | G1 정속 실화면 FPS | G1 간격 p50 / p95 / max | G1 스텝 편차 | G2 플릭 실화면 FPS | G2 간격 p95 / max (이동량) |
|---|---:|---:|---:|---:|---:|---:|
| 네이티브 Chromium (기준선) | 34.4 ms | 100.1 fps | 9.2 / 13.8 / 17.9 ms | 3.22 pt | 97.3 fps | 17.2 / 27.1 ms (1210 pt) |
| 작업 전 순정 `v0.15.5` (Rex) | 128.4 ms | 40.2 fps | 17.4 / 40.9 / 86.3 ms | 14.04 pt | 25.2 fps | 59.9 / 234.5 ms (555 pt) |
| **최적화 `REUSE=1` (Rex, 광폭 수정)** | 108.8 ms* | **62.2 fps** | **14.2 / 22.7 / 64.7* ms** | 7.77 pt | **71.0 fps** | **24.5 / 46.4 ms (1210 pt)** |
| 최적화 `REUSE=0` (Rex, 압축 SHM만) | 78.4 ms | 63.6 fps | 13.8 / 29.0 / 33.1 ms | 6.14 pt | 59.6 fps | 30.9 / 52.4 ms (1210 pt) |

`*` `REUSE=1`의 첫 지연(108.8ms)과 G1 max(64.7ms)는 스크롤 모드 최초 진입 1회(`OpaqueShapeChanged`) 비용이며, 진입 이후 G1 p95(22.7ms)와 G2 플릭(71.0 fps, p95 24.5ms, max 46.4ms)은 모든 Rex 모드 중 가장 우수했다. 단독 Electron OSR은 전체 화면(`1447×837`)에서도 `109.7 fps`까지 렌더하지만, Rex GUI가 정속 Kitty 갱신에서 주로 60Hz(`16.6ms`) 주기로 스캔아웃하면서 비동기 120Hz 입력과 박자 간섭이 발생한다.

### VSync 정렬·고프레임 오버샘플링 실험 및 OSR 2× 오버샘플링 적용

우측 분할 마크다운 뷰어(`consolidated_review_report.md`)에서 실제 120Hz Rex GUI 스캔아웃 떨림 원인을 추가 검증했다.

- **`CVDisplayLink` VSync 정렬(120Hz, 미채택)**: `phase=7200µs`에서 엔진 송출은 `8.3ms` 정배수로 정렬(`dups 9–16 → 2–3`, `G1/G2 p95 21–25 → 17.7–18.1ms`)되었으나, 정속 스크롤 중 Rex GUI 자체가 `16.6ms`(60Hz)로 스캔아웃할 때 `8, 24, 8, 24 pt` 교대 튐(`std 6.6–7.7 pt`)은 해소되지 않았고 60fps 설정에서는 오히려 퇴행(`50–52 fps`)해 메인 경로에 넣지 않았다.
- **180/240Hz 오버샘플링 + 4ms 휠 분할(미채택)**: 단독 OSR은 `--disable-frame-rate-limit --disable-gpu-vsync` + 240Hz 휠로 `235.9 fps`(`p50 4.1ms`)까지 나오지만, Rex 실환경에서는 Chromium GPU 컴포지터가 불안정해져 240Hz 플릭이 `49.0 fps`(`dups=39`)로 떨어지고 180Hz도 `std 8.71 pt`로 악화되었다.
- **`render.fps=60`용 OSR 2× 오버샘플링 + 정밀 대기(채택)**: 기존 `render.fps=60`은 Electron OSR까지 60Hz로 내려 OSR↔엔진 클럭 충돌로 `44.3 fps, dups=27, p95=35.1ms, std=8.18 pt`가 발생했다. `pixel/packages/pixel/src/web/frame-rate.ts`가 `requested < display`일 때 OSR을 `min(display, requested * 2)`(120Hz 화면에서 60fps 선택 시 OSR 120Hz 유지)로 2× 오버샘플링하고, `pixel-core/src/engine/mod.rs`의 `frame_due` 최소 `1ms` 올림 대기를 제거하자, `render.fps=60` 실화면 결과가 **`58.8–60.1 fps`, `p50 16.6ms`, 스텝 편차 `2.24–4.84 pt`(평균 `3.66 pt` — 120Hz의 `7.1–8.4 pt` 대비 절반 이하, 매 프레임 균일 `16, 16, 16 pt`)**로 크게 안정화되었다.

### 모바일·원격(Rex Tailscale/iOS) 자동 저대역폭·저지연 모드

로컬 Mac의 Rex 서버 안에서 실행되는 `terminal-browser`는 로컬 SHM(`FrameTransport::Shared`)을 쓰므로 기존에는 대역폭 제한이 `None`이었고, 모바일(iPhone `Rex Dev` via Tailscale) 접속 시에도 ① SGR 휠 틱마다 Chromium 200ms 스무스 스크롤(12~24프레임), ② 120fps·무손실 RGBA zlib 레벨 1 풀 프레임 버스트, ③ 유휴 400ms 후 자동 풀 플래튼(`Flatten::Idle`)이 그대로 모바일 망으로 쏟아지며 버퍼블로트·클릭/내비게이션 지연이 발생했다. 로컬 Mac 품질·성능을 100% 유지하면서 원격 클라이언트가 붙을 때만 자동 전환되도록 5가지를 추가했다.

1. **즉시 반응 SGR 휠 틱** (`pixel/packages/pixel/src/web/input.ts`): macOS에서 로컬 트랙패드/마우스는 이미 `native-scroll-helper`(`precise: true`)를 타므로, 원격/모바일 PTY SGR 틱만 도달하는 `wheelTick()`에 `hasPreciseScrollingDeltas: true`(기본 활성, `TERMINAL_BROWSER_INSTANT_WHEEL_TICKS=0`으로 해제 가능)를 적용해 200ms 스무스 스크롤 꼬리 프레임을 제거했다.
2. **원격 전용 4-bit RGB LUT 양자화 + zlib 레벨 5 + 스트라이프 중복 업로드 완화** (`pixel-kitty/src/payload.rs`, `layer.rs`, `patched.rs`): `remote_mode`가 켜졌을 때만 업로드 직전 스크래치 버퍼에 RGB 4-bit 균등 양자화(`0`/`255`·알파 보존, 2× Retina 해상도 유지, `TERMINAL_BROWSER_REMOTE_QUANT=4|5|0` 설정 가능) + 전 크기 zlib 레벨 5를 적용하고, 스크롤 유입 스트라이프의 중복 병합(`completing_base`) 및 400ms 후 `idle_flatten_at()` 풀 플래튼을 억제한다. 캔버스·diff 기준 픽셀은 무손실로 유지된다.
3. **실제 SHM 와이어 바이트 계상 + 원격 대역폭 페이싱** (`pixel-kitty/src/payload.rs`, `present/mod.rs`, `lib.rs`, `pixel-terminal/src/presenter.rs`, `pixel-core/src/engine/frame.rs`): `hand_off_shm_with`가 업로드한 바이트의 base64 확장 크기(`len * 4 / 3`)를 `frame_wire_bytes`에 누적해 `write_synchronized()`가 실제 Rex 송신 바이트를 반환하도록 수정하고, `remote_mode`에서는 `1.2 MB/s`(`TERMINAL_BROWSER_REMOTE_BW_BPS` 설정 가능, `frame_debt` 상한 `0.35s`) 제한을 적용해 페이지 전환·클릭 직후 중간 로딩 프레임을 엔진 내부에서 자동 병합한다.
4. **자동 원격 Rex 클라이언트 감지 + 30fps 자동 캡** (`browser/src/session/session.tsx`, `pixel/packages/pixel/src/react/core.ts`, `pixel-node/src/terminal_ops.rs`): `REX_SESSION`이 존재하면 `rex client ls --json`을 비동기(시작 시·리사이즈 시·3초 주기) 조회해 `connection_state === "connected" && principal.transport !== "unix"` 클라이언트가 현재 세션에 붙어 있으면 자동으로 `remoteMode=true`와 `30fps` 캡(`TERMINAL_BROWSER_REMOTE_FPS`, OSR 2× 오버샘플링으로 60Hz 유지)을 켜고, 연결이 끊기면 즉시 로컬 설정(무손실·60/120fps)으로 복귀한다(`TERMINAL_BROWSER_REMOTE=1|0` 수동 강제 지원).

**격리 Rex 서버 검증** (`1360×1248`, DPR 2, `settings.json`은 `render.fps=120` 동일, `validate-cshm-wire.py` `cm-edit` 144/144 · `markdown` 143/143 정상 복원):

| 시나리오 | Local (`REMOTE=0`) | Remote (`REMOTE=1`) | 변화 |
|---|---:|---:|---|
| `cm-edit` 2.5 @ 120fps 설정 | 120.0 fps · **1.34 MiB/s** (`p95 8.7ms`, 667/667) | **30.1 fps · 0.55 MiB/s** (`p95 36.5ms`, 167/167) | 전송량 **-59% (2.44×↓)**, 로컬 0% 퇴행 |
| `cm-edit` 2.5 @ 60fps 설정 | 60.0 fps · **1.36 MiB/s** (`p95 17.6ms`) | — | 로컬 60fps 0% 퇴행 |
| `markdown-fast` 6 (초당 5화면) | 120.2 fps · **1.69 MiB/s** (`a=p 7,336`) | **30.0 fps · 0.68 MiB/s** (`a=p 2,198`, 167/167) | 전송량 **-60% (2.48×↓)**, `a=p` **-70%** |
| `markdown-fast` 24 (초당 20화면 극한) | 119.7 fps · **5.65 MiB/s** | **1.13 MiB/s** (6.3 fps, `1.2 MB/s` 버짓 클램프) | 전송량 **-80% (5.0×↓)**, 버퍼블로트 차단 |
| 초기 페이지 로드 (`CodeMirror 6`) | 28–31 프레임 · **555–568 KiB** | **12 프레임 · 330.7 KiB** | 프레임 **-57%**, 로드 바이트 **-41%** |

## 남은 과제

1. **초기 스크롤 진입 1프레임 스파이크 완화(선택)** — 페이지 최초 스크롤 시작 시 `OpaqueShapeChanged`로 전체 스트라이프를 1회 초기화하는 비용(~65ms)이 1회 발생한다. 이후 연속 스크롤/플릭에서는 재발하지 않는다.
2. **MEI 차트 전환 2프레임 플래튼 추가 완화(선택)** — MEI의 전체 폭 차트 애니메이션(변화율 ≥85%)에서는 `FULL_REPLACE_BAD_FRAMES=4`로도 전체 화면 교체 시 플래튼이 발생할 수 있다. 필요하면 부분 애니메이션 허용 임계치를 추가 조정할 수 있다.

## 재현 자료

이전 실험 파일은 `/tmp/rex-scroll.eyggSd/fixture/` 아래에 있다. OS가 정리할 수 있는 임시 자료이므로 후속 세션에서 먼저 존재 여부를 확인한다.

| 파일 | 용도 |
|---|---|
| `rex-compressed-shm.experimental.patch` | `f7d8788` 기준 압축 SHM 실험 패치. 로컬 Rex와 `Patched` 경로에 제한된 옵트인이다. |
| `direct-blit-and-subrect-scroll.patch` | 직접 BGRA/이미지/컴포즈 블릿, `paint.surface` 분기 스팬, 서브사각형 스크롤 재사용, 고정점 패치 병합 패치. 저장소 워킹 트리에 적용됨. |
| `workload-results.json`, `workload-results-120fps.json` | 기존 자동 전송과 압축 SHM 비교, 네 워크로드의 120fps 재측정. |
| `workload-results-libdeflate.json`, `workload-results-clip-editor.json` | 압축기 비교와 편집기가 뷰포트를 채운 경우의 결과. |
| `workload-results-subrect-ab.json`, `run-full-ab-v2.sh` | 직접 블릿 + 서브사각형 스크롤 재사용의 4개 워크로드 교차 A/B(`base -> cand -> cand -> base`) 결과와 실행 스크립트. |
| `workload-results-lowbw-ab.json`, `run-lowbw-ab.sh` | 저대역폭 최적화(2-tier 스트라이프 패치, 적응형 zlib 레벨, 3-band 라운드 서피스) 5개 케이스 역순 A/B 결과와 실행 스크립트. |
| `exp-subrect-terminal-browser` | 격리 후보 앱(`/tmp/rex-scroll.eyggSd/exp-app`, 압축 SHM + 직접 블릿 + 서브사각형 재사용) 실행 래퍼. |
| `codemirror-real/index.html` | CodeMirror 6와 TypeScript 3,960줄을 담은 실제 편집기 테스트 페이지. |
| `bench-workloads-120-normalize.py`, `bench-workloads-clip-editor.py` | 120fps 워크로드와 편집기 뷰포트 실험용 하네스. |
| `run-libdeflate-ab.sh`, `validate-cshm-wire.py` | 압축기 A/B 실행 순서와 Rex 소켓의 Kitty zlib 본문 검증. |
| `open-compressed-comparison` | 실제 Rex 탭에서 `raw` 또는 `compressed` MEI 비교를 열었던 60fps 런처. |

격리 앱을 다시 스테이징할 때 `cli/`와 `browser/`는 실제로 복사한다. `cli/`를 설치본으로 심볼릭 링크하면 CLI가 자기 위치에서 전역 `browser/`를 찾아 후보 네이티브 모듈을 건너뛴다. 압축 실험은 시작 로그의 `transport=Shared`, `enabled=true`와 프로파일의 `kitty.compress_shm`을 확인한다. libdeflate 시험에서는 `kitty.libdeflate_upload`도 확인한다. MEI에서 초기 자동 줌이 달라지면 격리 탭에 `Ctrl+0`을 보낸 뒤 CSS 뷰포트 673×601 및 DPR 2를 확인하고 측정한다.
