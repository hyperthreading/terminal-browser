use std::io;
use std::time::{Duration, Instant};

use crate::{FrameTransport, Kitty, fill_shm, open_shm};

const HANDOFF_STALE_AFTER: Duration = Duration::from_secs(3);
const HANDOFF_MAX_PENDING: usize = 4096;
const MIN_COMPRESSED_SHM_BYTES: usize = 1024;

pub(super) enum Payload {
    Shm(String),
    File(std::path::PathBuf),
}

impl Payload {
    fn remove(self) {
        match self {
            Payload::Shm(name) => {
                let _ = rustix::shm::unlink(&name);
            }
            Payload::File(path) => {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Payloads {
    seq: u64,
    pending: std::collections::VecDeque<(Instant, Payload)>,
}

impl Payloads {
    fn next_seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    fn track(&mut self, payload: Payload) {
        self.remove_stale();
        self.pending.push_back((Instant::now(), payload));
    }

    pub(super) fn remove_stale(&mut self) {
        while let Some((at, _)) = self.pending.front() {
            if at.elapsed() < HANDOFF_STALE_AFTER && self.pending.len() <= HANDOFF_MAX_PENDING {
                break;
            }
            self.remove_front();
        }
    }

    pub(super) fn remove_all(&mut self) {
        while !self.pending.is_empty() {
            self.remove_front();
        }
    }

    fn remove_front(&mut self) {
        if let Some((_, payload)) = self.pending.pop_front() {
            payload.remove();
        }
    }
}

impl Kitty {
    pub(super) fn shm_name(&self, seq: u64) -> String {
        format!("/px-{}-{}-{seq}", std::process::id(), self.terminal_id)
    }

    pub(super) fn shm_probe_name(&self) -> String {
        format!("/px-{}-{}-probe", std::process::id(), self.terminal_id)
    }

    fn temp_payload_path(&self, seq: u64) -> std::path::PathBuf {
        std::env::temp_dir().join(format!(
            "tty-graphics-protocol-px-{}-{}-{seq}.rgba",
            std::process::id(),
            self.terminal_id
        ))
    }

    fn hand_off_shm_with(&mut self, len: usize, fill: impl FnOnce(&mut [u8])) -> io::Result<String> {
        self.payload_bytes += len;
        let prefix = self.shm_name(0);
        let pool = self.shm_pool.get_or_insert_with(|| crate::shm_pool::ShmPool::new(prefix));
        if let Some(mut region) = pool.take(len) {
            pixel_core::profiler::span_arg("kitty.shm_payload", Some(len as u64), || {
                fill(&mut region.bytes()[..len]);
            });
            let name = region.name.clone();
            if let Some(model) = self.watched_screen() {
                model.remember_payload(&name, &region.bytes()[..len]);
            }
            self.payloads.track(Payload::Shm(name.clone()));
            return Ok(name);
        }
        let seq = self.payloads.next_seq();
        let name = self.shm_name(seq);
        let fd = match open_shm(&name, len) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                let _ = rustix::shm::unlink(&name);
                open_shm(&name, len)?
            }
            other => other?,
        };
        let model = self.watched_screen();
        pixel_core::profiler::span_arg("kitty.shm_payload", Some(len as u64), || {
            fill_shm(&fd, len, |out| {
                fill(out);
                if let Some(model) = model {
                    model.remember_payload(&name, out);
                }
            })
        })?;
        self.payloads.track(Payload::Shm(name.clone()));
        Ok(name)
    }

    pub(crate) fn hand_off_shm(&mut self, data: &[u8]) -> io::Result<String> {
        self.hand_off_shm_with(data.len(), |out| out.copy_from_slice(data))
    }

    fn compresses_shared_upload(&self, len: usize) -> bool {
        self.compressed_shm && len >= MIN_COMPRESSED_SHM_BYTES
    }

    fn shared_compression_level(&self, len: usize) -> u8 {
        if len <= 256 * 1024 || (len <= 768 * 1024 && self.frame_compress_bytes <= 256 * 1024) {
            5
        } else {
            1
        }
    }

    fn hand_off_shared_upload(&mut self, pixels: &[u8]) -> io::Result<(String, Option<usize>)> {
        if self.compresses_shared_upload(pixels.len()) {
            let level = self.shared_compression_level(pixels.len());
            self.frame_compress_bytes = self.frame_compress_bytes.saturating_add(pixels.len());
            let compressed = pixel_core::profiler::span_arg("kitty.compress_shm", Some(pixels.len() as u64), || {
                miniz_oxide::deflate::compress_to_vec_zlib(pixels, level)
            });
            if compressed.len() <= pixels.len() - pixels.len() / 4 {
                return Ok((self.hand_off_shm(&compressed)?, Some(compressed.len())));
            }
        }
        Ok((self.hand_off_shm(pixels)?, None))
    }

    fn hand_off_temp_file(&mut self, data: &[u8]) -> io::Result<String> {
        let seq = self.payloads.next_seq();
        let path = self.temp_payload_path(seq);
        self.payload_bytes += data.len();
        std::fs::write(&path, data)?;
        self.payloads.track(Payload::File(path.clone()));
        let name = path.to_string_lossy().into_owned();
        if let Some(model) = self.watched_screen() {
            model.remember_payload(&name, data);
        }
        Ok(name)
    }

    pub(crate) fn patch_medium(&self) -> Option<crate::kitty::Medium> {
        match self.transport {
            FrameTransport::Inline | FrameTransport::Host => None,
            FrameTransport::Shared => Some(crate::kitty::Medium::Shared),
            FrameTransport::File => Some(crate::kitty::Medium::Temporary),
        }
    }

    pub(crate) fn hand_off_payload(
        &mut self,
        medium: crate::kitty::Medium,
        len: usize,
        fill: impl FnOnce(&mut [u8]),
    ) -> io::Result<String> {
        match medium {
            crate::kitty::Medium::Shared => self.hand_off_shm_with(len, fill),
            crate::kitty::Medium::File | crate::kitty::Medium::Temporary => {
                let mut data = vec![0u8; len];
                fill(&mut data);
                self.hand_off_temp_file(&data)
            }
        }
    }

    pub(crate) fn hand_off_upload(
        &mut self,
        medium: crate::kitty::Medium,
        len: usize,
        fill: impl FnOnce(&mut [u8]),
    ) -> io::Result<(String, Option<usize>)> {
        if medium == crate::kitty::Medium::Shared && self.compresses_shared_upload(len) {
            let mut pixels = vec![0; len];
            fill(&mut pixels);
            self.hand_off_shared_upload(&pixels)
        } else {
            Ok((self.hand_off_payload(medium, len, fill)?, None))
        }
    }

    pub(crate) fn has_ready_payload(&self, medium: crate::kitty::Medium, len: usize) -> bool {
        medium != crate::kitty::Medium::Shared || self.shm_pool.as_ref().is_some_and(|pool| pool.has_ready(len))
    }

    pub(crate) fn hand_off_frame(&mut self, pixels: &[u8]) -> io::Result<Option<(crate::kitty::Medium, String, Option<usize>)>> {
        Ok(match self.transport {
            FrameTransport::Inline | FrameTransport::Host => None,
            FrameTransport::Shared => {
                let (name, compressed_size) = self.hand_off_shared_upload(pixels)?;
                Some((crate::kitty::Medium::Shared, name, compressed_size))
            }
            FrameTransport::File => Some((crate::kitty::Medium::File, self.write_frame_file(pixels)?, None)),
        })
    }

}
