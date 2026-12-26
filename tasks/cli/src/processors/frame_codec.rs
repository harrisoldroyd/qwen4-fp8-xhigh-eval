//! Length-prefixed binary batch framing codec with IEEE 802.3 CRC32 integrity verification.

use std::fmt;
use std::io::{self, Cursor, Read, Write};

pub const FRAME_MAGIC: [u8; 4] = *b"OPF1";
pub const FRAME_VERSION: u8 = 1;
pub const HEADER_LEN: usize = 10;
pub const TRAILER_LEN: usize = 4;
pub const DEFAULT_MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

pub const FLAG_NONE: u8 = 0x00;
pub const FLAG_COMPRESSED: u8 = 0x01;
pub const FLAG_BATCH: u8 = 0x02;
pub const FLAG_HEARTBEAT: u8 = 0x04;

/// A single decoded or outbound framed payload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub version: u8,
    pub flags: u8,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn new(flags: u8, payload: Vec<u8>) -> Self {
        Self {
            version: FRAME_VERSION,
            flags,
            payload,
        }
    }

    pub fn heartbeat() -> Self {
        Self::new(FLAG_HEARTBEAT, Vec::new())
    }

    pub fn batch(payload: Vec<u8>) -> Self {
        Self::new(FLAG_BATCH, payload)
    }
}

/// Errors returned while decoding or encoding binary frames.
#[derive(Debug)]
pub enum FrameError {
    Io(io::Error),
    InvalidMagic([u8; 4]),
    UnsupportedVersion(u8),
    FrameTooLarge { len: usize, max: usize },
    ChecksumMismatch { expected: u32, actual: u32 },
    UnexpectedEof,
}

impl fmt::Display for FrameError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FrameError::Io(err) => write!(f, "frame io error: {}", err),
            FrameError::InvalidMagic(magic) => write!(f, "invalid frame magic: {:?}", magic),
            FrameError::UnsupportedVersion(v) => write!(f, "unsupported frame version: {}", v),
            FrameError::FrameTooLarge { len, max } => {
                write!(f, "frame payload length {} exceeds limit {}", len, max)
            }
            FrameError::ChecksumMismatch { expected, actual } => write!(
                f,
                "frame crc32 mismatch: expected 0x{:08x}, got 0x{:08x}",
                expected, actual
            ),
            FrameError::UnexpectedEof => f.write_str("unexpected end of frame stream"),
        }
    }
}

impl std::error::Error for FrameError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            FrameError::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<io::Error> for FrameError {
    fn from(value: io::Error) -> Self {
        FrameError::Io(value)
    }
}

/// Compute the standard IEEE 802.3 CRC32 (reflected polynomial `0xEDB88320`).
pub fn crc32_ieee(data: &[u8]) -> u32 {
    crc32_update(0, data)
}

/// Incrementally update an IEEE 802.3 CRC32 value with an additional byte slice.
pub fn crc32_update(current: u32, data: &[u8]) -> u32 {
    let mut crc = !current;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Wire encoder for `Frame` values.
#[derive(Clone, Copy, Debug)]
pub struct FrameEncoder {
    max_frame_bytes: usize,
}

impl Default for FrameEncoder {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_FRAME_BYTES)
    }
}

impl FrameEncoder {
    pub fn new(max_frame_bytes: usize) -> Self {
        Self { max_frame_bytes }
    }

    pub fn encode(&self, frame: &Frame) -> Result<Vec<u8>, FrameError> {
        if frame.payload.len() > self.max_frame_bytes {
            return Err(FrameError::FrameTooLarge {
                len: frame.payload.len(),
                max: self.max_frame_bytes,
            });
        }
        let len_u32 = u32::try_from(frame.payload.len()).map_err(|_| FrameError::FrameTooLarge {
            len: frame.payload.len(),
            max: self.max_frame_bytes,
        })?;

        let mut header = [0u8; HEADER_LEN];
        header[0..4].copy_from_slice(&FRAME_MAGIC);
        header[4] = frame.version;
        header[5] = frame.flags;
        header[6..10].copy_from_slice(&len_u32.to_be_bytes());

        let crc = crc32_update(crc32_ieee(&header), &frame.payload);

        let mut out = Vec::with_capacity(HEADER_LEN + frame.payload.len() + TRAILER_LEN);
        out.extend_from_slice(&header);
        out.extend_from_slice(&frame.payload);
        out.extend_from_slice(&crc.to_be_bytes());
        Ok(out)
    }

    pub fn write_frame<W: Write>(&self, writer: &mut W, frame: &Frame) -> Result<usize, FrameError> {
        let encoded = self.encode(frame)?;
        writer.write_all(&encoded)?;
        Ok(encoded.len())
    }
}

/// Wire decoder for `Frame` streams.
#[derive(Clone, Copy, Debug)]
pub struct FrameDecoder {
    max_frame_bytes: usize,
}

impl Default for FrameDecoder {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_FRAME_BYTES)
    }
}

impl FrameDecoder {
    pub fn new(max_frame_bytes: usize) -> Self {
        Self { max_frame_bytes }
    }

    pub fn max_frame_bytes(&self) -> usize {
        self.max_frame_bytes
    }

    /// Read the next frame from `reader`, returning `Ok(None)` at clean EOF.
    pub fn read_frame<R: Read>(&self, reader: &mut R) -> Result<Option<Frame>, FrameError> {
        let mut header = [0u8; HEADER_LEN];
        let header_read = reader.read(&mut header)?;
        if header_read == 0 {
            return Ok(None);
        }
        if header_read < HEADER_LEN {
            return Err(FrameError::UnexpectedEof);
        }

        let magic: [u8; 4] = [header[0], header[1], header[2], header[3]];
        if magic != FRAME_MAGIC {
            return Err(FrameError::InvalidMagic(magic));
        }

        let version = header[4];
        if version != FRAME_VERSION {
            return Err(FrameError::UnsupportedVersion(version));
        }

        let flags = header[5];
        let payload_len =
            u32::from_be_bytes([header[6], header[7], header[8], header[9]]) as usize;

        if payload_len == 0 {
            return Ok(Some(Frame {
                version,
                flags,
                payload: Vec::new(),
            }));
        }

        if payload_len > self.max_frame_bytes {
            return Err(FrameError::FrameTooLarge {
                len: payload_len,
                max: self.max_frame_bytes,
            });
        }

        let mut payload = vec![0u8; payload_len];
        let mut payload_read = 0usize;
        while payload_read < payload_len {
            let n = reader.read(&mut payload[payload_read..])?;
            if n == 0 {
                return Err(FrameError::UnexpectedEof);
            }
            payload_read += n;
        }

        let mut trailer = [0u8; TRAILER_LEN];
        let trailer_read = reader.read(&mut trailer)?;
        if trailer_read < TRAILER_LEN {
            return Err(FrameError::UnexpectedEof);
        }

        let expected = u32::from_be_bytes(trailer);
        let actual = crc32_update(crc32_ieee(&header), &payload);
        if actual != expected {
            return Err(FrameError::ChecksumMismatch { expected, actual });
        }

        Ok(Some(Frame {
            version,
            flags,
            payload,
        }))
    }

    /// Decode every frame contained in a contiguous byte buffer.
    pub fn decode_all(&self, bytes: &[u8]) -> Result<Vec<Frame>, FrameError> {
        let mut cursor = Cursor::new(bytes);
        let mut frames = Vec::new();
        while let Some(frame) = self.read_frame(&mut cursor)? {
            frames.push(frame);
        }
        Ok(frames)
    }
}
