use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BuiltinSfxInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub duration_sec: f64,
    pub description: &'static str,
}

pub const BUILTIN_SFX_CATALOG: &[BuiltinSfxInfo] = &[
    BuiltinSfxInfo {
        id: "whoosh_fast",
        name: "Whip Whoosh",
        category: "Transition",
        duration_sec: 0.46,
        description: "Fast stereo-panned air whoosh for whip pans and rapid cuts",
    },
    BuiltinSfxInfo {
        id: "whoosh_deep",
        name: "Cinema Whoosh",
        category: "Transition",
        duration_sec: 0.85,
        description: "Deep low-mid air sweep with warm sub body for cross zooms",
    },
    BuiltinSfxInfo {
        id: "sub_drop",
        name: "Trailer Sub Drop",
        category: "Impact",
        duration_sec: 1.80,
        description: "Exponential 115Hz to 30Hz sub-bass drop for beat drops",
    },
    BuiltinSfxInfo {
        id: "cinematic_riser",
        name: "Tension Riser",
        category: "Riser",
        duration_sec: 2.20,
        description: "Rising harmonic shimmer and filtered air crescendo before a drop",
    },
    BuiltinSfxInfo {
        id: "bass_impact",
        name: "Dark Impact Boom",
        category: "Impact",
        duration_sec: 1.35,
        description: "Heavy transient chest thud with dark cinematic tail",
    },
    BuiltinSfxInfo {
        id: "shutter_flash",
        name: "Camera Shutter Flash",
        category: "Foley",
        duration_sec: 0.36,
        description: "Crisp mechanical SLR shutter snap for flash transitions",
    },
    BuiltinSfxInfo {
        id: "analog_pop",
        name: "Tape Splice Pop",
        category: "Foley",
        duration_sec: 0.22,
        description: "Warm analog film splice thump for editorial cuts",
    },
    BuiltinSfxInfo {
        id: "glitch_hit",
        name: "Cyber Glitch Burst",
        category: "Digital",
        duration_sec: 0.42,
        description: "Stuttered stereo FM digital glitch transient",
    },
];

pub const SFX_IDS: &[&str] = &[
    "whoosh_fast",
    "whoosh_deep",
    "sub_drop",
    "cinematic_riser",
    "bass_impact",
    "shutter_flash",
    "analog_pop",
    "glitch_hit",
];

pub fn find_sfx_info(sfx_id: &str) -> Option<&'static BuiltinSfxInfo> {
    BUILTIN_SFX_CATALOG.iter().find(|s| s.id == sfx_id)
}

/// Deterministic fast PRNG (`-1.0..1.0`) for repeatable studio noise textures.
struct XorShift64(u64);

impl XorShift64 {
    fn next_f64(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        ((x >> 11) as f64 / ((1u64 << 53) as f64)) * 2.0 - 1.0
    }
}

/// 2-pole State Variable Filter (Bandpass & Lowpass outputs).
#[derive(Default, Clone, Copy)]
struct SvfFilter {
    ic1eq: f64,
    ic2eq: f64,
}

impl SvfFilter {
    fn process(&mut self, input: f64, cutoff_hz: f64, q: f64, sr: f64) -> (f64, f64) {
        let fc = cutoff_hz.clamp(25.0, sr * 0.45);
        let g = (std::f64::consts::PI * fc / sr).tan();
        let k = 1.0 / q.max(0.5);
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        let a3 = g * a2;
        let v3 = input - self.ic2eq;
        let v1 = a1 * self.ic1eq + a2 * v3;
        let v2 = self.ic2eq + a2 * self.ic1eq + a3 * v3;
        self.ic1eq = 2.0 * v1 - self.ic1eq;
        self.ic2eq = 2.0 * v2 - self.ic2eq;
        (v2, v1) // (lowpass, bandpass)
    }
}

