//! Fixed-capacity circular byte buffer for terminal output replay (ADR 0010 §2.3).
//!
//! Caps per-session output history at `DEFAULT_RING_BUFFER_CAPACITY` (1 MiB) in
//! O(1) bounded memory and aligns wrapped snapshots to a valid UTF-8 boundary so
//! re-attaching a terminal card never feeds a split leading multi-byte sequence
//! into xterm.js.

/// Default per-session ring buffer cap: 1 MiB (ADR 0010 §2.3).
pub const DEFAULT_RING_BUFFER_CAPACITY: usize = 1024 * 1024;

/// Bounded circular byte buffer with lazy growth up to `capacity`.
#[derive(Debug)]
pub struct ByteRingBuffer {
    buf: Vec<u8>,
    capacity: usize,
    /// Index of the oldest byte when `wrapped == true`; always `0` before wrapping.
    head: usize,
    wrapped: bool,
}

impl ByteRingBuffer {
    pub fn new(capacity: usize) -> Self {
        assert!(capacity > 0, "ring buffer capacity must be > 0");
        Self {
            buf: Vec::new(),
            capacity,
            head: 0,
            wrapped: false,
        }
    }

    pub fn with_default_capacity() -> Self {
        Self::new(DEFAULT_RING_BUFFER_CAPACITY)
    }

