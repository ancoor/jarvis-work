//! OS keychain master key (spec 5.11, 12.6). Windows Credential Manager via the
//! `keyring` crate; macOS Keychain on mac. The 32-byte master key is created on
//! first run and never leaves the machine; it is handed to the API sidecar as
//! hex through an environment variable, and to the webview only on request so
//! the UI never needs it. @jarvis/secrets wraps every per-secret data key with it.

use keyring::Entry;
use rand::RngCore;

const SERVICE: &str = "jarvis";
const ACCOUNT: &str = "master-key";

/// Returns the 32-byte master key as lowercase hex, creating it on first run.
pub fn get_or_create_master_key_hex() -> Result<String, String> {
    let entry = Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("keychain open: {e}"))?;
    match entry.get_password() {
        Ok(hex) if is_valid_key_hex(&hex) => Ok(hex),
        Ok(_) => Err("stored master key is malformed; refusing to overwrite".into()),
        Err(keyring::Error::NoEntry) => {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            let hex = hex_encode(&key);
            entry
                .set_password(&hex)
                .map_err(|e| format!("keychain write: {e}"))?;
            Ok(hex)
        }
        Err(e) => Err(format!("keychain read: {e}")),
    }
}

/// Generates a fresh random API token (hex). The sidecar requires it on every
/// request; the webview reads it from the shell, never from disk.
pub fn new_api_token() -> String {
    let mut buf = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut buf);
    hex_encode(&buf)
}

fn is_valid_key_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}
