use opctl::processors::frame_codec::{FrameDecoder, FrameEncoder, FrameError, FLAG_BATCH};

#[test]
fn oversized_frame_is_rejected_before_allocation() {
    // Declare a payload larger than the decoder limit. The old decoder
    // allocated the full buffer first, enabling memory exhaustion.
    let encoder = FrameEncoder::new(1024);
    let decoder = FrameDecoder::new(1024);
    let _ = encoder;

    // Hand-build a header claiming a 1 GiB payload.
    let mut wire = Vec::new();
    wire.extend_from_slice(b"OPF1");
    wire.push(1); // version
    wire.push(FLAG_BATCH); // flags
    wire.extend_from_slice(&u32::MAX.to_be_bytes()); // payload_len = huge

    let mut cursor = std::io::Cursor::new(wire);
    let result = decoder.read_frame(&mut cursor);
    match result {
        Err(FrameError::FrameTooLarge { .. }) => {}
        other => panic!("expected FrameTooLarge, got {:?}", other.map(|_| ())),
    }
}
