//! Kullanım: flightcheck-bench --wasm <dosya.wasm> [--out bench.json]
use std::{env, fs, process};

static ARCHIVED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn main() {
    let mut wasm_path = None;
    let mut ttl_mode = false;
    let mut fail_on_archived = false;
    let mut net = flightcheck_bench::ttl::TESTNET_TTL;
    let mut out_path = None;
    let mut scenarios_path: Option<String> = None;
    let mut args = env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--wasm" => wasm_path = args.next(),
            "--out" => out_path = args.next(),
            "--scenarios" => scenarios_path = args.next(),
            "ttl" => ttl_mode = true,
            "--fail-on-archived" => fail_on_archived = true,
            "--min-persistent-ttl" => net.min_persistent_ttl = args.next().and_then(|v| v.parse().ok()).expect("sayı bekleniyor"),
            "--max-entry-ttl" => net.max_entry_ttl = args.next().and_then(|v| v.parse().ok()).expect("sayı bekleniyor"),
            "-h" | "--help" => {
                println!("flightcheck-bench --wasm <file.wasm> [--scenarios scenarios.json] [--out bench.json]\n  --scenarios yoksa yalnızca demo-lab senaryoları ölçülür.");
                return;
            }
            other => {
                eprintln!("bilinmeyen argüman: {other}");
                process::exit(2);
            }
        }
    }
    let Some(wasm_path) = wasm_path else {
        eprintln!("--wasm gerekli");
        process::exit(2);
    };
    let wasm = fs::read(&wasm_path).unwrap_or_else(|e| {
        eprintln!("{wasm_path} okunamadı: {e}");
        process::exit(1);
    });
    let json = if let Some(sp) = scenarios_path {
        let spec: serde_json::Value = serde_json::from_str(&fs::read_to_string(&sp).unwrap_or_else(|e| {
            eprintln!("{sp} okunamadı: {e}");
            process::exit(1);
        }))
        .unwrap_or_else(|e| {
            eprintln!("{sp} geçerli JSON değil: {e}");
            process::exit(1);
        });
        match flightcheck_bench::generic::run_in(&wasm, &wasm_path, &spec, Some(std::path::Path::new("."))) {
            Ok(r) => serde_json::to_string_pretty(&r).expect("json"),
            Err(e) => {
                eprintln!("FlightCheck: {e}");
                process::exit(1);
            }
        }
    } else if ttl_mode {
        let report = flightcheck_bench::ttl::run_ttl_time_travel(|env| env.register(wasm.as_slice(), ()), 7, net);
        if fail_on_archived && report.has_archived() {
            ARCHIVED.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        serde_json::to_string_pretty(&report).expect("json")
    } else {
        let report = flightcheck_bench::run_demo_lab(&wasm, &wasm_path);
        serde_json::to_string_pretty(&report).expect("json")
    };
    match out_path {
        Some(p) => {
            fs::write(&p, json + "\n").expect("yazılamadı");
            eprintln!("yazıldı: {p}");
        }
        None => println!("{json}"),
    }
    if ARCHIVED.load(std::sync::atomic::Ordering::SeqCst) {
        eprintln!("FlightCheck: arşivlenmiş entry bulundu (--fail-on-archived) → çıkış kodu 1");
        process::exit(1);
    }
}