/// Synthesizes (or returns cached) 44.1kHz 16-bit stereo WAV file for any built-in SFX.
pub fn ensure_builtin_sfx_wav(base_dir: &Path, sfx_id: &str) -> Result<PathBuf, String> {
    let info = find_sfx_info(sfx_id).ok_or_else(|| {
        format!(
            "unknown sfx_id '{}'. Valid IDs: {}",
            sfx_id,
            SFX_IDS.join(", ")
        )
    })?;

    let sfx_dir = base_dir.join("sfx_v1");
    std::fs::create_dir_all(&sfx_dir).map_err(|e| e.to_string())?;
    let wav_path = sfx_dir.join(format!("{}.wav", info.id));
    if wav_path.exists() {
        if let Ok(meta) = std::fs::metadata(&wav_path) {
            if meta.len() > 256 {
                return Ok(wav_path);
            }
        }
    }

    let sr = 44_100usize;
    let sr_f = sr as f64;
    let frames = (info.duration_sec * sr_f).round() as usize;
    let mut pcm: Vec<i16> = Vec::with_capacity(frames * 2);

    let mut rng_l = XorShift64(0x9E37_79B9_7F4A_7C15 ^ (sfx_id.len() as u64 * 97));
    let mut rng_r = XorShift64(0xBF58_476D_1CE4_E5B9 ^ (sfx_id.len() as u64 * 131));
    let mut svf_l = SvfFilter::default();
    let mut svf_r = SvfFilter::default();
    let mut phase1 = 0.0_f64;
    let mut phase2 = 0.0_f64;
    let two_pi = std::f64::consts::TAU;

    for i in 0..frames {
        let t = i as f64 / sr_f;
        let u = (i as f64 / (frames.max(1) as f64)).clamp(0.0, 1.0);
        let nl = rng_l.next_f64();
        let nr = rng_r.next_f64();

        let (mut l, mut r) = match info.id {
            "whoosh_fast" => {
                // Bell envelope peaking around u=0.42 + sweeping stereo pan & resonant bandpass
                let env = (std::f64::consts::PI * u.powf(0.82)).sin().powf(1.8);
                let cutoff = 180.0 + 3600.0 * (std::f64::consts::PI * u).sin().powf(1.4);
                let (_, bp_l) = svf_l.process(nl, cutoff, 1.9, sr_f);
                let (_, bp_r) = svf_r.process(nr, cutoff * 1.04, 1.9, sr_f);
                phase1 += two_pi * (75.0 + 95.0 * env) / sr_f;
                let sub = phase1.sin() * 0.25 * env;
                let pan = u; // sweep left -> right
                (
                    (bp_l * 1.35 * (1.0 - 0.55 * pan) + sub) * env,
                    (bp_r * 1.35 * (0.45 + 0.55 * pan) + sub) * env,
                )
            }
            "whoosh_deep" => {
                let env = (std::f64::consts::PI * u.powf(0.85)).sin().powf(1.6);
                let cutoff = 95.0 + 1350.0 * (std::f64::consts::PI * u).sin().powf(1.5);
                let (lp_l, bp_l) = svf_l.process(nl, cutoff, 1.5, sr_f);
                let (lp_r, bp_r) = svf_r.process(nr, cutoff * 0.97, 1.5, sr_f);
                phase1 += two_pi * (48.0 + 52.0 * env) / sr_f;
                let sub = phase1.sin() * 0.42 * env;
                (
                    ((bp_l * 0.9 + lp_l * 0.45) * (0.6 + 0.4 * u) + sub) * env,
                    ((bp_r * 0.9 + lp_r * 0.45) * (1.0 - 0.4 * u) + sub) * env,
                )
            }
            "sub_drop" => {
                let attack = (t / 0.014).min(1.0);
                let decay = (1.0 - u).powf(1.35);
                let env = attack * decay;
                let freq = 30.0 + 88.0 * (-3.4 * u).exp();
                phase1 += two_pi * freq / sr_f;
                phase2 += two_pi * (freq * 2.0) / sr_f;
                let thump = (-28.0 * t).exp() * nl * 0.28;
                let (_, thump_lp) = svf_l.process(thump, 220.0, 0.9, sr_f);
                let body = (phase1.sin() * 0.88 + phase2.sin() * 0.16) * env + thump_lp;
                (body, body)
            }
            "cinematic_riser" => {
                // Builds smoothly up to u=0.96, then crisp silence snap at u=0.96..1.0
                let build = if u < 0.96 {
                    (u / 0.96).powf(2.3)
                } else {
                    ((1.0 - u) / 0.04).clamp(0.0, 1.0).powi(2)
                };
                let f1 = 110.0 * 2.0_f64.powf(2.2 * u);
                let f2 = f1 * 1.503;
                phase1 += two_pi * f1 / sr_f;
                phase2 += two_pi * f2 / sr_f;
                let cutoff = 180.0 + 5200.0 * u.powf(2.1);
                let (_, air_l) = svf_l.process(nl, cutoff, 2.2, sr_f);
                let (_, air_r) = svf_r.process(nr, cutoff * 1.06, 2.2, sr_f);
                let shimmer_l = phase1.sin() * 0.36 + (phase2 * 1.002).sin() * 0.24;
                let shimmer_r = (phase1 * 0.998).sin() * 0.36 + phase2.sin() * 0.24;
                (
                    (shimmer_l + air_l * 0.85) * build,
                    (shimmer_r + air_r * 0.85) * build,
                )
            }
            "bass_impact" => {
                let attack = (t / 0.006).min(1.0);
                let body_env = attack * (-2.8 * t).exp();
                let tail_env = attack * (-1.9 * t).exp();
                let freq = 38.0 + 95.0 * (-18.0 * t).exp();
                phase1 += two_pi * freq / sr_f;
                let cutoff = 120.0 + 1800.0 * (-9.0 * t).exp();
                let (lp_l, _) = svf_l.process(nl, cutoff, 1.1, sr_f);
                let (lp_r, _) = svf_r.process(nr, cutoff * 1.05, 1.1, sr_f);
                let sub = phase1.sin() * 0.86 * body_env;
                (sub + lp_l * 0.55 * tail_env, sub + lp_r * 0.55 * tail_env)
            }
            "shutter_flash" => {
                // Dual mechanical click (t=0.005s mirror up, t=0.055s curtain snap) + subtle flash wine
                let c1 = if t >= 0.003 {
                    (-(t - 0.003) * 95.0).exp()
                } else {
                    0.0
                };
                let c2 = if t >= 0.052 {
                    (-(t - 0.052) * 110.0).exp() * 0.85
                } else {
                    0.0
                };
                let (_, snap_l) = svf_l.process(nl * (c1 + c2), 2400.0, 1.4, sr_f);
                let (_, snap_r) = svf_r.process(nr * (c1 + c2), 2650.0, 1.4, sr_f);
                phase1 += two_pi * (3200.0 + 1800.0 * u) / sr_f;
                let whine = phase1.sin() * 0.06 * (-7.0 * t).exp();
                (snap_l * 1.5 + whine, snap_r * 1.5 + whine)
            }
            "analog_pop" => {
                let env = (t / 0.003).min(1.0) * (-26.0 * t).exp();
                let freq = 55.0 + 130.0 * (-35.0 * t).exp();
                phase1 += two_pi * freq / sr_f;
                let (lp, _) = svf_l.process(nl, 900.0, 1.0, sr_f);
                let s = (phase1.sin() * 0.75 + lp * 0.35) * env;
                (s, s)
            }
            "glitch_hit" => {
                let slice = ((t * 34.0).floor() as usize) % 5;
                let gate = if slice == 2 { 0.12 } else { 1.0 };
                let env = (1.0 - u).powf(0.8) * gate;
                let base_f = [220.0, 680.0, 1420.0, 390.0, 1960.0][slice];
                phase2 += two_pi * (base_f * 2.31) / sr_f;
                phase1 += two_pi * (base_f + phase2.sin() * base_f * 1.6) / sr_f;
                let fm = phase1.sin() * 0.55;
                let (_, bp_l) = svf_l.process(nl, base_f * 1.5, 2.5, sr_f);
                let (_, bp_r) = svf_r.process(nr, base_f * 1.8, 2.5, sr_f);
                let pan = if slice % 2 == 0 { 0.85 } else { 0.25 };
                (
                    (fm * pan + bp_l * 0.6) * env,
                    (fm * (1.1 - pan) + bp_r * 0.6) * env,
                )
            }
            _ => (0.0, 0.0),
        };

        // Anti-click 4ms edge micro-fades + warm tanh soft-clipping
        let edge_fade = (t / 0.004).min(1.0) * ((info.duration_sec - t).max(0.0) / 0.006).min(1.0);
        l = (l * 1.25).tanh() * 0.88 * edge_fade;
        r = (r * 1.25).tanh() * 0.88 * edge_fade;

        let sl = (l.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        let sr_i = (r.clamp(-1.0, 1.0) * 32767.0).round() as i16;
        pcm.push(sl);
        pcm.push(sr_i);
    }

    write_wav_16bit_stereo(&wav_path, sr as u32, &pcm).map_err(|e| e.to_string())?;
    Ok(wav_path)
}

fn write_wav_16bit_stereo(path: &Path, sample_rate: u32, interleaved: &[i16]) -> std::io::Result<()> {
    let data_bytes = (interleaved.len() * 2) as u32;
    let riff_size = 36 + data_bytes;
    let channels: u16 = 2;
    let bits_per_sample: u16 = 16;
    let byte_rate = sample_rate * (channels as u32) * (bits_per_sample as u32 / 8);
    let block_align = channels * (bits_per_sample / 8);

    let mut buf: Vec<u8> = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes());
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM
    buf.extend_from_slice(&channels.to_le_bytes());
    buf.extend_from_slice(&sample_rate.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&bits_per_sample.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());
    for &s in interleaved {
        buf.extend_from_slice(&s.to_le_bytes());
    }

    let mut file = std::fs::File::create(path)?;
    file.write_all(&buf)?;
    Ok(())
}
