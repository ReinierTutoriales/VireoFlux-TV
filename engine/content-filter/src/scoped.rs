// Copyright (C) 2026 ReinierTutoriales
// SPDX-License-Identifier: GPL-3.0-only
// Portable Rust network destination scoping for VireoFlux TV (ReinierTutoriales/VireoFlux-TV).
// Preserves uBlock Origin `$to=` and `$denyallow=` semantics with main-list exception precedence.

use adblock::Engine;
use adblock::blocker::BlockerResult;
use adblock::lists::{FilterSet, ParseOptions, RuleTypes};
use adblock::request::Request;
use std::collections::HashMap;

#[derive(Default, Clone, PartialEq, Eq, Hash)]
struct Hosts {
    to: Vec<String>,
    not_to: Vec<String>,
}

impl Hosts {
    fn allows(&self, host: &str) -> bool {
        (self.to.is_empty() || self.to.iter().any(|entry| matches_host(host, entry)))
            && !self.not_to.iter().any(|entry| matches_host(host, entry))
    }
}

fn matches_host(host: &str, entry: &str) -> bool {
    if let Some(name) = entry.strip_suffix(".*") {
        let label = format!("{name}.");
        return host.starts_with(&label) || host.contains(&format!(".{label}"));
    }
    host == entry
        || (host.len() > entry.len()
            && host.ends_with(entry)
            && host.as_bytes()[host.len() - entry.len() - 1] == b'.')
}

struct Keyed<T> {
    exact: HashMap<String, T>,
    entity: HashMap<String, T>,
}

impl<T: Default> Keyed<T> {
    fn new() -> Self {
        Self {
            exact: HashMap::new(),
            entity: HashMap::new(),
        }
    }

    fn values_mut(&mut self) -> impl Iterator<Item = &mut T> {
        self.exact.values_mut().chain(self.entity.values_mut())
    }

    fn entry(&mut self, key: &str) -> &mut T {
        match key.strip_suffix(".*") {
            Some(name) => self.entity.entry(name.to_owned()).or_default(),
            None => self.exact.entry(key.to_owned()).or_default(),
        }
    }

    fn each(&self, host: &str, mut f: impl FnMut(&T)) {
        let starts = std::iter::once(0).chain(host.match_indices('.').map(|(i, _)| i + 1));
        for start in starts {
            let rest = &host[start..];
            if let Some(value) = self.exact.get(rest) {
                f(value);
            }
            if !self.entity.is_empty() {
                for (end, _) in rest.match_indices('.') {
                    if let Some(value) = self.entity.get(&rest[..end]) {
                        f(value);
                    }
                }
            }
        }
    }
}

struct Bucket {
    hosts: Hosts,
    engine: Engine,
}

#[derive(Default)]
struct Group {
    buckets: Vec<usize>,
    any: Option<Engine>,
}

pub struct Scoped {
    direct: Keyed<Option<Engine>>,
    buckets: Vec<Bucket>,
    by_host: Keyed<Group>,
    by_page: Keyed<Group>,
    others: Vec<usize>,
    others_any: Option<Engine>,
}

fn is_cosmetic(line: &str) -> bool {
    ["##", "#@#", "#?#", "#$#", "#%#"]
        .iter()
        .any(|marker| line.contains(marker))
}

fn split_scoped_rule(line: &str) -> Option<(String, Hosts, Option<Vec<String>>)> {
    if line.starts_with('!')
        || line.starts_with('[')
        || line.starts_with("@@")
        || is_cosmetic(line)
        || (!line.contains("to=") && !line.contains("denyallow="))
    {
        return None;
    }
    let (pattern, options) = line.rsplit_once('$')?;
    let mut hosts = Hosts::default();
    let mut kept = Vec::new();
    let mut scoped = false;
    let mut pages = Vec::new();

    for option in options.split(',') {
        if let Some(list) = option.strip_prefix("to=") {
            scoped = true;
            for entry in list.split('|').filter(|e| !e.is_empty()) {
                match entry.strip_prefix('~') {
                    Some(negated) => hosts.not_to.push(negated.to_ascii_lowercase()),
                    None => hosts.to.push(entry.to_ascii_lowercase()),
                }
            }
        } else if let Some(list) = option.strip_prefix("denyallow=") {
            scoped = true;
            hosts.not_to.extend(
                list.split('|')
                    .filter(|e| !e.is_empty())
                    .map(str::to_ascii_lowercase),
            );
        } else {
            if let Some(list) = option
                .strip_prefix("domain=")
                .or_else(|| option.strip_prefix("from="))
            {
                pages.extend(
                    list.split('|')
                        .filter(|e| !e.is_empty() && !e.starts_with('~'))
                        .map(str::to_ascii_lowercase),
                );
            }
            kept.push(option);
        }
    }

    let wildcard = pattern.is_empty() || pattern == "*";
    if !scoped || (wildcard && pages.is_empty()) {
        return None;
    }
    let rule = if kept.is_empty() {
        pattern.to_owned()
    } else {
        format!("{pattern}${}", kept.join(","))
    };
    hosts.to.sort();
    hosts.to.dedup();
    hosts.not_to.sort();
    hosts.not_to.dedup();
    Some((rule, hosts, wildcard.then_some(pages)))
}

