// SPDX-License-Identifier: MPL-2.0
#[path = "notes.rs"]
mod notes;

fn valid(bytes: &[u8]) -> bool {
    unsafe { notes::notes_valid(bytes.as_ptr(), bytes.len() as u32) == 1 }
}

fn decode(bytes: &[u8]) -> Option<Vec<u8>> {
    let mut dst = [0xaa; 514];
    let ok = unsafe { notes::notes_decode(bytes.as_ptr(), bytes.len() as u32, dst.as_mut_ptr()) };
    assert_eq!(dst[513], 0xaa);
    if ok != 1 {
        return None;
    }
    assert_eq!(dst[bytes.len() / 2], 0);
    Some(dst[..bytes.len() / 2].to_vec())
}

#[test]
fn utf8() {
    assert!(valid("Caffè\n🌍".as_bytes()));
    assert!(valid(b""));
    assert!(valid(&[b'a'; 512]));
    assert!(!valid(&[b'a'; 513]));
    for bad in [
        "0d", "7f", "c29f", "c0af", "e08080", "eda080", "f0808080", "f4908080", "e282", "ff",
    ] {
        assert!(!valid(&decode(bad.as_bytes()).unwrap()));
    }
    for i in 0..=0x9fu8 {
        assert_eq!(
            valid((i as char).to_string().as_bytes()),
            (32..127).contains(&i) || i == 10
        );
    }
}

#[test]
fn hex_limits() {
    assert_eq!(
        decode(b"43616666c3A80A"),
        Some("Caffè\n".as_bytes().to_vec())
    );
    assert_eq!(decode(&[b'F'; 1024]), Some(vec![255; 512]));
    assert_eq!(decode(&[b'F'; 1026]), None);
    for bad in ["", "4", "gg", "00", "410042", "4_", "-c"] {
        assert_eq!(decode(bad.as_bytes()), None);
    }
}

#[test]
fn all_hex_pairs() {
    for h in 0..=255u8 {
        for l in 0..=255u8 {
            let pair = [h, l];
            let oracle = std::str::from_utf8(&pair)
                .ok()
                .filter(|_| h.is_ascii_hexdigit() && l.is_ascii_hexdigit())
                .and_then(|v| u8::from_str_radix(v, 16).ok())
                .filter(|v| *v != 0);
            assert_eq!(decode(&pair), oracle.map(|v| vec![v]));
        }
    }
}