    #[cfg(test)]
    pub fn capacity(&self) -> usize {
        self.capacity
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.buf.len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    #[cfg(test)]
    pub fn has_wrapped(&self) -> bool {
        self.wrapped
    }

    /// Appends raw bytes, overwriting the oldest bytes once `capacity` is reached.
    pub fn push(&mut self, data: &[u8]) {
        if data.is_empty() {
            return;
        }

        // Fast path: incoming slice alone fills or exceeds capacity.
        if data.len() >= self.capacity {
            let tail = &data[data.len() - self.capacity..];
            if data.len() > self.capacity || !self.buf.is_empty() {
                self.wrapped = true;
            }
            self.buf.clear();
            self.buf.extend_from_slice(tail);
            self.head = 0;
            return;
        }

        if !self.wrapped {
            let remaining = self.capacity - self.buf.len();
            if data.len() <= remaining {
                self.buf.extend_from_slice(data);
                return;
            }

            // Fill remaining tail, then wrap overflow into the front.
            let (first, overflow) = data.split_at(remaining);
            self.buf.extend_from_slice(first);
            self.buf[..overflow.len()].copy_from_slice(overflow);
            self.head = overflow.len();
            self.wrapped = true;
            return;
        }

        // Already at full capacity (`self.buf.len() == self.capacity`).
        let tail_space = self.capacity - self.head;
        if data.len() <= tail_space {
            self.buf[self.head..self.head + data.len()].copy_from_slice(data);
            self.head = (self.head + data.len()) % self.capacity;
        } else {
            let (first, second) = data.split_at(tail_space);
            self.buf[self.head..].copy_from_slice(first);
            self.buf[..second.len()].copy_from_slice(second);
            self.head = second.len();
        }
    }

    /// Returns all currently retained bytes in chronological order.
    pub fn snapshot_bytes(&self) -> Vec<u8> {
        if !self.wrapped || self.head == 0 {
            return self.buf.clone();
        }
        let mut out = Vec::with_capacity(self.buf.len());
        out.extend_from_slice(&self.buf[self.head..]);
        out.extend_from_slice(&self.buf[..self.head]);
        out
    }

    /// Returns retained bytes in chronological order, dropping at most 3 leading
    /// UTF-8 continuation bytes (`0b10xx_xxxx`) if the buffer wrapped mid-codepoint.
    pub fn utf8_safe_snapshot(&self) -> Vec<u8> {
        let mut bytes = self.snapshot_bytes();
        if !self.wrapped || bytes.is_empty() {
            return bytes;
        }

        let mut drop_count = 0usize;
        while drop_count < bytes.len() && drop_count < 3 && (bytes[drop_count] & 0xC0) == 0x80 {
            drop_count += 1;
        }
        if drop_count > 0 {
            bytes.drain(..drop_count);
        }
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_exact_bytes_when_below_and_at_capacity() {
        let mut rb = ByteRingBuffer::new(16);
        assert!(rb.is_empty());
        assert_eq!(rb.len(), 0);
        assert!(!rb.has_wrapped());
        assert_eq!(rb.snapshot_bytes(), b"");

        rb.push(b"hello ");
        rb.push(b"world");
        assert_eq!(rb.len(), 11);
        assert!(!rb.has_wrapped());
        assert_eq!(rb.snapshot_bytes(), b"hello world");

        // Reach exact capacity (16 bytes) without wrapping.
        rb.push(b"12345");
        assert_eq!(rb.len(), 16);
        assert!(!rb.has_wrapped());
        assert_eq!(rb.snapshot_bytes(), b"hello world12345");
    }

    #[test]
    fn wraps_and_preserves_chronological_order_past_1_mib() {
        let mut rb = ByteRingBuffer::with_default_capacity();
        assert_eq!(rb.capacity(), 1024 * 1024);

        // Push 1.5 MiB in 32 KiB chunks with identifiable byte patterns.
        let chunk_size = 32 * 1024;
        let total_chunks = 48usize; // 48 * 32 KiB = 1.5 MiB
        for i in 0..total_chunks {
            let chunk = vec![(i % 251) as u8; chunk_size];
            rb.push(&chunk);
        }

        assert_eq!(rb.len(), DEFAULT_RING_BUFFER_CAPACITY);
        assert!(rb.has_wrapped());

        let snap = rb.snapshot_bytes();
        assert_eq!(snap.len(), DEFAULT_RING_BUFFER_CAPACITY);

        // Last 32 chunks (indices 16..48) must appear in exact chronological order.
        for (offset_idx, chunk_idx) in (16..total_chunks).enumerate() {
            let start = offset_idx * chunk_size;
            let expected = (chunk_idx % 251) as u8;
            assert!(
                snap[start..start + chunk_size]
                    .iter()
                    .all(|&b| b == expected),
                "mismatch in chunk {chunk_idx}"
            );
        }
    }

    #[test]
    fn handles_single_push_larger_than_capacity() {
        let mut rb = ByteRingBuffer::new(8);
        rb.push(b"abc");
        rb.push(b"0123456789ABCDEF");
        assert!(rb.has_wrapped());
        assert_eq!(rb.len(), 8);
        assert_eq!(rb.snapshot_bytes(), b"89ABCDEF");

        // Subsequent small wraps continue cleanly from head = 0.
        rb.push(b"xyz");
        assert_eq!(rb.snapshot_bytes(), b"BCDEFxyz");
    }

    #[test]
    fn trims_split_leading_utf8_continuation_bytes_after_wrap() {
        // Each CJK character is 3 UTF-8 bytes.
        // "你好世界" = 12 bytes. With capacity 10, the oldest 2 bytes of '你' are
        // dropped, leaving 1 continuation byte followed by "好世界" (valid UTF-8).
        let mut rb = ByteRingBuffer::new(10);
        rb.push("你好世界".as_bytes());
        assert!(rb.has_wrapped());
        assert_eq!(rb.snapshot_bytes().len(), 10);

        let safe = rb.utf8_safe_snapshot();
        let decoded = std::str::from_utf8(&safe).expect("wrapped snapshot must be valid UTF-8");
        assert_eq!(decoded, "好世界");
    }

    #[test]
    fn does_not_trim_bytes_before_wrap() {
        let mut rb = ByteRingBuffer::new(16);
        let raw = [0x80u8, 0x81, b'a', b'b'];
        rb.push(&raw);
        assert!(!rb.has_wrapped());
        assert_eq!(rb.utf8_safe_snapshot(), raw);
    }
}