fn gate_text(texts: &[String]) -> String {
    let mut out = String::new();
    for part in texts {
        for line in part.lines().filter(|line| {
            !line.rsplit_once('$').is_some_and(|(_, options)| {
                options
                    .split(',')
                    .any(|opt| opt.split('=').next() == Some("badfilter"))
            })
        }) {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

fn build_network_engine(rules: String) -> Engine {
    let mut set = FilterSet::new(false);
    set.add_filter_list(
        rules,
        ParseOptions {
            rule_types: RuleTypes::NetworkOnly,
            ..ParseOptions::default()
        },
    );
    Engine::new_with_filter_set(set)
}

pub fn partition(list: &str) -> (String, Option<Scoped>) {
    if !list.contains("to=") && !list.contains("denyallow=") {
        return (list.to_owned(), None);
    }
    let mut main = String::with_capacity(list.len());
    let mut scoped_lines = Vec::new();
    for original in list.split_inclusive('\n') {
        let line = original.trim();
        if let Some(parsed) = split_scoped_rule(line) {
            scoped_lines.push(parsed);
        } else if !is_cosmetic(line)
            && line.rsplit_once('$').is_some_and(|(_, options)| {
                options
                    .split(',')
                    .any(|opt| opt.trim_start_matches('~').starts_with("to="))
            })
        {
            continue;
        } else {
            main.push_str(original);
        }
    }
    let scoped = Scoped::build(scoped_lines);
    (main, scoped)
}

impl Scoped {
    fn build(rules: Vec<(String, Hosts, Option<Vec<String>>)>) -> Option<Self> {
        if rules.is_empty() {
            return None;
        }
        let mut direct: HashMap<String, String> = HashMap::new();
        let mut texts: HashMap<(Hosts, bool), (String, Vec<String>)> = HashMap::new();
        let mut others_text = String::new();

        for (stripped, hosts, pages) in rules {
            if pages.is_none() && hosts.not_to.is_empty() {
                for entry in &hosts.to {
                    let buf = direct.entry(entry.clone()).or_default();
                    buf.push_str(&stripped);
                    buf.push('\n');
                }
                continue;
            }
            if pages.is_none() && hosts.to.is_empty() {
                others_text.push_str(&stripped);
                others_text.push('\n');
            }
            let entry = texts.entry((hosts, pages.is_some())).or_default();
            entry.0.push_str(&stripped);
            entry.0.push('\n');
            entry.1.extend(pages.into_iter().flatten());
        }

        if direct.is_empty() && texts.is_empty() {
            return None;
        }

        let others_any =
            (!others_text.is_empty()).then(|| build_network_engine(gate_text(&[others_text])));
        let mut scoped = Self {
            direct: Keyed::new(),
            buckets: Vec::new(),
            by_host: Keyed::new(),
            by_page: Keyed::new(),
            others: Vec::new(),
            others_any,
        };

        for (entry, text) in direct {
            *scoped.direct.entry(&entry) = Some(build_network_engine(text));
        }

        let mut bucket_texts = Vec::with_capacity(texts.len());
        for ((hosts, wildcard), (text, pages)) in texts {
            let index = scoped.buckets.len();
            let keys = if wildcard { pages } else { hosts.to.clone() };
            let index_map = if wildcard {
                &mut scoped.by_page
            } else {
                &mut scoped.by_host
            };
            for key in keys {
                let group = index_map.entry(&key);
                if group.buckets.last() != Some(&index) {
                    group.buckets.push(index);
                }
            }
            if !wildcard && hosts.to.is_empty() {
                scoped.others.push(index);
            }
            scoped.buckets.push(Bucket {
                hosts,
                engine: build_network_engine(text.clone()),
            });
            bucket_texts.push(text);
        }

        for group in scoped
            .by_host
            .values_mut()
            .chain(scoped.by_page.values_mut())
        {
            if group.buckets.len() > 1 {
                let collected: Vec<String> = group
                    .buckets
                    .iter()
                    .map(|&i| bucket_texts[i].clone())
                    .collect();
                group.any = Some(build_network_engine(gate_text(&collected)));
            }
        }
        Some(scoped)
    }

    pub fn check(&self, request: &Request, page_host: &str) -> Option<BlockerResult> {
        let host = request.hostname.as_str();
        let mut first: Option<BlockerResult> = None;
        let mut important: Option<BlockerResult> = None;

        let mut consider = |result: BlockerResult| {
            if !result.should_block() {
                return;
            }
            if result.important {
                if important.is_none() {
                    important = Some(result);
                }
            } else if first.is_none() {
                first = Some(result);
            }
        };

        self.direct.each(host, |engine| {
            if let Some(engine) = engine {
                consider(engine.check_network_request(request));
            }
        });

        let mut candidates = Vec::new();
        let mut add = |group: &Group| {
            if group
                .any
                .as_ref()
                .is_none_or(|any| any.check_network_request(request).should_block())
            {
                candidates.extend_from_slice(&group.buckets);
            }
        };
        self.by_host.each(host, &mut add);
        if !page_host.is_empty() {
            self.by_page.each(page_host, &mut add);
        }
        if self
            .others_any
            .as_ref()
            .is_some_and(|any| any.check_network_request(request).should_block())
        {
            candidates.extend_from_slice(&self.others);
        }
        candidates.sort_unstable();
        candidates.dedup();
        for idx in candidates {
            let bucket = &self.buckets[idx];
            if bucket.hosts.allows(host) {
                consider(bucket.engine.check_network_request(request));
            }
        }
        important.or(first)
    }
}

pub fn extract_hostname(url: &str) -> &str {
    let rest = url.split_once("://").map_or("", |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    if host.starts_with('[') {
        host
    } else {
        host.split(':').next().unwrap_or("")
    }
}
