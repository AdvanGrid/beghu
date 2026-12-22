//! PROTOTYPE (#248). `match <corpus dir> <repo>…`: each algorithm's rows against GitHub's patches.
mod algo;
mod hashed;
use algo::*;
use serde::Deserialize;
use std::{collections::HashSet, fs, time::Instant};

#[derive(Deserialize)]
struct File { pr: u32, path: String, old: String, new: String, add: u32, dele: u32, patch: Option<String>, status: String }

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    match a[0].as_str() {
        "match" => matching(&a[1], &a[2..]),
        "one" => one(&a[1], &a[2], &a[3]),
        "large" => large(&a[1]),
        _ => panic!("match <corpus> <repo>… | large <dir>"),
    }
}

fn matching(dir: &str, repos: &[String]) {
    let blob = |s: &str| if s.bytes().all(|c| c == b'0') { vec![] } else { fs::read(format!("{dir}/blobs/{s}")).unwrap() };
    for r in repos {
        let files: Vec<File> = serde_json::from_slice(&fs::read(format!("{dir}/{r}.json")).unwrap()).unwrap();
        let mut seen = HashSet::new();
        let two: Vec<_> = files.iter().filter(|f| f.patch.is_some() && f.status != "added" && f.status != "removed").collect();
        let distinct = two.iter().filter(|f| seen.insert((&f.old, &f.new))).count();
        println!("## {r}: {} files, {} with a patch, {} of those with two sides ({distinct} distinct pairs)", files.len(), files.iter().filter(|f| f.patch.is_some()).count(), two.len());
        for alg in ALL {
            let (mut same, mut ms, mut bytes, mut miss, mut counts) = (0, 0f64, 0usize, vec![], 0);
            for f in files.iter().filter(|f| f.patch.is_some()) {
                let (o, n) = (blob(&f.old), blob(&f.new));
                let t = Instant::now();
                let h = run(alg, &o, &n);
                ms += t.elapsed().as_secs_f64() * 1e3;
                bytes += o.len() + n.len();
                let (d, p) = h.iter().fold((0, 0), |x, h| (x.0 + h.0.len() as u32, x.1 + h.1.len() as u32));
                counts += (d == f.dele && p == f.add) as u32;
                if h == parse_patch(f.patch.as_ref().unwrap()) { same += 1 } else { miss.push((f.pr, f.path.clone(), f.old.clone(), f.new.clone())) }
            }
            println!("{alg:18} same {same:5}  different {:4}  same +/- counts {counts:5}  {ms:7.0} ms for {:.0} MB", miss.len(), bytes as f64 / 1e6);
            let _ = fs::write(format!("{dir}/miss-{r}-{alg}.json"), serde_json::to_vec(&miss).unwrap());
        }
    }
}

/// One algorithm on one pair, in its own process so its peak memory is its own.
fn one(alg: &str, old: &str, new: &str) {
    let kb = |k: &str| fs::read_to_string("/proc/self/status").unwrap().lines().find(|l| l.starts_with(k)).unwrap().split_whitespace().nth(1).unwrap().parse::<u64>().unwrap();
    let base = kb("VmRSS");
    let mut best = f64::MAX;
    let mut h = vec![];
    for _ in 0..3 {
        let t = Instant::now();
        h = if alg == "gix-hashed" {
            let r = |p| std::io::BufReader::with_capacity(1 << 16, fs::File::open(p).unwrap());
            let mut l = hashed::Lines::new();
            let (o, n) = (l.read(r(old)).unwrap(), l.read(r(new)).unwrap());
            l.diff(&o, &n)
        } else { run(alg, &fs::read(old).unwrap(), &fs::read(new).unwrap()) };
        best = best.min(t.elapsed().as_secs_f64() * 1e3);
        if best > 5000.0 { break }
    }
    println!("{}", serde_json::json!({"ms": best, "mb": (kb("VmHWM") - base) as f64 / 1e3, "hunks": h.iter().map(|h| [h.0.start, h.0.end, h.1.start, h.1.end]).collect::<Vec<_>>()}));
}

fn git(alg: &str, old: &str, new: &str) -> (f64, Vec<Hunk>) {
    let t = Instant::now();
    let o = std::process::Command::new("timeout").args(["60", "git", "diff", "--no-index", "-a", "-U0", &format!("--diff-algorithm={alg}"), old, new])
        .env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1").output().unwrap().stdout;
    let ms = t.elapsed().as_secs_f64() * 1e3;
    let mut h = vec![];
    for l in o.split(|&c| c == b'\n').filter(|l| l.starts_with(b"@@ -")) {
        let l = String::from_utf8_lossy(l);
        let r = |s: &str| { let mut x = s[1..].split(',').map(|v| v.parse::<u32>().unwrap()); let a = x.next().unwrap(); let c = x.next().unwrap_or(1); let a = if c == 0 { a } else { a - 1 }; a..a + c };
        let mut f = l.split(' ');
        h.push((r(f.nth(1).unwrap()), r(f.next().unwrap())));
    }
    (ms, h)
}

fn large(dir: &str) {
    let mut names: Vec<String> = fs::read_dir(dir).unwrap().filter_map(|e| e.unwrap().file_name().into_string().unwrap().strip_suffix(".old").map(String::from)).collect();
    names.sort();
    for n in names {
        let (o, w) = (format!("{dir}/{n}.old"), format!("{dir}/{n}.new"));
        let (ms, g) = git("myers", &o, &w);
        let count = |h: &[Hunk]| h.iter().fold((0, 0), |x, h| (x.0 + h.0.len(), x.1 + h.1.len()));
        println!("\n## {n}\n{:18} {ms:7.0} ms            {:7} hunks  -{} +{}", "git", g.len(), count(&g).0, count(&g).1);
        for alg in std::env::args().nth(3).map_or("gix-myers,gix-hashed,imara-myers,gix-histogram,similar-myers,similar-patience".to_string(), |a| a).split(',') {
            let out = std::process::Command::new("timeout").arg("60").arg(std::env::current_exe().unwrap()).args(["one", alg, &o, &w]).output().unwrap();
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else { println!("{alg:18} over 60 s, or failed"); continue };
            let h: Vec<[u32; 4]> = serde_json::from_value(v["hunks"].clone()).unwrap();
            let h: Vec<Hunk> = h.into_iter().map(|h| (h[0]..h[1], h[2]..h[3])).collect();
            println!("{alg:18} {:7.0} ms {:6.0} MB {:7} hunks  -{} +{}  {}", v["ms"].as_f64().unwrap(), v["mb"].as_f64().unwrap(), h.len(), count(&h).0, count(&h).1, if h == g { "= git" } else { "" });
        }
    }
}
